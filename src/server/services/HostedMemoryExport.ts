import type { PostgresPool, PostgresPoolClient } from '../../storage/postgres/pool.js';
import { EXPORT_FORMAT, EXPORT_FORMAT_VERSION, type ExportRowKind } from '../../services/import/export-file.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';

export interface HostedExportScope {
  teamId: string;
  projectId: string | null;
  folder: string | null;
}

export interface HostedExportCounts {
  sessions: number;
  prompts: number;
  observations: number;
  summaries: number;
}

export interface HostedMemoryExport {
  header: {
    format: typeof EXPORT_FORMAT;
    version: typeof EXPORT_FORMAT_VERSION;
    exported_at: string;
    project: string | null;
    counts: HostedExportCounts;
  };
  lines(): AsyncGenerator<string>;
  close(): Promise<void>;
}

const PAGE_SIZE = 500;

type Row = Record<string, unknown>;

const SESSION_LABEL = `COALESCE(NULLIF(ss.metadata->>'project', ''), p.name)`;
const OBSERVATION_LABEL = `COALESCE(
  NULLIF(o.metadata->>'project', ''),
  (SELECT NULLIF(s2.metadata->>'project', '') FROM server_sessions s2 WHERE s2.id = o.server_session_id),
  p.name)`;
const OBSERVATION_SCOPE = `o.team_id = $1 AND ($2::text IS NULL OR o.project_id = $2)
  AND ($3::text IS NULL OR lower(${OBSERVATION_LABEL} COLLATE "C") = lower($3 COLLATE "C"))`;
const SESSION_SCOPE = `ss.team_id = $1 AND ($2::text IS NULL OR ss.project_id = $2)
  AND ($3::text IS NULL OR lower(${SESSION_LABEL} COLLATE "C") = lower($3 COLLATE "C") OR ss.id IN (
    SELECT o.server_session_id FROM observations o JOIN projects p ON p.id = o.project_id
    WHERE ${OBSERVATION_SCOPE} AND o.server_session_id IS NOT NULL))`;
const HAS_PROMPT = `jsonb_typeof(ss.metadata->'prompt') = 'string' AND ss.metadata->>'prompt' <> ''`;

const SQL = {
  countSessions: `SELECT COUNT(*)::int AS n FROM server_sessions ss JOIN projects p ON p.id = ss.project_id WHERE ${SESSION_SCOPE}`,
  countPrompts: `SELECT COUNT(*)::int AS n FROM server_sessions ss JOIN projects p ON p.id = ss.project_id WHERE ${SESSION_SCOPE} AND ${HAS_PROMPT}`,
  countObservations: `SELECT COUNT(*)::int AS n FROM observations o JOIN projects p ON p.id = o.project_id WHERE ${OBSERVATION_SCOPE} AND o.kind <> 'summary'`,
  countSummaries: `SELECT COUNT(*)::int AS n FROM observations o JOIN projects p ON p.id = o.project_id WHERE ${OBSERVATION_SCOPE} AND o.kind = 'summary'`,
  unsessioned: `SELECT o.project_id, p.name, MIN(o.created_at) AS created_at
    FROM observations o JOIN projects p ON p.id = o.project_id
    WHERE ${OBSERVATION_SCOPE} AND o.server_session_id IS NULL
    GROUP BY o.project_id, p.name ORDER BY o.project_id`,
  sessions: `SELECT ss.id, ss.content_session_id, ss.external_session_id, ss.platform_source, ss.metadata,
      ss.started_at, ss.ended_at, ${SESSION_LABEL} AS label
    FROM server_sessions ss JOIN projects p ON p.id = ss.project_id
    WHERE ${SESSION_SCOPE} AND ss.id > $4 ORDER BY ss.id LIMIT ${PAGE_SIZE}`,
  observations: `SELECT o.id, o.project_id, o.server_session_id, o.kind, o.content, o.metadata, o.created_at,
      ${OBSERVATION_LABEL} AS label, agent.agent_id, agent.agent_type
    FROM observations o JOIN projects p ON p.id = o.project_id
    LEFT JOIN LATERAL (
      SELECT ae.payload->>'agentId' AS agent_id, NULLIF(ae.payload->>'agentType', '') AS agent_type
      FROM observation_sources os
      JOIN agent_events ae ON ae.id = os.agent_event_id AND ae.project_id = o.project_id AND ae.team_id = o.team_id
      WHERE os.observation_id = o.id AND os.source_type = 'agent_event'
        AND COALESCE(ae.payload->>'agentId', '') <> ''
      ORDER BY (COALESCE(ae.payload->>'agentType', '') <> '') DESC, ae.id
      LIMIT 1
    ) agent ON true
    WHERE ${OBSERVATION_SCOPE} AND o.id > $4 ORDER BY o.id LIMIT ${PAGE_SIZE}`,
};

function iso(value: unknown): string {
  return new Date(value as string | Date).toISOString();
}

function epoch(value: unknown): number {
  return new Date(value as string | Date).getTime();
}

function metadataOf(row: Row): Row {
  const value = row.metadata;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function list(value: unknown): unknown {
  return Array.isArray(value) || typeof value === 'string' ? value : null;
}

function contentSessionIdOf(session: Row): string {
  const id = text(session.content_session_id) ?? text(session.external_session_id);
  return id ? `${id}:${String(session.id)}` : String(session.id);
}

function platformOf(session: Row): string {
  return normalizePlatformSource(text(session.platform_source) ?? DEFAULT_PLATFORM_SOURCE);
}

export function unsessionedStubId(projectId: string): string {
  return `hosted-project-${projectId}`;
}

function line(kind: ExportRowKind, row: Row): string {
  return JSON.stringify({ kind, row });
}

function sessionLines(session: Row): string[] {
  const metadata = metadataOf(session);
  const prompt = text(metadata.prompt);
  const contentSessionId = contentSessionIdOf(session);
  const platformSource = platformOf(session);
  const out = [line('session', {
    content_session_id: contentSessionId,
    memory_session_id: String(session.id),
    project: session.label,
    platform_source: platformSource,
    user_prompt: prompt,
    custom_title: null,
    started_at: iso(session.started_at),
    started_at_epoch: epoch(session.started_at),
    completed_at: session.ended_at ? iso(session.ended_at) : null,
    completed_at_epoch: session.ended_at ? epoch(session.ended_at) : null,
    status: 'completed',
  })];
  if (prompt) {
    out.push(line('prompt', {
      content_session_id: contentSessionId,
      platform_source: platformSource,
      prompt_number: 1,
      prompt_text: prompt,
      created_at: iso(session.started_at),
      created_at_epoch: epoch(session.started_at),
    }));
  }
  return out;
}

function renderedSummary(parts: Record<string, string | null>): string {
  const labels: Array<[string, string]> = [
    ['request', 'Request'], ['investigated', 'Investigated'], ['learned', 'Learned'],
    ['completed', 'Completed'], ['next_steps', 'Next steps'], ['notes', 'Notes'],
  ];
  return labels.filter(([key]) => parts[key]).map(([key, label]) => `${label}: ${parts[key]}`).join('\n\n').trim();
}

function observationLine(observation: Row): string {
  const metadata = metadataOf(observation);
  const memorySessionId = observation.server_session_id
    ? String(observation.server_session_id)
    : unsessionedStubId(String(observation.project_id));
  const common = {
    memory_session_id: memorySessionId,
    project: observation.label,
    prompt_number: null,
    discovery_tokens: 0,
    created_at: iso(observation.created_at),
    created_at_epoch: epoch(observation.created_at),
  };
  if (observation.kind === 'summary') {
    const parts = {
      request: text(metadata.request),
      investigated: text(metadata.investigated),
      learned: text(metadata.learned),
      completed: text(metadata.completed),
      next_steps: text(metadata.next_steps),
      notes: text(metadata.notes),
    };
    const content = text(observation.content);
    if (content !== null && content.trim() !== renderedSummary(parts)) {
      if (Object.values(parts).every(part => part === null)) parts.learned = content;
      else parts.notes = parts.notes === null ? content : `${parts.notes}\n\n${content}`;
    }
    return line('summary', { ...common, ...parts, files_read: list(metadata.files_read), files_edited: list(metadata.files_edited) });
  }
  return line('observation', {
    ...common,
    type: String(observation.kind),
    text: text(observation.content),
    title: text(metadata.title),
    subtitle: text(metadata.subtitle),
    facts: list(metadata.facts),
    narrative: text(metadata.narrative),
    concepts: list(metadata.concepts),
    files_read: list(metadata.files_read),
    files_modified: list(metadata.files_modified),
    agent_id: text(observation.agent_id),
    agent_type: text(observation.agent_type),
  });
}

export async function openHostedMemoryExport(
  pool: PostgresPool,
  scope: HostedExportScope,
  now: Date = new Date(),
): Promise<HostedMemoryExport> {
  const client: PostgresPoolClient = await pool.connect();
  let released = false;
  const close = async () => {
    if (released) return;
    released = true;
    try {
      await client.query('ROLLBACK');
    } catch {
    } finally {
      client.release();
    }
  };

  const params = [scope.teamId, scope.projectId, scope.folder];
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const count = async (sql: string) => ((await client.query<{ n: number }>(sql, params)).rows[0]?.n ?? 0);
    const unsessioned = (await client.query<Row>(SQL.unsessioned, params)).rows;
    const counts: HostedExportCounts = {
      sessions: (await count(SQL.countSessions)) + unsessioned.length,
      prompts: await count(SQL.countPrompts),
      observations: await count(SQL.countObservations),
      summaries: await count(SQL.countSummaries),
    };
    const header = {
      format: EXPORT_FORMAT,
      version: EXPORT_FORMAT_VERSION,
      exported_at: now.toISOString(),
      project: scope.folder,
      counts,
    } as const;

    async function* pages(sql: string): AsyncGenerator<Row> {
      let after = '';
      for (;;) {
        const rows = (await client.query<Row>(sql, [...params, after])).rows;
        for (const row of rows) yield row;
        if (rows.length < PAGE_SIZE) return;
        after = String(rows[rows.length - 1]!.id);
      }
    }

    async function* lines(): AsyncGenerator<string> {
      yield JSON.stringify(header);
      for await (const session of pages(SQL.sessions)) yield* sessionLines(session);
      for (const stub of unsessioned) {
        const id = unsessionedStubId(String(stub.project_id));
        yield line('session', {
          content_session_id: id,
          memory_session_id: id,
          project: stub.name,
          platform_source: DEFAULT_PLATFORM_SOURCE,
          user_prompt: null,
          custom_title: null,
          started_at: iso(stub.created_at),
          started_at_epoch: epoch(stub.created_at),
          completed_at: null,
          completed_at_epoch: null,
          status: 'completed',
        });
      }
      for await (const observation of pages(SQL.observations)) yield observationLine(observation);
    }

    return { header, lines, close };
  } catch (error) {
    await close();
    throw error;
  }
}
