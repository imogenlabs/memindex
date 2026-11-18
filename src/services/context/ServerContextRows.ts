import { logger } from '../../utils/logger.js';
import { SERVER_CONTEXT_MAX_LIMIT } from '../../shared/server-context-limits.js';
import type { ServerRuntimeContext } from '../hooks/runtime-selector.js';
import { SUMMARY_LOOKAHEAD, type BranchPanel, type ContextConfig, type Observation, type SessionSummary } from './types.js';

export interface ServerContextRows {
  observations: Observation[];
  summaries: SessionSummary[];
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
    .slice(0, config.totalObservationCount)
    .map(row => toLocalObservationShape(row, project, platformSource));
  return {
    observations,
    summaries: summaryRows
      .slice(0, config.sessionCount + SUMMARY_LOOKAHEAD)
      .map(row => toLocalSummaryShape(row, project, platformSource)),
    panel: config.branchMemory === false
      ? null
      : { branch, onBranch: counts?.onBranch ?? 0, onProject: counts?.onProject ?? observations.length, pins: [] },
  };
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
