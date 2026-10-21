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

export function projectReadKeys(db: Database, projects: string[]): string[] {
  const requested = scopedProjects({ projects });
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
