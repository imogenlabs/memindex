import { Database } from 'bun:sqlite';
import { existsSync } from 'fs';
import { OBSERVER_SESSIONS_PROJECT } from '../../shared/paths.js';
import { SQLITE_BUSY_TIMEOUT_MS } from '../sqlite/connection.js';
import { EXPORT_FORMAT, EXPORT_FORMAT_VERSION, type ExportRowKind } from './export-file.js';
import { OBSERVATION_JSON_FIELDS, SUMMARY_JSON_FIELDS } from './row-importer.js';

export { defaultExportFileName } from './export-file-name.js';

export interface ExportCounts {
  sessions: number;
  prompts: number;
  observations: number;
  summaries: number;
}

export interface ExportHeader {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_FORMAT_VERSION;
  exported_at: string;
  project: string | null;
  counts: ExportCounts;
}

export interface MemoryExport {
  header: ExportHeader;
  lines(): Generator<string>;
  close(): void;
}

export class ExportSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportSourceError';
  }
}

type Row = Record<string, unknown>;

function childCondition(project: string | null): { sql: string; params: string[] } {
  return project === null
    ? { sql: 'c.project != ?', params: [OBSERVER_SESSIONS_PROJECT] }
    : { sql: '(c.project = ? COLLATE NOCASE OR c.merged_into_project = ? COLLATE NOCASE)', params: [project, project] };
}

function sessionCondition(project: string | null): { sql: string; params: string[] } {
  return project === null
    ? { sql: 's.project != ?', params: [OBSERVER_SESSIONS_PROJECT] }
    : { sql: 's.project = ? COLLATE NOCASE', params: [project] };
}

function queries(project: string | null) {
  const child = childCondition(project);
  const session = sessionCondition(project);
  const sessionWhere = `${session.sql}
    OR s.memory_session_id IN (SELECT c.memory_session_id FROM observations c WHERE ${child.sql})
    OR s.memory_session_id IN (SELECT c.memory_session_id FROM session_summaries c WHERE ${child.sql})`;
  const sessionParams = [...session.params, ...child.params, ...child.params];
  const promptWhere = project === null
    ? '(s.id IS NULL OR s.project != ?)'
    : 's.project = ? COLLATE NOCASE';
  const promptParams = [project ?? OBSERVER_SESSIONS_PROJECT];
  const orphans = `
    SELECT memory_session_id, project, created_at, MIN(created_at_epoch) AS created_at_epoch FROM (
      SELECT c.memory_session_id, c.project, c.created_at, c.created_at_epoch FROM observations c WHERE ${child.sql}
      UNION ALL
      SELECT c.memory_session_id, c.project, c.created_at, c.created_at_epoch FROM session_summaries c WHERE ${child.sql}
    ) rows
    WHERE NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = rows.memory_session_id)
    GROUP BY memory_session_id`;

  return {
    sessions: {
      sql: `SELECT s.content_session_id, s.memory_session_id, s.project,
                   COALESCE(NULLIF(s.platform_source, ''), 'claude') AS platform_source,
                   s.user_prompt, s.custom_title, s.started_at, s.started_at_epoch,
                   s.completed_at, s.completed_at_epoch, s.status
            FROM sdk_sessions s WHERE ${sessionWhere} ORDER BY s.id`,
      count: `SELECT COUNT(*) AS n FROM sdk_sessions s WHERE ${sessionWhere}`,
      params: sessionParams,
    },
    orphans: {
      sql: `${orphans} ORDER BY memory_session_id`,
      count: `SELECT COUNT(*) AS n FROM (${orphans})`,
      params: [...child.params, ...child.params],
    },
    prompts: {
      sql: `SELECT up.content_session_id, s.platform_source, up.prompt_number, up.prompt_text,
                   up.created_at, up.created_at_epoch
            FROM user_prompts up LEFT JOIN sdk_sessions s ON s.id = up.session_db_id
            WHERE ${promptWhere} ORDER BY up.id`,
      count: `SELECT COUNT(*) AS n FROM user_prompts up LEFT JOIN sdk_sessions s ON s.id = up.session_db_id WHERE ${promptWhere}`,
      params: promptParams,
    },
    observations: {
      sql: `SELECT c.memory_session_id, c.project, c.text, c.type, c.title, c.subtitle, c.facts, c.narrative,
                   c.concepts, c.files_read, c.files_modified, c.prompt_number, c.discovery_tokens,
                   c.agent_type, c.agent_id, c.merged_into_project, c.created_at, c.created_at_epoch
            FROM observations c WHERE ${child.sql} ORDER BY c.id`,
      count: `SELECT COUNT(*) AS n FROM observations c WHERE ${child.sql}`,
      params: child.params,
    },
    summaries: {
      sql: `SELECT c.memory_session_id, c.project, c.request, c.investigated, c.learned, c.completed,
                   c.next_steps, c.files_read, c.files_edited, c.notes, c.prompt_number, c.discovery_tokens,
                   c.merged_into_project, c.created_at, c.created_at_epoch
            FROM session_summaries c WHERE ${child.sql} ORDER BY c.id`,
      count: `SELECT COUNT(*) AS n FROM session_summaries c WHERE ${child.sql}`,
      params: child.params,
    },
  };
}

function readableJsonFields(fields: readonly string[]): (row: Row) => Row {
  return row => {
    const out = { ...row };
    for (const field of fields) {
      const value = out[field];
      if (typeof value !== 'string') continue;
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed) && JSON.stringify(parsed) === value) out[field] = parsed;
      } catch {
      }
    }
    return out;
  };
}

const readableObservation = readableJsonFields(OBSERVATION_JSON_FIELDS);
const readableSummary = readableJsonFields(SUMMARY_JSON_FIELDS);

function stubSession(orphan: Row): Row {
  return {
    content_session_id: orphan.memory_session_id,
    memory_session_id: orphan.memory_session_id,
    project: orphan.project,
    platform_source: 'claude',
    user_prompt: null,
    custom_title: null,
    started_at: orphan.created_at,
    started_at_epoch: orphan.created_at_epoch,
    completed_at: null,
    completed_at_epoch: null,
    status: 'completed',
  };
}

function line(kind: ExportRowKind, row: Row): string {
  return JSON.stringify({ kind, row });
}

export function openMemoryExport(
  dbPath: string,
  opts: { project?: string | null; now?: Date } = {},
): MemoryExport {
  if (!existsSync(dbPath)) {
    throw new ExportSourceError('MemIndex has no memory on this machine yet, so there is nothing to export.');
  }
  const project = opts.project?.trim() ? opts.project.trim() : null;
  const db = new Database(dbPath, { readwrite: true, create: false });
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    try {
      if (db.inTransaction) db.run('ROLLBACK');
    } catch {
    } finally {
      db.close();
    }
  };

  try {
    db.run('PRAGMA query_only = ON');
    db.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    db.run('BEGIN');
    const q = queries(project);
    const count = (part: { count: string; params: string[] }) =>
      (db.query(part.count).get(...part.params) as { n: number }).n;
    let counts: ExportCounts;
    try {
      counts = {
        sessions: count(q.sessions) + count(q.orphans),
        prompts: count(q.prompts),
        observations: count(q.observations),
        summaries: count(q.summaries),
      };
    } catch (error) {
      if (error instanceof Error && /no such (column|table)/i.test(error.message)) {
        throw new ExportSourceError(
          'MemIndex\'s memory on this machine has not been brought up to date yet. Start MemIndex once ' +
          '(npx memindex start), then export again.',
        );
      }
      throw error;
    }
    const header: ExportHeader = {
      format: EXPORT_FORMAT,
      version: EXPORT_FORMAT_VERSION,
      exported_at: (opts.now ?? new Date()).toISOString(),
      project,
      counts,
    };

    function* lines(): Generator<string> {
      yield JSON.stringify(header);
      for (const row of db.query(q.sessions.sql).iterate(...q.sessions.params) as Iterable<Row>) yield line('session', row);
      for (const row of db.query(q.orphans.sql).iterate(...q.orphans.params) as Iterable<Row>) yield line('session', stubSession(row));
      for (const row of db.query(q.prompts.sql).iterate(...q.prompts.params) as Iterable<Row>) yield line('prompt', row);
      for (const row of db.query(q.observations.sql).iterate(...q.observations.params) as Iterable<Row>) yield line('observation', readableObservation(row));
      for (const row of db.query(q.summaries.sql).iterate(...q.summaries.params) as Iterable<Row>) yield line('summary', readableSummary(row));
    }

    return { header, lines, close };
  } catch (error) {
    close();
    throw error;
  }
}

export function describeExportCounts(counts: ExportCounts): string {
  const part = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    part(counts.sessions, 'session', 'sessions'),
    part(counts.prompts, 'prompt', 'prompts'),
    part(counts.observations, 'observation', 'observations'),
    part(counts.summaries, 'summary', 'summaries'),
  ].join(', ');
}
