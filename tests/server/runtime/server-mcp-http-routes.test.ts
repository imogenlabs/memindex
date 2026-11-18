import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import { randomUUID } from 'crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '../../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
import { logger } from '../../../src/utils/logger.js';
import { setTextEmbedderForTesting } from '../../../src/server/embeddings/local-embedder.js';
import { ObservationEmbeddingLoop } from '../../../src/server/embeddings/observation-embedding-loop.js';
import { createIsolatedSchema, newApiKey, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('POST /v1/mcp — remote authenticated MCP recall (streamable HTTP)', () => {
  if (!testDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let storage: PostgresStorageRepositories;
  let server: Server;
  let port: number;
  let teamId: string;
  let projectId: string;
  let apiKeyRaw: string;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
    ];
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_mcp_http');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'team' });
    const project = await storage.projects.create({ teamId: team.id, name: 'p' });
    teamId = team.id;
    projectId = project.id;

    const { raw, hash } = newApiKey();
    apiKeyRaw = raw;
    await storage.teams.ensureMember({ teamId: teamId, userId: 'test', role: 'owner' });
    await storage.auth.createApiKey({
      keyHash: hash,
      teamId,
      projectId,
      actorId: 'test',
      scopes: ['memories:read'],
    });

    await storage.observations.create({
      projectId, teamId, kind: 'manual',
      content: 'The login bug was a stale CSRF cookie on the callback.',
      createdAt: new Date('2026-11-17T12:00:00Z'),
    });
    await storage.observations.create({
      projectId, teamId, kind: 'manual',
      content: 'We chose per-user namespaces for the shared cloud instance.',
      createdAt: new Date('2026-11-17T12:00:00Z'),
    });

    server = new Server({
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: mock(() => Promise.resolve()),
      onRestart: mock(() => Promise.resolve()),
      workerPath: '/test/worker.cjs',
      runtime: 'server-beta',
      getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    });
    server.registerRoutes(new ServerV1PostgresRoutes({
      pool: pool as never,
      queueManager: new DisabledServerQueueManager('disabled in tests'),
      authMode: 'api-key',
    }));
    server.finalizeRoutes();
    await server.listen(0, '127.0.0.1');
    const address = server.getHttpServer()?.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    port = address.port;
  });

  afterEach(async () => {
    try { await server.close(); } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ERR_SERVER_NOT_RUNNING') throw error;
    }
    await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
    client.release();
    await pool.end();
    loggerSpies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  function connectMcp(key: string): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${port}/v1/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${key}` } } },
    );
    const mcp = new Client({ name: 'integration-test', version: '0' }, { capabilities: {} });
    return mcp.connect(transport).then(() => mcp);
  }

  function textOf(result: { content: unknown }): string {
    return (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
  }

  it('lists the recall tools over HTTP with a valid key', async () => {
    const mcp = await connectMcp(apiKeyRaw);
    const { tools } = await mcp.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(['context', 'fetch', 'projects', 'recent', 'search']);
    await mcp.close();
  });

  it('recent returns the team-scoped observations', async () => {
    const mcp = await connectMcp(apiKeyRaw);
    const res = await mcp.callTool({ name: 'recent', arguments: { projectId, limit: 10 } });
    const { observations } = JSON.parse(textOf(res));
    expect(observations.length).toBe(2);
    const contents = observations.map((o: { content: string }) => o.content).join(' ');
    expect(contents).toContain('CSRF cookie');
    await mcp.close();
  });

  it('search finds an observation by content', async () => {
    const mcp = await connectMcp(apiKeyRaw);
    const res = await mcp.callTool({ name: 'search', arguments: { projectId, query: 'login bug' } });
    const { observations } = JSON.parse(textOf(res));
    expect(observations.some((o: { content: string }) => o.content.includes('login bug'))).toBe(true);
    await mcp.close();
  });

  async function accountKey(role: 'owner' | 'member' | 'viewer' = 'owner', scopes = ['memories:read']): Promise<string> {
    const { raw, hash } = newApiKey();
    const actorId = `actor-${randomUUID()}`;
    await storage.teams.ensureMember({ teamId, userId: actorId, role });
    await storage.auth.createApiKey({ id: `oauth-${randomUUID()}`, keyHash: hash, teamId, projectId: null, actorId, scopes });
    return raw;
  }

  async function datedNotes() {
    const second = await storage.projects.create({ teamId, name: 'Another project' });
    const otherTeam = await storage.teams.create({ name: 'Another team' });
    const forbidden = await storage.projects.create({ teamId: otherTeam.id, name: 'Private' });
    const rows = [];
    for (const createdAt of ['2026-11-14T23:59:59.999Z', '2026-11-15T00:00:00Z',
      '2026-11-15T12:00:00Z', '2026-11-15T23:59:59.999Z', '2026-11-16T00:00:00Z']) {
      rows.push(await storage.observations.create({
        teamId, projectId, content: 'Calendar work', createdAt: new Date(createdAt),
      }));
    }
    // Postgres can store more precision than JavaScript's millisecond clock.
    await client.query("UPDATE observations SET created_at = '2026-11-15T23:59:59.999999Z', updated_at = now() WHERE id = $1", [rows[3].id]);
    const extra = await storage.observations.create({
      teamId, projectId: second.id, content: 'Calendar work', createdAt: new Date('2026-11-15T12:00:00Z'),
    });
    await storage.observations.create({
      teamId: otherTeam.id, projectId: forbidden.id, content: 'Calendar work', createdAt: new Date('2026-11-15T12:00:00Z'),
    });
    return { rows, second, extra };
  }

  it('filters whole UTC days by creation time for word search and recent, preserving credential scope', async () => {
    const { rows, second, extra } = await datedNotes();
    for (const key of [apiKeyRaw, await accountKey()]) {
      const mcp = await connectMcp(key);
      try {
        for (const name of ['search', 'recent']) {
          const result = await mcp.callTool({ name, arguments: { query: 'calendar', since: '2026-11-15', until: '2026-11-15' } });
          expect(result.isError).not.toBe(true);
          const body = JSON.parse(textOf(result));
          const expected = rows.slice(1, 4).map(row => row.id);
          if (key !== apiKeyRaw) expected.push(extra.id);
          expect(new Set(body.observations.map((o: any) => o.id))).toEqual(new Set(expected));
          if (name === 'search') expect(body.results.map((o: any) => o.id)).toEqual(body.observations.map((o: any) => o.id));
          const explicit = await mcp.callTool({ name, arguments: {
            projectId: second.id, query: 'calendar', since: '2026-11-15', until: '2026-11-15',
          } });
          if (key === apiKeyRaw) expect(explicit.isError).toBe(true);
          else expect(JSON.parse(textOf(explicit)).observations.map((o: any) => o.id)).toEqual([extra.id]);
          const limited = await mcp.callTool({ name, arguments: {
            query: 'calendar', since: '2026-11-15T12:00:00Z', until: '2026-11-15T12:00:00Z', limit: 1,
          } });
          expect(limited.isError).not.toBe(true);
          const limitedRows = JSON.parse(textOf(limited)).observations;
          expect(limitedRows).toHaveLength(1);
          expect([rows[2].id, ...(key === apiKeyRaw ? [] : [extra.id])]).toContain(limitedRows[0].id);
        }
      } finally { await mcp.close(); }
    }
  });

  it('applies inclusive date-time bounds with offsets and either one-sided bound', async () => {
    const { rows } = await datedNotes();
    const mcp = await connectMcp(apiKeyRaw);
    try {
      for (const name of ['search', 'recent']) {
        for (const [range, expected] of [
          [{ since: '2026-11-15T07:00:00-05:00', until: '2026-11-15T13:00:00+01:00' }, [rows[2].id]],
          [{ until: '2026-11-15T00:00:00Z' }, [rows[0].id, rows[1].id]],
          [{ since: '2026-11-15T23:59:59.999999Z', until: '2026-11-15T23:59:59.999999Z' }, [rows[3].id]],
          [{ until: '2026-11-15T23:59:59.999998Z' }, [rows[0].id, rows[1].id, rows[2].id]],
          [{ since: '2026-11-15T23:59:59Z', until: '2026-11-16' }, [rows[3].id, rows[4].id]],
          [{ since: '2099-01-01' }, []],
        ] as const) {
          const result = await mcp.callTool({ name, arguments: { query: 'calendar', ...range } });
          expect(result.isError).not.toBe(true);
          expect(new Set(JSON.parse(textOf(result)).observations.map((o: any) => o.id))).toEqual(new Set(expected));
        }
      }
    } finally { await mcp.close(); }
  });

  it('returns clear date errors over HTTP without reading or auditing memories', async () => {
    const mcp = await connectMcp(apiKeyRaw);
    try {
      for (const name of ['search', 'recent']) {
        for (const range of [
          { since: '2026-02-29' }, { until: 'not-a-date' },
          { since: '2026-11-16', until: '2026-11-15' },
        ]) {
          const result = await mcp.callTool({ name, arguments: { query: 'login', ...range } });
          expect(result.isError).toBe(true);
          expect(textOf(result)).toContain('since' in range ? 'since' : 'until');
        }
      }
      const reads = await client.query("SELECT id FROM audit_log WHERE team_id = $1 AND action = 'observation.read'", [teamId]);
      expect(reads.rows).toHaveLength(0);
    } finally { await mcp.close(); }
  });

  it('filters search by meaning before ranking and limiting, within the allowed projects', async () => {
    const { rows, extra } = await datedNotes();
    const embed = async (texts: string[]) => texts.map(() => [1, ...new Array(383).fill(0)]);
    setTextEmbedderForTesting(embed);
    try {
      // Include the two setup notes as well as all seven dated notes in this batch.
      const loop = new ObservationEmbeddingLoop(pool, { batchSize: 9, getEmbedder: async () => embed });
      expect(await loop.runOnce()).toBe(9);
      for (const key of [apiKeyRaw, await accountKey()]) {
        const mcp = await connectMcp(key);
        try {
          const result = await mcp.callTool({ name: 'search', arguments: {
            query: 'unrelated terminology', since: '2026-11-15', until: '2026-11-15', limit: 100, branch: 'feat/calendar',
          } });
          expect(result.isError).not.toBe(true);
          const expected = rows.slice(1, 4).map(row => row.id);
          if (key !== apiKeyRaw) expected.push(extra.id);
          expect(new Set(JSON.parse(textOf(result)).observations.map((o: any) => o.id))).toEqual(new Set(expected));
          const limited = await mcp.callTool({ name: 'search', arguments: {
            query: 'unrelated terminology', since: '2026-11-15T12:00:00Z', until: '2026-11-15T12:00:00Z', limit: 1,
          } });
          expect(JSON.parse(textOf(limited)).observations).toHaveLength(1);
          expect([rows[2].id, ...(key === apiKeyRaw ? [] : [extra.id])]).toContain(JSON.parse(textOf(limited)).observations[0].id);
        } finally { await mcp.close(); }
      }
    } finally { setTextEmbedderForTesting(undefined); }
  });

  it('pages recent past 100 with a stable order, date filters and project-limited keys', async () => {
    const second = await storage.projects.create({ teamId, name: 'Another project' });
    const otherTeam = await storage.teams.create({ name: 'Private team' });
    const forbidden = await storage.projects.create({ teamId: otherTeam.id, name: 'Private project' });
    for (const [project, team] of [[projectId, teamId], [second.id, teamId], [forbidden.id, otherTeam.id]]) {
      await client.query(`INSERT INTO observations (id, project_id, team_id, kind, content, created_at, updated_at)
        SELECT $1 || '-' || lpad(n::text, 3, '0'), $1, $2, 'manual', 'Paged work',
          '2026-11-15T12:00:00Z'::timestamptz, '2026-11-15T12:00:00Z'::timestamptz FROM generate_series(1, 205) n`, [project, team]);
      // Editing a note must not move it between pages of activity created at the same time.
      await client.query("UPDATE observations SET updated_at = '2026-11-18T00:00:00Z' WHERE id = $1", [`${project}-001`]);
    }
    for (const key of [apiKeyRaw, await accountKey()]) {
      const mcp = await connectMcp(key);
      try {
        const ids: string[] = [];
        let offset = 0;
        const expectedCount = key === apiKeyRaw ? 205 : 410;
        for (let page = 0; page < 5; page++) {
          const result = await mcp.callTool({ name: 'recent', arguments: { since: '2026-11-15', until: '2026-11-15', limit: 100, offset } });
          expect(result.isError).not.toBe(true);
          const body = JSON.parse(textOf(result));
          const expectedLength = Math.min(100, expectedCount - offset);
          expect(body.observations).toHaveLength(expectedLength);
          expect(body.observations.every((o: any) => key === apiKeyRaw ? o.projectId === projectId : [projectId, second.id].includes(o.projectId))).toBe(true);
          ids.push(...body.observations.map((o: any) => o.id));
          const hasMore = ids.length < expectedCount;
          expect(body.hasMore).toBe(hasMore);
          expect(body.nextOffset).toBe(hasMore ? offset + expectedLength : null);
          if (!hasMore) break;
          offset = body.nextOffset;
        }
        expect(ids).toHaveLength(expectedCount);
        expect(new Set(ids).size).toBe(expectedCount);
        expect(ids).toEqual([...ids].sort().reverse());
        const empty = JSON.parse(textOf(await mcp.callTool({ name: 'recent', arguments: {
          since: '2026-11-15', until: '2026-11-15', offset: expectedCount,
        } })));
        expect(empty).toMatchObject({ observations: [], hasMore: false, nextOffset: null });
      } finally { await mcp.close(); }
    }
  });

  async function otherProjects() {
    const second = await storage.projects.create({ teamId, name: 'Second project' });
    const empty = await storage.projects.create({ teamId, name: 'Empty project' });
    const otherTeam = await storage.teams.create({ name: 'Other account' });
    const forbidden = await storage.projects.create({ teamId: otherTeam.id, name: 'Private project' });
    const readable = await storage.observations.create({
      projectId: second.id, teamId, kind: 'manual', content: 'The login bug needed a second fix. '.repeat(30),
      metadata: { title: 'Second login fix', source: 'chat', branch: 'feat/login' },
    });
    const secret = await storage.observations.create({ projectId: forbidden.id, teamId: otherTeam.id, content: 'The login bug is secret.' });
    const source = await storage.observationSources.addSource({
      observationId: readable.id, projectId: second.id, teamId,
      sourceType: 'manual', sourceId: 'chat-session', metadata: { origin: 'chat' },
    });
    return { second, empty, forbidden, readable, secret, source };
  }

  it('searches, builds context and lists recent across readable projects for OAuth accounts and team readers', async () => {
    const { second, secret } = await otherProjects();
    for (const role of ['owner', 'member', 'viewer'] as const) {
      const mcp = await connectMcp(await accountKey(role));
      for (const name of ['search', 'context', 'recent']) {
        const res = await mcp.callTool({ name, arguments: { query: 'login bug', limit: 10, branch: 'feat/login' } });
        expect(res.isError).not.toBe(true);
        const body = JSON.parse(textOf(res));
        expect(new Set(body.observations.map((o: any) => o.projectId))).toEqual(new Set([projectId, second.id]));
        expect(body.observations.every((o: any) => o.project.id === o.projectId && o.project.name)).toBe(true);
        expect(textOf(res)).not.toContain(secret.id);
        if (name === 'search') {
          expect(body.results.length).toBe(body.observations.length);
          expect(body.results.find((o: any) => o.projectId === second.id)).toMatchObject({ title: 'Second login fix', url: null });
          expect(body.results.every((o: any) => o.id && o.title && o.text.length <= 240 && o.url === null)).toBe(true);
          expect(body.observations.find((o: any) => o.projectId === second.id).content.length).toBeGreaterThan(240);
        }
        if (name === 'context') expect(body.context).toContain('second fix');
      }
      const filtered = await mcp.callTool({ name: 'recent', arguments: { projectId: second.id } });
      expect(JSON.parse(textOf(filtered)).observations.every((o: any) => o.projectId === second.id)).toBe(true);
      const limited = await mcp.callTool({ name: 'recent', arguments: { limit: 1 } });
      expect(JSON.parse(textOf(limited)).observations).toHaveLength(1);
      await mcp.close();
    }
  });

  it('keeps search by meaning inside the same team and project boundaries', async () => {
    const { readable, second, secret } = await otherProjects();
    const embed = async (texts: string[]) => texts.map(() => [1, ...new Array(383).fill(0)]);
    setTextEmbedderForTesting(embed);
    try {
      expect(await new ObservationEmbeddingLoop(pool, { getEmbedder: async () => embed }).runOnce()).toBe(4);
      for (const key of [await accountKey(), apiKeyRaw]) {
        const mcp = await connectMcp(key);
        try {
          // No fixture has these words: the results must come from the vectors.
          const res = await mcp.callTool({ name: 'search', arguments: { query: 'different terminology' } });
          expect(res.isError).not.toBe(true);
          const { observations } = JSON.parse(textOf(res));
          expect(observations).toHaveLength(key === apiKeyRaw ? 2 : 3);
          expect(observations.some((o: any) => o.id === readable.id)).toBe(key !== apiKeyRaw);
          expect(observations.some((o: any) => o.id === secret.id)).toBe(false);
          expect(new Set(observations.map((o: any) => o.projectId))).toEqual(new Set(key === apiKeyRaw ? [projectId] : [projectId, second.id]));
        } finally {
          await mcp.close();
        }
      }
    } finally {
      setTextEmbedderForTesting(undefined);
    }
  });

  it('lists only readable projects, including empty projects, with note counts and last activity', async () => {
    const { second, empty, forbidden, readable } = await otherProjects();
    const mcp = await connectMcp(await accountKey('viewer'));
    const { projects } = JSON.parse(textOf(await mcp.callTool({ name: 'projects', arguments: {} })));
    expect(new Set(projects.map((p: any) => p.id))).toEqual(new Set([projectId, second.id, empty.id]));
    expect(projects.find((p: any) => p.id === second.id)).toMatchObject({ name: 'Second project', noteCount: 1, lastActivity: new Date(readable.updatedAtEpoch).toISOString() });
    expect(projects.find((p: any) => p.id === empty.id)).toMatchObject({ noteCount: 0, lastActivity: null });
    expect(projects.some((p: any) => p.id === forbidden.id)).toBe(false);
    await mcp.close();
  });

  it('fetches full readable memories and conceals forbidden or unknown ids', async () => {
    const { readable, secret, source } = await otherProjects();
    const mcp = await connectMcp(await accountKey());
    const res = await mcp.callTool({ name: 'fetch', arguments: { id: readable.id } });
    expect(res.isError).not.toBe(true);
    expect(JSON.parse(textOf(res))).toMatchObject({
      id: readable.id, title: 'Second login fix', text: readable.content, url: null,
      project: { id: readable.projectId, name: 'Second project' }, type: 'manual',
      date: new Date(readable.createdAtEpoch).toISOString(), metadata: readable.metadata,
      sources: [{ id: source.id, sourceType: 'manual', sourceId: 'chat-session', metadata: { origin: 'chat' } }],
    });
    const denied = await mcp.callTool({ name: 'fetch', arguments: { id: secret.id } });
    const missing = await mcp.callTool({ name: 'fetch', arguments: { id: randomUUID() } });
    expect(denied.isError).toBe(true);
    expect(missing.isError).toBe(true);
    expect(textOf(denied)).toBe('Memory not found');
    expect(textOf(missing)).toBe(textOf(denied));
    await mcp.close();
  });

  it('keeps project-limited keys scoped for every tool', async () => {
    const { second, readable } = await otherProjects();
    const mcp = await connectMcp(apiKeyRaw);
    for (const name of ['search', 'context', 'recent']) {
      const res = await mcp.callTool({ name, arguments: { query: 'login bug' } });
      expect(res.isError).not.toBe(true);
      expect(JSON.parse(textOf(res)).observations.length).toBeGreaterThan(0);
      expect(JSON.parse(textOf(res)).observations.every((o: any) => o.projectId === projectId)).toBe(true);
      const forbidden = await mcp.callTool({ name, arguments: { projectId: second.id, query: 'login bug' } });
      expect(forbidden.isError).toBe(true);
    }
    const { projects } = JSON.parse(textOf(await mcp.callTool({ name: 'projects', arguments: {} })));
    expect(projects.map((p: any) => p.id)).toEqual([projectId]);
    const denied = await mcp.callTool({ name: 'fetch', arguments: { id: readable.id } });
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toBe('Memory not found');
    await mcp.close();
  });

  it('requires memories:read for every MCP tool', async () => {
    const key = await accountKey('owner', ['memories:write']);
    for (const name of ['search', 'context', 'recent', 'projects', 'fetch']) {
      const res = await fetch(`http://127.0.0.1:${port}/v1/mcp`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { query: 'login bug', id: 'anything' } } }),
      });
      expect(res.status).toBe(403);
    }
  });

  it('writes audit_log rows for MCP reads, with the right mode per tool', async () => {
    const mcp = await connectMcp(apiKeyRaw);
    await mcp.callTool({ name: 'recent', arguments: { projectId, limit: 5 } });
    await mcp.callTool({ name: 'context', arguments: { projectId, query: 'login bug' } });
    await mcp.close();
    const audit = await pool.query(
      `SELECT details FROM audit_log WHERE team_id = $1 AND action = 'observation.read'`,
      [teamId],
    );
    const modes = audit.rows.map((r: { details: { via?: string; mode?: string } }) =>
      r.details?.via === 'mcp' ? r.details?.mode : null,
    ).filter(Boolean);
    expect(modes).toContain('recent');
    expect(modes).toContain('context');
  });

  it('rejects an unauthenticated connection (no key → 401)', async () => {
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/v1/mcp`));
    const mcp = new Client({ name: 'noauth', version: '0' }, { capabilities: {} });
    await expect(mcp.connect(transport)).rejects.toThrow();
  });
});
