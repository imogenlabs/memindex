import type { Database } from 'bun:sqlite';

export function scopedProjects(filters: { project?: string; projects?: string[] }): string[] {
  const requested = filters.projects?.length ? filters.projects : filters.project ? [filters.project] : [];
  return [...new Set(requested.filter(project => project.trim().length > 0))];
}

export function projectScopeSql(
  alias: string,
  projects: string[],
  options: { includeMerged: boolean }
): { sql: string; params: string[] } {
  const placeholders = projects.map(() => '?').join(',');
  if (!options.includeMerged) {
    return { sql: `${alias}.project COLLATE NOCASE IN (${placeholders})`, params: [...projects] };
  }
  return {
    sql: `(${alias}.project COLLATE NOCASE IN (${placeholders}) OR ${alias}.merged_into_project COLLATE NOCASE IN (${placeholders}))`,
    params: [...projects, ...projects],
  };
}

function withWorktreeChildren(db: Database, projects: string[]): string[] {
  if (projects.length === 0) return projects;
  const folded = projects.map(project => project.toLowerCase());
  // A worktree already names both its parent and its own key. Do not add siblings.
  if (folded.some(parent => folded.some(child => child.startsWith(`${parent}/`)))) return projects;

  const statement = db.prepare(['sdk_sessions', 'observations', 'session_summaries'].map(table =>
    `SELECT DISTINCT project AS key FROM ${table}
     WHERE project COLLATE NOCASE >= ? AND project COLLATE NOCASE < ?`
  ).join(' UNION '));
  try {
    const keys = new Set(projects);
    for (const project of projects) {
      // '/' immediately precedes '0': these bounds seek only the literal parent/ prefix.
      const bounds = [`${project}/`, `${project}0`];
      const rows = statement.all(...bounds, ...bounds, ...bounds) as Array<{ key: string }>;
      for (const row of rows) keys.add(row.key);
    }
    return [...keys];
  } finally {
    statement.finalize();
  }
}

export function foldSqliteProjectKey(key: string): string {
  return key.replace(/[A-Z]/g, letter => letter.toLowerCase());
}

export function projectReadKeys(
  db: Database,
  projects: string[],
  { includeStoredSpellings = true }: { includeStoredSpellings?: boolean } = {},
): string[] {
  const requested = withWorktreeChildren(db, scopedProjects({ projects }));
  if (requested.length === 0) return [];
  return db.transaction(() => {
    const keys = new Set(requested);
    // SQLite NOCASE folds ASCII only. Keep every literal spelling for Chroma,
    // but another spelling of an already queried key needs no extra pass.
    const queried = new Set(requested.map(foldSqliteProjectKey));
    for (;;) {
      let expanded = false;
      for (const key of readProjectKeyPass(db, [...keys], includeStoredSpellings)) {
        const folded = foldSqliteProjectKey(key);
        if (includeStoredSpellings || !queried.has(folded)) keys.add(key);
        if (!queried.has(folded)) {
          queried.add(folded);
          expanded = true;
        }
      }
      if (!expanded) return [...keys];
    }
  })();
}

function readProjectKeyPass(db: Database, requested: string[], includeStoredSpellings: boolean): string[] {
  // Every lookup uses the same list; reuse its bind slots across the compound query.
  const placeholders = requested.map((_, i) => `?${i + 1}`).join(',');
  // DISTINCT in every arm: the compound UNION is evaluated by merge, which
  // sorts each arm's output first. Without it every arm hands the merge one
  // row per observation or summary of the project, and on a large project
  // those sorts spill to SQLite temp files on every call (#7090). A DISTINCT
  // arm keeps only the handful of spellings in its temp b-tree.
  const lookups = includeStoredSpellings ? [
    `SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${placeholders})`,
    `SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${placeholders})`,
  ] : [];
  // Projects whose every stored row is stamped into one of `projects`.
  // Both sides use covering indexes. The row-id membership check can stop
  // at the first unadopted row instead of counting every row in a source.
  // Already-known projects get all their literal spellings from the first
  // lookups, so they need no whole-merge check on later chain passes.
  lookups.push(
    `SELECT candidates.key FROM (
        SELECT DISTINCT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (${placeholders})
        UNION
        SELECT DISTINCT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${placeholders})
      ) candidates
      WHERE candidates.key COLLATE NOCASE NOT IN (${placeholders})
        AND NOT EXISTS (
        SELECT 1 FROM observations
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM observations WHERE merged_into_project COLLATE NOCASE IN (${placeholders})
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM session_summaries
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${placeholders})
        )
      )`
  );
  const statement = db.prepare(lookups.join(' UNION '));
  try {
    const rows = statement.all(...requested) as Array<{ key: string }>;
    return rows.map(row => row.key);
  } finally {
    statement.finalize();
  }
}
