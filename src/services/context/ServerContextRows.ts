import { logger } from '../../utils/logger.js';
import { SERVER_CONTEXT_MAX_LIMIT } from '../../shared/server-context-limits.js';
import type { ServerRuntimeContext } from '../hooks/runtime-selector.js';
import { SUMMARY_LOOKAHEAD, type BranchPanel, type ContextConfig, type Observation, type SessionSummary } from './types.js';

export interface ServerContextRows {
  observations: Observation[];
  summaries: SessionSummary[];
  /** A plain sentence from the server (notes are waiting, say), to end the context with. */
  notice?: string;
  panel?: BranchPanel | null;
}

type ServerRow = Record<string, unknown>;

export async function fetchServerContextRows(
  runtime: ServerRuntimeContext,
  request: {
    config: ContextConfig;
    project: string;
    folderProjects: string[];
    platformSource: string | undefined;
    timeoutMs?: number;
    branch?: string | null;
  },
): Promise<ServerContextRows | null> {
  const { config, project, folderProjects, platformSource, timeoutMs, branch = null } = request;
  const wanted = config.totalObservationCount + config.sessionCount + SUMMARY_LOOKAHEAD;
  const limit = Math.max(1, Math.min(SERVER_CONTEXT_MAX_LIMIT, wanted));
  if (wanted > SERVER_CONTEXT_MAX_LIMIT) {
    logger.debug('HOOK', 'Server context read capped at the route limit', {
      wanted,
      limit: SERVER_CONTEXT_MAX_LIMIT,
    });
  }

  let rows: ServerRow[];
  let notice: string | undefined;
  let counts: { onBranch: number; onProject: number } | undefined;
  try {
    const result = await runtime.client.contextObservations({
      projectId: runtime.projectId,
      limit,
      ...(wanted <= SERVER_CONTEXT_MAX_LIMIT
        ? { summaryLimit: config.sessionCount + SUMMARY_LOOKAHEAD }
        : {}),
      folderProjects,
      excludeSubagents: config.mainAgentOnly,
      observationTypes: Array.from(config.observationTypes),
      observationConcepts: Array.from(config.observationConcepts),
      ...(platformSource ? { platformSource } : {}),
      ...(branch ? { branch } : {}),
    }, timeoutMs === undefined ? {} : { timeoutMs });
    rows = Array.isArray(result?.observations) ? result.observations : [];
    const said = (result as { notice?: unknown } | null)?.notice;
    if (typeof said === 'string' && said.trim()) notice = said.trim();
    counts = result?.branchCounts;
  } catch (error) {
    logger.warn('HOOK', '[server-fallback] session-start context unavailable from the server', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }

  const summaryRows = rows.filter(row => row.kind === 'summary');
  const observationRows = rows.filter(row => row.kind !== 'summary');
  const observations = observationRows
    .filter(row => matchesModeFilters(row, config))
    .slice(0, config.totalObservationCount)
    .map(row => toLocalObservationShape(row, project, platformSource));
  return {
    observations,
    summaries: summaryRows
      .slice(0, config.sessionCount + SUMMARY_LOOKAHEAD)
      .map(row => toLocalSummaryShape(row, project, platformSource)),
    ...(notice ? { notice } : {}),
    panel: config.branchMemory === false
      ? null
      : { branch, onBranch: counts?.onBranch ?? 0, onProject: counts?.onProject ?? observations.length, pins: [] },
  };
}

// The mode filters are enforced AGAIN here, on the rows the server returned.
// The route filters in SQL before its LIMIT (#5623), so against a current
// server this removes nothing -- but this function's contract is that the
// rows it hands the renderer honor the config it was given, the way the local
// SQLite read does. A server that ignores the filters it was sent (an older
// deployment behind a newer plugin) must not leak excluded types or concepts
// into the session-start block. Summaries are never mode-filtered: the SQL
// filter passes kind='summary' unconditionally and the local read fetches
// them through a separate query. An empty filter set is no constraint,
// matching the route's NULL case. Filtering runs BEFORE the slice so an
// excluded row cannot spend one of the observation slots.
//
// The concept axis is strict, like the SQL reads: missing concepts are no
// concepts, so a row with no concepts value at all matches nothing when a
// concept filter is configured and is excluded -- the same rows the
// route's SQL rejects, which require at least one matching concept.
function matchesModeFilters(row: ServerRow, config: ContextConfig): boolean {
  if (config.observationTypes.size > 0) {
    const type = asText(pick(row, 'kind', 'type')) ?? 'discovery';
    if (!config.observationTypes.has(type)) return false;
  }
  if (config.observationConcepts.size > 0) {
    if (!rowConcepts(row).some(concept => config.observationConcepts.has(concept))) return false;
  }
  return true;
}

// Concepts arrive as an array (generation metadata) or as a JSON string (the
// local schema's storage form). A value that parses as neither carries no
// concepts, mirroring the SQLite read's json_valid guard.
function rowConcepts(row: ServerRow): string[] {
  const raw = pick(row, 'concepts');
  const values = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? parseJsonStringArray(raw)
      : [];
  return values.filter((value): value is string => typeof value === 'string');
}

function parseJsonStringArray(text: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function pick(row: ServerRow, ...keys: string[]): unknown {
  const metadata = (row.metadata ?? {}) as ServerRow;
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null) return row[key];
    if (metadata[key] !== undefined && metadata[key] !== null) return metadata[key];
  }
  return null;
}

function asText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  return value == null ? null : String(value);
}

function asJsonText(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function createdAtEpoch(row: ServerRow): number {
  return Number(pick(row, 'createdAtEpoch', 'created_at_epoch')) || Date.now();
}

export function toLocalObservationShape(
  row: ServerRow,
  project: string,
  platformSource: string | undefined,
): Observation {
  const epoch = createdAtEpoch(row);
  const content = asText(row.content) ?? '';
  const firstLine = content.split('\n', 1)[0] ?? '';
  return {
    id: asText(row.id) ?? '',
    memory_session_id: asText(pick(row, 'serverSessionId', 'memory_session_id')) ?? '',
    content_session_id: asText(pick(row, 'contentSessionId', 'content_session_id')) ?? undefined,
    platform_source: asText(pick(row, 'platformSource', 'platform_source')) ?? platformSource ?? '',
    type: asText(pick(row, 'kind', 'type')) ?? 'discovery',
    title: asText(pick(row, 'title')) ?? firstLine,
    subtitle: asText(pick(row, 'subtitle')),
    narrative: asText(pick(row, 'narrative')) ?? (content || null),
    facts: asJsonText(pick(row, 'facts')),
    concepts: asJsonText(pick(row, 'concepts')),
    files_read: asJsonText(pick(row, 'files_read', 'filesRead')),
    files_modified: asJsonText(pick(row, 'files_modified', 'filesModified')),
    discovery_tokens: null,
    created_at: new Date(epoch).toISOString(),
    created_at_epoch: epoch,
    project: asText(pick(row, 'project')) ?? project,
    branch: asText(pick(row, 'branch')),
  };
}

export function toLocalSummaryShape(
  row: ServerRow,
  project: string,
  platformSource: string | undefined,
): SessionSummary {
  const epoch = createdAtEpoch(row);
  return {
    id: asText(row.id) ?? '',
    memory_session_id: asText(pick(row, 'serverSessionId', 'memory_session_id')) ?? '',
    platform_source: asText(pick(row, 'platformSource', 'platform_source')) ?? platformSource ?? '',
    request: asText(pick(row, 'request')),
    investigated: asText(pick(row, 'investigated')),
    learned: asText(pick(row, 'learned')),
    completed: asText(pick(row, 'completed')),
    next_steps: asText(pick(row, 'next_steps', 'nextSteps')),
    notes: asText(pick(row, 'notes')),
    created_at: new Date(epoch).toISOString(),
    created_at_epoch: epoch,
    project: asText(pick(row, 'project')) ?? project,
  };
}
