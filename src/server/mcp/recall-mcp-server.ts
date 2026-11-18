import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { logger } from '../../utils/logger.js';
import { normalizeBranch } from '../../shared/branch-name.js';

export interface RecallDateRange {
  since?: string;
  until?: string;
  /** A date-only until becomes the exclusive start of the next UTC day. */
  untilExclusive?: boolean;
}

export interface RecallBackend {
  search(args: { projectId?: string; query: string; limit: number; branch?: string } & RecallDateRange): Promise<unknown[]>;
  context(args: { projectId?: string; query: string; limit: number; branch?: string }): Promise<unknown[]>;
  recent(args: { projectId?: string; limit: number; offset?: number } & RecallDateRange): Promise<unknown[]>;
  projects(args: { projectId?: string }): Promise<unknown[]>;
  fetch(args: { id: string; projectId?: string }): Promise<unknown | null>;
}

const SEARCH_LIMIT = { default: 20, max: 100 };
const CONTEXT_LIMIT = { default: 10, max: 50 };
const RECENT_LIMIT = { default: 20, max: 100 };

// Reads stay inside the authenticated team and any project limit on the credential.
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

const DATE_PROPERTIES = {
  since: { type: 'string', description: 'Include memories created on or after this ISO date (YYYY-MM-DD, start of day in UTC) or ISO date-time with Z or a timezone offset. Date-times support up to six fractional second digits.' },
  until: { type: 'string', description: 'Include memories created through this whole UTC date (YYYY-MM-DD) or through this exact ISO date-time with Z or a timezone offset. Date-times are inclusive and support up to six fractional second digits.' },
};

const TOOLS: Tool[] = [
  {
    name: 'search',
    title: 'Search memory',
    annotations: READ_ONLY,
    description:
      'Search MemIndex first when the user asks about past decisions, fixes or sessions. For questions about today or a date range, set since and until to ISO dates (whole days in UTC) or inclusive ISO date-times with a timezone; do not put dates in the query. Filters use the memory creation time. For all activity on a day, use recent and page through it. Searches all projects you can read unless projectId is supplied. Returns relevant memories with ids, titles and short text snippets; use fetch with an id for the full memory. If the user names a project, use projects to find its id. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project id from projects. Omit to search all projects you can read; a project-limited key stays in its project.' },
        query: { type: 'string', description: 'Search query.' },
        limit: { type: 'integer', minimum: 1, maximum: SEARCH_LIMIT.max },
        branch: { type: 'string', description: 'Git branch you are on. Notes written on this branch rank first at equal relevance; no note is hidden.' },
        ...DATE_PROPERTIES,
      },
      required: ['query'],
    },
  },
  {
    name: 'context',
    title: 'Get context from memory',
    annotations: READ_ONLY,
    description:
      'Find background on a topic across all projects you can read, or one projectId. Returns memories and their combined text. Start with search to find memories and use fetch for full detail. Use projects when the user names a project. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project id from projects. Omit to search all projects you can read; a project-limited key stays in its project.' },
        query: { type: 'string', description: 'Search query.' },
        limit: { type: 'integer', minimum: 1, maximum: CONTEXT_LIMIT.max },
        branch: { type: 'string', description: 'Git branch you are on. Notes written on this branch rank first at equal relevance; no note is hidden.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'recent',
    title: 'Recent memory',
    annotations: READ_ONLY,
    description: 'List the newest memories across all projects you can read, or one projectId. For "what did I do today" or another day, set since and until to that ISO date (the whole day in UTC); use ISO date-times with a timezone for an exact inclusive range. Filters use the memory creation time. Returns up to 100 memories per page. Start at offset 0; while hasMore is true, call again with nextOffset and the same filters and limit to read all activity. Use fetch with a returned id for full detail. Use projects when the user names a project. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project id from projects. Omit to list all projects you can read; a project-limited key stays in its project.' },
        limit: { type: 'integer', minimum: 1, maximum: RECENT_LIMIT.max },
        offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - RECENT_LIMIT.max, description: 'Number of matching memories to skip, default 0. Use nextOffset from the preceding page; keep the same project, date filters and limit.' },
        ...DATE_PROPERTIES,
      },
      required: [],
    },
  },
  {
    name: 'projects',
    title: 'List memory projects',
    annotations: READ_ONLY,
    description: 'List the projects you can read, with their ids, names, note counts and last memory activity. Use when the user names a project, then pass its id to search, context or recent. You can search without a project id. Read-only.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'fetch',
    title: 'Read a memory',
    annotations: READ_ONLY,
    description: 'Read one memory in full using an id returned by search or recent. Returns its title, complete text, project, type, date and source metadata. The url is null when no account viewer link exists. Only memories you can read are returned. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Memory id returned by search or recent.' },
        projectId: { type: 'string', description: 'Optional project id from projects. Only return the memory if it belongs to this project; a project-limited key stays in its project.' },
      },
      required: ['id'],
    },
  },
];

function clampLimit(raw: unknown, spec: { default: number; max: number }): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return spec.default;
  return Math.min(Math.max(1, Math.trunc(raw)), spec.max);
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`"${key}" is required`);
  }
  return value;
}

function branchArg(args: Record<string, unknown>): { branch?: string } {
  const branch = normalizeBranch(args.branch);
  return branch ? { branch } : {};
}

function dateBound(raw: unknown, key: 'since' | 'until'): { value: string; micros: bigint; exclusive: boolean } | undefined {
  if (raw === undefined) return undefined;
  const invalid = () => new Error(`"${key}" must be a valid ISO date (YYYY-MM-DD) or ISO date-time with Z or a timezone offset (up to six fractional second digits)`);
  if (typeof raw !== 'string' || raw.trim() !== raw) throw invalid();
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  if (!dateOnly && !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/.test(raw)) {
    throw invalid();
  }
  const day = raw.slice(0, 10);
  const midnight = Date.parse(`${day}T00:00:00.000Z`);
  // Date.parse normalizes impossible dates such as February 29 in a non-leap year.
  if (day.startsWith('0000') || !Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) {
    throw invalid();
  }
  const exclusive = dateOnly && key === 'until';
  const epoch = dateOnly ? midnight + (exclusive ? 86_400_000 : 0) : Date.parse(raw);
  if (!Number.isFinite(epoch)) throw invalid();
  const fraction = dateOnly ? '' : /\.(\d+)/.exec(raw)?.[1] ?? '';
  // Preserve Postgres's microseconds when comparing bounds within the same millisecond.
  const micros = BigInt(epoch) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3));
  const value = dateOnly ? new Date(epoch).toISOString().replace(/^\+0/, '') : raw;
  return { value, micros, exclusive };
}

function dateRange(args: Record<string, unknown>): RecallDateRange {
  const since = dateBound(args.since, 'since');
  const until = dateBound(args.until, 'until');
  if (since && until && (since.micros > until.micros || (until.exclusive && since.micros === until.micros))) {
    throw new Error('"since" must be on or before "until"; a date-only "until" includes that whole UTC day');
  }
  return {
    ...(since ? { since: since.value } : {}),
    ...(until ? { until: until.value, untilExclusive: until.exclusive } : {}),
  };
}

function recentOffset(raw: unknown): number {
  if (raw === undefined) return 0;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > Number.MAX_SAFE_INTEGER - RECENT_LIMIT.max) {
    throw new Error('"offset" must be a non-negative safe integer with room for the next page');
  }
  return raw;
}

function jsonResult(payload: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function projectOf(args: Record<string, unknown>, onlyProject: string | null): string | undefined {
  const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : undefined;
  if (onlyProject && projectId && projectId !== onlyProject) {
    throw new Error('API key is scoped to a different project');
  }
  return projectId || onlyProject || undefined;
}

// What a person asking about their memory can use. Internal ids, sync bookkeeping and the
// note writer's own details stay on the server; the creation time is a readable date.
const INTERNAL_FIELDS = ['teamId', 'serverSessionId', 'contentSessionId', 'updatedAtEpoch', 'createdAtEpoch'];
const METADATA_KEPT = ['title', 'subtitle', 'project', 'branch', 'source', 'facts', 'concepts', 'files_read', 'files_modified', 'filesRead', 'filesModified'];

function memoryForReader(memory: unknown): unknown {
  if (!memory || typeof memory !== 'object') return memory;
  const row = { ...(memory as Record<string, unknown>) };
  if (typeof row.createdAtEpoch === 'number' && row.created === undefined) row.created = new Date(row.createdAtEpoch).toISOString();
  for (const field of INTERNAL_FIELDS) delete row[field];
  if (row.metadata && typeof row.metadata === 'object') {
    const metadata = row.metadata as Record<string, unknown>;
    row.metadata = Object.fromEntries(METADATA_KEPT.filter(key => metadata[key] !== undefined).map(key => [key, metadata[key]]));
  }
  return row;
}

function searchItem(observation: unknown): Record<string, unknown> {
  const row = memoryForReader(observation) as Record<string, unknown>;
  const content = typeof row.content === 'string' ? row.content : '';
  return {
    ...row,
    title: row.title || content.split('\n')[0].slice(0, 120) || 'Untitled memory',
    text: content.replace(/\s+/g, ' ').trim().slice(0, 240),
    url: row.url ?? null,
  };
}

async function dispatchToolCall(
  backend: RecallBackend,
  name: string,
  args: Record<string, unknown>,
  onlyProject: string | null,
): Promise<CallToolResult> {
  if (name === 'search') {
    const observations = await backend.search({
      projectId: projectOf(args, onlyProject),
      query: requireString(args, 'query'),
      limit: clampLimit(args.limit, SEARCH_LIMIT),
      ...branchArg(args),
      ...dateRange(args),
    });
    const items = observations.map(searchItem);
    return jsonResult({
      observations: items,
      results: items.map(({ id, title, text, url, projectId, project }) => ({ id, title, text, url, projectId, project })),
    });
  }
  if (name === 'context') {
    const observations = (await backend.context({
      projectId: projectOf(args, onlyProject),
      query: requireString(args, 'query'),
      limit: clampLimit(args.limit, CONTEXT_LIMIT),
      ...branchArg(args),
    })).map(memoryForReader);
    const context = observations
      .map((o) => (o as { content?: unknown }).content)
      .filter((t): t is string => typeof t === 'string' && t.length > 0)
      .join('\n\n');
    return jsonResult({ observations, context });
  }
  if (name === 'recent') {
    const limit = clampLimit(args.limit, RECENT_LIMIT);
    const offset = recentOffset(args.offset);
    const rows = await backend.recent({
      projectId: projectOf(args, onlyProject),
      limit: limit + 1,
      offset,
      ...dateRange(args),
    });
    const observations = rows.slice(0, limit).map(memoryForReader);
    const hasMore = rows.length > limit;
    return jsonResult({ observations, hasMore, nextOffset: hasMore ? offset + observations.length : null });
  }
  if (name === 'projects') {
    return jsonResult({ projects: await backend.projects({ projectId: onlyProject ?? undefined }) });
  }
  if (name === 'fetch') {
    const memory = await backend.fetch({ id: requireString(args, 'id'), projectId: projectOf(args, onlyProject) });
    if (!memory) throw new Error('Memory not found');
    return jsonResult(memoryForReader(memory));
  }
  throw new Error(`Unknown tool: ${name}`);
}

/** `onlyProject` is the project the caller's key is limited to; tools use it when the caller leaves projectId out. */
export function createRecallMcpServer(backend: RecallBackend, version: string, onlyProject: string | null = null): Server {
  const server = new Server(
    { name: 'memindex', version },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      return await dispatchToolCall(backend, name, args, onlyProject);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('SYSTEM', 'recall MCP tool call failed', { tool: name }, err);
      return { isError: true, content: [{ type: 'text', text: err.message }] };
    }
  });

  return server;
}

export const RECALL_MCP_TOOLS = TOOLS;
