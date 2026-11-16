import type { Database } from 'bun:sqlite';

export function scopedProjects(filters: { project?: string; projects?: string[] }): string[] {
  const requested = filters.projects?.length ? filters.projects : filters.project ? [filters.project] : [];
  return [...new Set(requested.map(project => project.trim()).filter(Boolean))];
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

export function projectReadKeys(db: Database, projects: string[]): string[] {
  const requested = withWorktreeChildren(db, scopedProjects({ projects }));
  if (requested.length === 0) return [];
  const placeholders = requested.map(() => '?').join(',');
  const lookups = [
    `SELECT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT project FROM observations WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${placeholders})`,
    `SELECT project FROM session_summaries WHERE project COLLATE NOCASE IN (${placeholders})`,
    `SELECT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${placeholders})`,
    `SELECT project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${placeholders})`,
    `SELECT project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${placeholders})`,
  ];
  const statement = db.prepare(lookups.join(' UNION '));
  try {
    const rows = statement.all(
      ...lookups.flatMap(() => requested)
    ) as Array<{ key: string }>;
    return [...new Set([...requested, ...rows.map(row => row.key)])];
  } finally {
    statement.finalize();
  }
}
