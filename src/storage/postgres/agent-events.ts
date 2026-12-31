import type { JsonObject, JsonValue, PostgresQueryable } from './utils.js';
import {
  assertProjectOwnership,
  assertSessionOwnership,
  canonicalJson,
  deterministicKey,
  newId,
  queryOne,
  stripNul,
  toEpoch,
  toJsonObject
} from './utils.js';
import { normalizePlatformSourceOrNull } from '../../shared/platform-source.js';
import { shellCommandOf } from '../../shared/shell-command-skip.js';
import {
  CREDENTIAL_READER_MARKER,
  CREDENTIAL_READER_PATTERN_NAME,
  getRedactionConfig,
  redactCredentialReaderResponse,
} from '../../utils/redaction.js';
import { sanitizePostgresContent } from './content-privacy.js';

function shellCommandKeyForTool(toolName: string): 'cmd' | 'CommandLine' | 'command' | null {
  if (toolName === 'exec_command') return 'cmd';
  if (toolName === 'run_command') return 'CommandLine';
  if (
    toolName === 'Bash' ||
    toolName === 'bash' ||
    toolName === 'Shell' ||
    toolName === 'PowerShell' ||
    toolName === 'execute_pwsh'
  ) {
    return 'command';
  }
  return null;
}

function resolveShellCommandOrFailClosed(
  toolName: string,
  toolInput: unknown,
): { command: string; failClosed: boolean } {
  if (toolInput && typeof toolInput === 'object') {
    return { command: shellCommandOf(toolName, toolInput), failClosed: false };
  }
  if (typeof toolInput !== 'string') {
    return { command: '', failClosed: false };
  }
  const key = shellCommandKeyForTool(toolName);
  if (!key) {
    return { command: '', failClosed: false };
  }
  try {
    const parsed = JSON.parse(toolInput);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { command: shellCommandOf(toolName, parsed), failClosed: false };
    }
    if (typeof parsed === 'string') {
      return { command: parsed, failClosed: false };
    }
    return { command: '', failClosed: false };
  } catch {
    if (toolInput.trimStart().startsWith('{')) {
      const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)("?)`).exec(toolInput);
      if (match && match[2] === '"') {
        try {
          const decoded = JSON.parse(`"${match[1]}"`);
          if (typeof decoded === 'string') {
            return { command: decoded, failClosed: false };
          }
        } catch {
          // Fall through to conservative fail-closed handling below.
        }
      }
      return { command: '', failClosed: true };
    }
    return { command: toolInput, failClosed: false };
  }
}

function redactCredentialReaderEventPayload(payload: JsonValue): JsonValue {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const record = payload as Record<string, JsonValue>;
  const toolName = typeof record.tool_name === 'string'
    ? record.tool_name
    : typeof record.toolName === 'string'
      ? record.toolName
      : '';
  if (!toolName) return payload;
  const toolInput = record.tool_input !== undefined ? record.tool_input : record.toolInput;
  const config = getRedactionConfig();
  const { command, failClosed } = resolveShellCommandOrFailClosed(toolName, toolInput);
  const marker = failClosed
    ? (config.enabled && !config.disabledBuiltinPatterns?.includes(CREDENTIAL_READER_PATTERN_NAME)
        ? CREDENTIAL_READER_MARKER
        : null)
    : redactCredentialReaderResponse(command, config);
  if (marker === null) return payload;
  const next: Record<string, JsonValue> = { ...record };
  if ('tool_response' in next || !('toolResponse' in next)) next.tool_response = marker;
  if ('toolResponse' in next) next.toolResponse = marker;
  return next;
}

export interface PostgresAgentEvent {
  id: string;
  projectId: string;
  teamId: string;
  serverSessionId: string | null;
  sourceAdapter: string;
  sourceEventId: string | null;
  idempotencyKey: string;
  eventType: string;
  platformSource: string | null;
  payload: JsonValue;
  metadata: JsonObject;
  occurredAtEpoch: number;
  receivedAtEpoch: number;
  createdAtEpoch: number;
}

export interface CreatePostgresAgentEventInput {
  id?: string;
  projectId: string;
  teamId: string;
  serverSessionId?: string | null;
  contentSessionId?: string | null;
  sourceAdapter: string;
  sourceEventId?: string | null;
  eventType: string;
  platformSource?: string | null;
  payload?: JsonValue;
  metadata?: JsonObject;
  occurredAt: Date | string | number;
}

interface AgentEventRow {
  id: string;
  project_id: string;
  team_id: string;
  server_session_id: string | null;
  source_adapter: string;
  source_event_id: string | null;
  idempotency_key: string;
  event_type: string;
  platform_source: string | null;
  payload: unknown;
  metadata: unknown;
  occurred_at: Date;
  received_at: Date;
  created_at: Date;
}

export class PostgresAgentEventsRepository {
  constructor(private client: PostgresQueryable) {}

  async create(input: CreatePostgresAgentEventInput): Promise<PostgresAgentEvent> {
    await assertProjectOwnership(this.client, input.projectId, input.teamId);
    if (input.serverSessionId) {
      await assertSessionOwnership(this.client, input.serverSessionId, input.projectId, input.teamId);
    }
    const idempotencyKey = buildAgentEventIdempotencyKey(input);
    const platformSource = normalizePlatformSourceOrNull(input.platformSource);
    const sanitized = sanitizePostgresContent({
      payload: redactCredentialReaderEventPayload(stripNul(input.payload ?? {})),
      metadata: stripNul(input.metadata ?? {}),
    });
    const row = await queryOne<AgentEventRow>(
      this.client,
      `
        INSERT INTO agent_events (
          id, project_id, team_id, server_session_id, source_adapter,
          source_event_id, idempotency_key, event_type, platform_source, payload, metadata, occurred_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12)
        ON CONFLICT (idempotency_key) DO UPDATE SET
          server_session_id = COALESCE(agent_events.server_session_id, excluded.server_session_id),
          metadata = agent_events.metadata || excluded.metadata,
          platform_source = COALESCE(excluded.platform_source, agent_events.platform_source)
        RETURNING *
      `,
      [
        input.id ?? newId(),
        input.projectId,
        input.teamId,
        input.serverSessionId ?? null,
        input.sourceAdapter,
        input.sourceEventId ?? null,
        idempotencyKey,
        input.eventType,
        platformSource,
        JSON.stringify(sanitized.payload),
        JSON.stringify(sanitized.metadata),
        new Date(input.occurredAt)
      ]
    );
    return mapAgentEventRow(row!);
  }

  async getByIdForScope(input: {
    id: string;
    projectId: string;
    teamId: string;
  }): Promise<PostgresAgentEvent | null> {
    const row = await queryOne<AgentEventRow>(
      this.client,
      'SELECT * FROM agent_events WHERE id = $1 AND project_id = $2 AND team_id = $3',
      [input.id, input.projectId, input.teamId]
    );
    return row ? mapAgentEventRow(row) : null;
  }

  async listByProject(input: {
    projectId: string;
    teamId: string;
    serverSessionId?: string | null;
    limit?: number;
  }): Promise<PostgresAgentEvent[]> {
    const result = await this.client.query<AgentEventRow>(
      `
        SELECT * FROM agent_events
        WHERE project_id = $1
          AND team_id = $2
          AND ($3::text IS NULL OR server_session_id = $3)
        ORDER BY occurred_at DESC
        LIMIT $4
      `,
      [input.projectId, input.teamId, input.serverSessionId ?? null, input.limit ?? 100]
    );
    return result.rows.map(mapAgentEventRow);
  }
}

export function buildAgentEventIdempotencyKey(input: {
  teamId: string;
  projectId: string;
  sourceAdapter: string;
  sourceEventId?: string | null;
  serverSessionId?: string | null;
  contentSessionId?: string | null;
  eventType: string;
  platformSource?: string | null;
  occurredAt: Date | string | number;
  payload?: JsonValue;
}): string {
  const platformSource = normalizePlatformSourceOrNull(input.platformSource);
  const platformScope = platformSource ? [platformSource] : [];

  if (input.sourceEventId) {
    return `agent_event:v1:${deterministicKey([
      input.teamId,
      input.projectId,
      input.sourceAdapter,
      ...platformScope,
      input.sourceEventId
    ])}`;
  }

  return `agent_event:v1:${deterministicKey([
    input.teamId,
    input.projectId,
    input.sourceAdapter,
    ...platformScope,
    input.contentSessionId ?? input.serverSessionId ?? null,
    input.eventType,
    new Date(input.occurredAt).toISOString(),
    canonicalJson(input.payload ?? {})
  ])}`;
}

function mapAgentEventRow(row: AgentEventRow): PostgresAgentEvent {
  return {
    id: row.id,
    projectId: row.project_id,
    teamId: row.team_id,
    serverSessionId: row.server_session_id,
    sourceAdapter: row.source_adapter,
    sourceEventId: row.source_event_id,
    idempotencyKey: row.idempotency_key,
    eventType: row.event_type,
    platformSource: row.platform_source,
    payload: row.payload,
    metadata: toJsonObject(row.metadata),
    occurredAtEpoch: toEpoch(row.occurred_at),
    receivedAtEpoch: toEpoch(row.received_at),
    createdAtEpoch: toEpoch(row.created_at)
  };
}
