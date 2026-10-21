import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { logger } from '../../utils/logger.js';

export interface RecallBackend {
  search(args: { projectId: string; query: string; limit: number }): Promise<unknown[]>;
  context(args: { projectId: string; query: string; limit: number }): Promise<unknown[]>;
  recent(args: { projectId: string; limit: number }): Promise<unknown[]>;
}

const SEARCH_LIMIT = { default: 20, max: 100 };
const CONTEXT_LIMIT = { default: 10, max: 50 };
const RECENT_LIMIT = { default: 20, max: 100 };

const TOOLS: Tool[] = [
  {
    name: 'search',
    description:
      'Full-text search your memindex memory for a project. Returns matching observations (most relevant first).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project to search within.' },
        query: { type: 'string', description: 'Search query.' },
        limit: { type: 'integer', minimum: 1, maximum: SEARCH_LIMIT.max },
      },
      required: ['projectId', 'query'],
    },
  },
  {
    name: 'context',
    description:
      'Like search, but also returns a concatenated context string ready to inject into a prompt.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project to search within.' },
        query: { type: 'string', description: 'Search query.' },
        limit: { type: 'integer', minimum: 1, maximum: CONTEXT_LIMIT.max },
      },
      required: ['projectId', 'query'],
    },
  },
  {
    name: 'recent',
    description: 'List the most recent observations for a project (newest first).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project to list.' },
        limit: { type: 'integer', minimum: 1, maximum: RECENT_LIMIT.max },
      },
      required: ['projectId'],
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

function jsonResult(payload: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

async function dispatchToolCall(
  backend: RecallBackend,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  if (name === 'search') {
    const observations = await backend.search({
      projectId: requireString(args, 'projectId'),
      query: requireString(args, 'query'),
      limit: clampLimit(args.limit, SEARCH_LIMIT),
    });
    return jsonResult({ observations });
  }
  if (name === 'context') {
    const observations = await backend.context({
      projectId: requireString(args, 'projectId'),
      query: requireString(args, 'query'),
      limit: clampLimit(args.limit, CONTEXT_LIMIT),
    });
    const context = observations
      .map((o) => (o as { content?: unknown }).content)
      .filter((t): t is string => typeof t === 'string' && t.length > 0)
      .join('\n\n');
    return jsonResult({ observations, context });
  }
  if (name === 'recent') {
    const observations = await backend.recent({
      projectId: requireString(args, 'projectId'),
      limit: clampLimit(args.limit, RECENT_LIMIT),
    });
    return jsonResult({ observations });
  }
  throw new Error(`Unknown tool: ${name}`);
}

export function createRecallMcpServer(backend: RecallBackend, version: string): Server {
  const server = new Server(
    { name: 'memindex', version },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      return await dispatchToolCall(backend, name, args);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('SYSTEM', 'recall MCP tool call failed', { tool: name }, err);
      return { isError: true, content: [{ type: 'text', text: err.message }] };
    }
  });

  return server;
}

export const RECALL_MCP_TOOLS = TOOLS;
