import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import { Server } from '../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../src/storage/postgres/index.js';
import { DisabledServerQueueManager } from '../../src/server/runtime/types.js';
import { logger } from '../../src/utils/logger.js';
import { newApiKey, createIsolatedSchema, poolForSchema, dropSchema } from '../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('branch-aware memory over HTTP', () => {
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
  let apiKey: string;
  let teamId: string;
  let projectId: string;
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
      spyOn(logger, level).mockImplementation(() => {}),
    );
    schemaName = await createIsolatedSchema(testDatabaseUrl!, 'cm_branch_memory');
    pool = poolForSchema(testDatabaseUrl!, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'team' });
    teamId = team.id;
    const project = await storage.projects.create({ teamId, name: 'P' });
    projectId = project.id;

    const key = newApiKey();
    apiKey = key.raw;
    await storage.teams.ensureMember({ teamId: teamId, userId: 't', role: 'owner' });
    await storage.auth.createApiKey({
      keyHash: key.hash, teamId, projectId: null, actorId: 't', scopes: ['memories:read', 'memories:write'],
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
      queueManager: new DisabledServerQueueManager('disabled'),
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
      if ((error as NodeJS.ErrnoException)?.code !== 'ERR_SERVER_NOT_RUNNING') throw error;
    }
    client.release();
    await pool.end();
    await dropSchema(testDatabaseUrl!, schemaName);
    spies.forEach((spy) => spy.mockRestore());
    mock.restore();
  });

  async function note(input: { content: string; minutesAgo: number; branch?: string; kind?: string; project?: string }): Promise<string> {
    const created = await storage.observations.create({
      projectId: input.project ?? projectId,
      teamId,
      kind: input.kind ?? 'discovery',
      content: input.content,
      metadata: input.branch ? { branch: input.branch } : {},
    });
    await client.query(
      `UPDATE observations
       SET created_at = now() - ($2::int * interval '1 minute'), updated_at = now() - ($2::int * interval '1 minute')
       WHERE id = $1`,
      [created.id, input.minutesAgo],
    );
    return created.id;
  }

  async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  }

  const contents = (json: { observations: Array<{ content: string }> }) => json.observations.map(o => o.content);

  describe('writes', () => {
    it('stores a trimmed branch from an event and ignores values that are not usable', async () => {
      const base = { projectId, sourceType: 'api', eventType: 'tool_use', occurredAtEpoch: Date.now(), payload: { n: 1 } };
      const withBranch = await post('/v1/events?generate=false', { ...base, branch: '  feat/x  ' });
      expect(withBranch.status).toBe(201);
      expect(withBranch.json.event.metadata.branch).toBe('feat/x');

      for (const bad of [42, '   ', 'x'.repeat(256), { name: 'main' }, null]) {
        const response = await post('/v1/events?generate=false', { ...base, occurredAtEpoch: Date.now() + 1, payload: { bad: String(bad) }, branch: bad });
        expect(response.status).toBe(201);
        expect(response.json.event.metadata.branch).toBeUndefined();
      }

      const none = await post('/v1/events?generate=false', { ...base, occurredAtEpoch: Date.now() + 2, payload: { n: 3 } });
      expect(none.json.event.metadata.branch).toBeUndefined();
    });

    it('stores the branch of each event in a batch', async () => {
      const at = Date.now();
      const response = await post('/v1/events/batch?generate=false', [
        { projectId, sourceType: 'api', eventType: 'tool_use', occurredAtEpoch: at, payload: { n: 1 }, branch: 'feat/a' },
        { projectId, sourceType: 'api', eventType: 'tool_use', occurredAtEpoch: at + 1, payload: { n: 2 } },
      ]);
      expect(response.status).toBe(201);
      expect(response.json.events[0].event.metadata.branch).toBe('feat/a');
      expect(response.json.events[1].event.metadata.branch).toBeUndefined();
    });

    it('stores the branch of a manual note and returns it top-level', async () => {
      const response = await post('/v1/memories', { projectId, content: 'manual note', branch: 'feat/m' });
      expect(response.status).toBe(201);
      expect(response.json.memory.metadata.branch).toBe('feat/m');
      expect(response.json.memory.branch).toBe('feat/m');

      const plain = await post('/v1/memories', { projectId, content: 'plain note' });
      expect(plain.status).toBe(201);
      expect(plain.json.memory.branch).toBeNull();
    });
  });

  describe('POST /v1/search', () => {
    beforeEach(async () => {
      for (let index = 0; index < 10; index++) {
        const branch = index === 1 ? 'feat/x' : index === 2 ? 'main' : undefined;
        await note({ content: `deploy pipeline note ${index}`, minutesAgo: index + 1, branch });
      }
    });

    it('keeps the existing order when no branch is sent and exposes branch on each row', async () => {
      const { status, json } = await post('/v1/search', { projectId, query: 'deploy pipeline' });
      expect(status).toBe(200);
      expect(contents(json)).toEqual(Array.from({ length: 10 }, (_, index) => `deploy pipeline note ${index}`));
      expect(json.observations[1].branch).toBe('feat/x');
      expect(json.observations[0].branch).toBeNull();
    });

    it('puts a near-equal note from the current branch first and hides nothing', async () => {
      const { json } = await post('/v1/search', { projectId, query: 'deploy pipeline', branch: 'feat/x' });
      expect(json.observations).toHaveLength(10);
      expect(json.observations[0].content).toBe('deploy pipeline note 1');
      expect(contents(json).sort()).toEqual(Array.from({ length: 10 }, (_, index) => `deploy pipeline note ${index}`).sort());
    });

    it('treats an unusable branch as no branch', async () => {
      const { status, json } = await post('/v1/search', { projectId, query: 'deploy pipeline', branch: 42 });
      expect(status).toBe(200);
      expect(json.observations[0].content).toBe('deploy pipeline note 0');
    });
  });

  describe('POST /v1/context', () => {
    beforeEach(async () => {
      await note({ content: 'newest with no branch', minutesAgo: 1 });
      await note({ content: 'other branch newer', minutesAgo: 2, branch: 'main' });
      await note({ content: 'other branch older', minutesAgo: 3, branch: 'main' });
      await note({ content: 'current branch oldest', minutesAgo: 4, branch: 'feat/x' });
      await note({ content: 'a session summary', minutesAgo: 0, kind: 'summary', branch: 'feat/x' });
    });

    it('answers exactly as before when no branch is sent, with counts for the project', async () => {
      const { status, json } = await post('/v1/context', { projectId, limit: 4 });
      expect(status).toBe(200);
      expect(contents(json)).toEqual([
        'a session summary',
        'newest with no branch',
        'other branch newer',
        'other branch older',
      ]);
      expect(json.branchCounts).toEqual({ onBranch: 0, onProject: 4 });
    });

    it('ranks the current branch first, then other branches, then no branch, from a wider pool', async () => {
      const { json } = await post('/v1/context', { projectId, limit: 3, branch: 'feat/x' });
      const rows = json.observations.filter((row: { kind: string }) => row.kind !== 'summary');
      expect(rows.map((row: { content: string }) => row.content)).toEqual([
        'current branch oldest',
        'other branch newer',
      ]);
      expect(json.observations.some((row: { kind: string }) => row.kind === 'summary')).toBe(true);
      expect(json.branchCounts).toEqual({ onBranch: 1, onProject: 4 });
    });

    it('keeps summary rows in their place when a summary allowance is set', async () => {
      const { json } = await post('/v1/context', { projectId, limit: 4, summaryLimit: 1, branch: 'feat/x' });
      expect(contents(json)).toEqual([
        'a session summary',
        'current branch oldest',
        'other branch newer',
        'other branch older',
      ]);
    });

    it('counts only the asked-for project', async () => {
      const other = await storage.projects.create({ teamId, name: 'Other' });
      await note({ content: 'elsewhere', minutesAgo: 1, branch: 'feat/x', project: other.id });
      const { json } = await post('/v1/context', { projectId, branch: 'feat/x' });
      expect(json.branchCounts).toEqual({ onBranch: 1, onProject: 4 });
      expect(contents(json)).not.toContain('elsewhere');
    });
  });
});
