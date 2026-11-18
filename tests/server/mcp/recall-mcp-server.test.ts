import { describe, it, expect } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRecallMcpServer, type RecallBackend } from '../../../src/server/mcp/recall-mcp-server.js';

interface Recorded {
  search: Array<Parameters<RecallBackend['search']>[0]>;
  context: Array<{ projectId?: string; query: string; limit: number; branch?: string }>;
  recent: Array<Parameters<RecallBackend['recent']>[0]>;
}

function makeBackend(overrides: Partial<RecallBackend> = {}): { backend: RecallBackend; calls: Recorded } {
  const calls: Recorded = { search: [], context: [], recent: [] };
  const observations = [
    { id: 'o1', content: 'alpha' },
    { id: 'o2', content: 'beta' },
  ];
  const backend: RecallBackend = {
    search: async (args) => {
      calls.search.push(args);
      return observations;
    },
    context: async (args) => {
      calls.context.push(args);
      return observations;
    },
    recent: async (args) => {
      calls.recent.push(args);
      return [{ id: 'r1', content: 'recent-one' }];
    },
    projects: async () => [{ id: 'p1', name: 'First project', noteCount: 2, lastActivity: null }],
    fetch: async ({ id }) => id === 'o1' ? { id, title: 'Alpha', text: 'alpha in full', url: null, project: { id: 'p1', name: 'First project' }, type: 'manual', date: '2026-11-15T00:00:00.000Z', metadata: {} } : null,
    ...overrides,
  };
  return { backend, calls };
}

async function connectClient(backend: RecallBackend, onlyProject: string | null = null): Promise<Client> {
  const server = createRecallMcpServer(backend, '9.9.9', onlyProject);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0' }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function textOf(result: { content: unknown }): string {
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  return first?.text ?? '';
}

describe('createRecallMcpServer', () => {
  it('lists exactly the read-only recall tools', async () => {
    const client = await connectClient(makeBackend().backend);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['context', 'fetch', 'projects', 'recent', 'search']);
    await client.close();
  });

  it('marks every tool read-only, closed-world and non-destructive for plugin directories', async () => {
    const client = await connectClient(makeBackend().backend);
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.title).toBeTruthy();
      expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    }
    await client.close();
  });

  it('allows search, context and recent without a project for an account', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend);
    for (const name of ['search', 'context', 'recent']) {
      const res = await client.callTool({ name, arguments: name === 'recent' ? {} : { query: 'hello' } });
      expect(res.isError).not.toBe(true);
      expect(JSON.parse(textOf(res)).observations.length).toBeGreaterThan(0);
    }
    expect(calls.search[0].projectId).toBeUndefined();
    expect(calls.context[0].projectId).toBeUndefined();
    expect(calls.recent[0].projectId).toBeUndefined();
    await client.close();
  });

  it('defaults every recall tool to the limited project and refuses an override', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend, 'only-project');
    for (const name of ['search', 'context', 'recent']) {
      await client.callTool({ name, arguments: { query: 'hello' } });
      const res = await client.callTool({ name, arguments: { projectId: 'other', query: 'hello' } });
      expect(res.isError).toBe(true);
    }
    expect(calls.search).toHaveLength(1);
    expect(calls.context).toHaveLength(1);
    expect(calls.recent).toHaveLength(1);
    expect(calls.search[0].projectId).toBe('only-project');
    expect(calls.context[0].projectId).toBe('only-project');
    expect(calls.recent[0].projectId).toBe('only-project');
    await client.close();
  });

  it('lists projects and fetches full memories by the ids from search', async () => {
    const client = await connectClient(makeBackend().backend);
    const projects = JSON.parse(textOf(await client.callTool({ name: 'projects', arguments: {} })));
    expect(projects.projects).toEqual([{ id: 'p1', name: 'First project', noteCount: 2, lastActivity: null }]);
    const memory = JSON.parse(textOf(await client.callTool({ name: 'fetch', arguments: { id: 'o1' } })));
    expect(memory).toMatchObject({ id: 'o1', title: 'Alpha', text: 'alpha in full', url: null, project: { id: 'p1', name: 'First project' }, type: 'manual', date: '2026-11-15T00:00:00.000Z', metadata: {} });
    for (const id of ['missing', 'forbidden']) {
      const result = await client.callTool({ name: 'fetch', arguments: { id } });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe('Memory not found');
    }
    const invalid = await client.callTool({ name: 'fetch', arguments: {} });
    expect(invalid.isError).toBe(true);
    await client.close();
  });

  it('search forwards args, clamps the limit, and returns observations', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend);
    const res = await client.callTool({
      name: 'search',
      arguments: { projectId: 'p1', query: 'hello', limit: 9999 },
    });
    expect(calls.search[0]).toEqual({ projectId: 'p1', query: 'hello', limit: 100 });
    const payload = JSON.parse(textOf(res));
    expect(payload.observations).toHaveLength(2);
    expect(payload.observations[0]).toMatchObject({ id: 'o1', content: 'alpha', title: 'alpha', text: 'alpha', url: null });
    expect(payload.results).toEqual([
      { id: 'o1', title: 'alpha', text: 'alpha', url: null },
      { id: 'o2', title: 'beta', text: 'beta', url: null },
    ]);
    await client.close();
  });

  it('context routes through backend.context and packs a joined string', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend);
    const res = await client.callTool({ name: 'context', arguments: { projectId: 'p1', query: 'hi' } });
    expect(calls.context).toHaveLength(1);
    expect(calls.search).toHaveLength(0);
    expect(JSON.parse(textOf(res)).context).toBe('alpha\n\nbeta');
    await client.close();
  });

  it('forwards a trimmed branch to search and context and drops one that is not a string', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend);
    await client.callTool({ name: 'search', arguments: { projectId: 'p1', query: 'q', branch: '  feat/x ' } });
    await client.callTool({ name: 'context', arguments: { projectId: 'p1', query: 'q', branch: 'feat/x' } });
    await client.callTool({ name: 'search', arguments: { projectId: 'p1', query: 'q', branch: 7 } });
    expect(calls.search[0]!.branch).toBe('feat/x');
    expect(calls.context[0]!.branch).toBe('feat/x');
    expect(calls.search[1]).toEqual({ projectId: 'p1', query: 'q', limit: 20 });
    await client.close();
  });

  it('recent calls the recent backend with the default limit', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend);
    await client.callTool({ name: 'recent', arguments: { projectId: 'p2' } });
    expect(calls.recent[0]).toEqual({ projectId: 'p2', limit: 21, offset: 0 });
    await client.close();
  });

  it('advertises date filtering for today and paging through recent memories', async () => {
    const client = await connectClient(makeBackend().backend);
    const { tools } = await client.listTools();
    for (const name of ['search', 'recent']) {
      const tool = tools.find(t => t.name === name)!;
      expect(tool.inputSchema.properties).toHaveProperty('since');
      expect(tool.inputSchema.properties).toHaveProperty('until');
      expect(tool.description).toMatch(/today/i);
      expect(tool.description).toContain('since');
      expect(tool.description).toContain('until');
    }
    const recent = tools.find(t => t.name === 'recent')!;
    expect(recent.inputSchema.properties).toHaveProperty('offset');
    expect(recent.description).toContain('nextOffset');
    expect(recent.description).toContain('hasMore');
    await client.close();
  });

  it('normalizes whole UTC days and preserves inclusive date-time bounds for both tools', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend, 'only-project');
    for (const name of ['search', 'recent'] as const) {
      await client.callTool({ name, arguments: { query: 'work', since: '2026-11-15', until: '2026-11-15' } });
      expect(calls[name][0]).toMatchObject({
        projectId: 'only-project', since: '2026-11-15T00:00:00.000Z',
        until: '2026-11-16T00:00:00.000Z', untilExclusive: true,
      });
      await client.callTool({ name, arguments: {
        query: 'work', since: '2026-11-15T07:00:00-05:00', until: '2026-11-15T13:00:00Z',
      } });
      expect(calls[name][1]).toMatchObject({
        since: '2026-11-15T07:00:00-05:00', until: '2026-11-15T13:00:00Z',
        untilExclusive: false,
      });
    }
    await client.close();
  });

  it('accepts leap days and minute or microsecond precision with an explicit timezone', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend);
    for (const name of ['search', 'recent'] as const) {
      for (const since of ['2024-02-29', '2026-11-15T12:00Z', '2026-11-15T12:00:00.123456Z']) {
        const result = await client.callTool({ name, arguments: { query: 'work', since } });
        expect(result.isError).not.toBe(true);
      }
      expect(calls[name]).toHaveLength(3);
      expect(calls[name][0].since).toBe('2024-02-29T00:00:00.000Z');
      expect(calls[name][2].since).toBe('2026-11-15T12:00:00.123456Z');
    }
    await client.close();
  });

  it('rejects invalid calendar dates, non-ISO values and reversed ranges before reading memory', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend);
    for (const name of ['search', 'recent']) {
      for (const key of ['since', 'until']) {
        for (const value of ['', null, 123, 'yesterday', '11/15/2026', '2026-11-15\n', '0000-01-01', '2026-02-29', '2026-11-31',
          '2026-02-29T12:00:00Z', '2026-11-15T25:00:00Z', '2026-11-15T12:60:00Z',
          '2026-11-15T12:00:60Z', '2026-11-15T12:00:00', '2026-11-15T12:00:00+25:00']) {
          const result = await client.callTool({ name, arguments: { query: 'work', [key]: value } });
          expect(result.isError).toBe(true);
          expect(textOf(result)).toContain(key);
          expect(textOf(result)).toMatch(/ISO/i);
        }
      }
      for (const range of [
        { since: '2026-11-16', until: '2026-11-15' },
        { since: '2026-11-15T13:00:00Z', until: '2026-11-15T12:00:00Z' },
        { since: '2026-11-15T12:00:00.123457Z', until: '2026-11-15T12:00:00.123456Z' },
      ]) {
        const result = await client.callTool({ name, arguments: { query: 'work', ...range } });
        expect(result.isError).toBe(true);
        expect(textOf(result)).toMatch(/since.*until/);
      }
    }
    expect(calls.search).toHaveLength(0);
    expect(calls.recent).toHaveLength(0);
    await client.close();
  });

  it('returns only the requested page and reports an exact full final page without more', async () => {
    const rows = Array.from({ length: 200 }, (_, index) => ({ id: `note-${index}` }));
    const { backend } = makeBackend({ recent: async ({ offset = 0, limit }) => rows.slice(offset, offset + limit) });
    const client = await connectClient(backend, 'only-project');
    const first = JSON.parse(textOf(await client.callTool({ name: 'recent', arguments: { limit: 100 } })));
    expect(first.observations).toEqual(rows.slice(0, 100));
    expect(first).toMatchObject({ hasMore: true, nextOffset: 100 });
    const last = JSON.parse(textOf(await client.callTool({ name: 'recent', arguments: { limit: 100, offset: first.nextOffset } })));
    expect(last.observations).toEqual(rows.slice(100));
    expect(last).toMatchObject({ hasMore: false, nextOffset: null });
    await client.close();
  });

  it('rejects invalid recent offsets instead of repeating a page', async () => {
    const { backend, calls } = makeBackend();
    const client = await connectClient(backend);
    for (const offset of [-1, 1.5, '100', null, Number.MAX_SAFE_INTEGER + 1]) {
      const result = await client.callTool({ name: 'recent', arguments: { offset } });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('offset');
    }
    expect(calls.recent).toHaveLength(0);
    await client.close();
  });

  it('a missing required arg is a tool error, not a transport throw', async () => {
    const client = await connectClient(makeBackend().backend);
    const res = await client.callTool({ name: 'search', arguments: { projectId: 'p1' } });
    expect(res.isError).toBe(true);
    await client.close();
  });

  it('a backend project-scope rejection surfaces as a tool error', async () => {
    const { backend } = makeBackend({
      search: async () => {
        throw new Error('API key is scoped to a different project');
      },
    });
    const client = await connectClient(backend);
    const res = await client.callTool({ name: 'search', arguments: { projectId: 'other', query: 'x' } });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('different project');
    await client.close();
  });

  it('an unknown tool is a tool error', async () => {
    const client = await connectClient(makeBackend().backend);
    const res = await client.callTool({ name: 'nope', arguments: {} });
    expect(res.isError).toBe(true);
    await client.close();
  });
  it('answers with what a reader needs and keeps internal ids and sync bookkeeping on the server', async () => {
    const stored = {
      id: 'n1', projectId: 'p1', project: { id: 'p1', name: 'First project' }, kind: 'decision', branch: 'main',
      content: 'Use one idempotency key per checkout attempt', title: 'Idempotency', url: null,
      teamId: 'team-secret', serverSessionId: 'srv-1', contentSessionId: 'host-1',
      createdAtEpoch: Date.UTC(2026, 10, 15, 12, 0, 0), updatedAtEpoch: Date.UTC(2026, 10, 15, 12, 0, 1),
      metadata: { project: 'shop/wt', facts: ['one key per attempt'], syncId: 'observation:abc', syncDevice: 'dev-1', discoveryTokens: 900, generatedByModel: 'm', model: 'm', provider: 'p' },
    };
    const { backend } = makeBackend({
      search: async () => [stored], context: async () => [stored], recent: async () => [stored], fetch: async () => stored,
    });
    const client = await connectClient(backend);
    const answers = [
      JSON.parse(textOf(await client.callTool({ name: 'search', arguments: { query: 'key' } }))).observations[0],
      JSON.parse(textOf(await client.callTool({ name: 'context', arguments: { query: 'key' } }))).observations[0],
      JSON.parse(textOf(await client.callTool({ name: 'recent', arguments: {} }))).observations[0],
      JSON.parse(textOf(await client.callTool({ name: 'fetch', arguments: { id: 'n1' } }))),
    ];
    for (const memory of answers) {
      expect(memory).toMatchObject({ id: 'n1', projectId: 'p1', project: { name: 'First project' }, kind: 'decision', branch: 'main', created: '2026-11-15T12:00:00.000Z' });
      expect(memory.metadata).toEqual({ project: 'shop/wt', facts: ['one key per attempt'] });
      for (const field of ['teamId', 'serverSessionId', 'contentSessionId', 'createdAtEpoch', 'updatedAtEpoch']) expect(memory).not.toHaveProperty(field);
    }
    await client.close();
  });
});
