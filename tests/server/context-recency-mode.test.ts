import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import { Server } from '../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import { ServerClient } from '../../src/services/hooks/server-client.js';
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

describe('POST /v1/context recency mode (no query)', () => {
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
  let claudeSessionId: string;
  let spies: ReturnType<typeof spyOn>[] = [];

  async function observation(input: {
    content: string;
    minutesAgo: number;
    serverSessionId?: string;
    folderProject?: string;
  }): Promise<string> {
    const created = await storage.observations.create({
      projectId,
      teamId,
      kind: 'discovery',
      content: input.content,
      serverSessionId: input.serverSessionId ?? null,
      metadata: input.folderProject ? { project: input.folderProject } : {},
    });
    await client.query(
      `UPDATE observations SET created_at = now() - ($2::int * interval '1 minute') WHERE id = $1`,
      [created.id, input.minutesAgo],
    );
    return created.id;
  }

  async function observationFromEvent(input: {
    content: string;
    minutesAgo: number;
    folderProject: string;
    payload: Record<string, unknown>;
  }): Promise<string> {
    const event = await storage.agentEvents.create({
      projectId,
      teamId,
      serverSessionId: claudeSessionId,
      sourceAdapter: 'hook',
      sourceEventId: `event-for-${input.content}`,
      eventType: 'tool_use',
      platformSource: 'claude',
      payload: input.payload as never,
      occurredAt: Date.now(),
    });
    const id = await observation({
      content: input.content,
      minutesAgo: input.minutesAgo,
      serverSessionId: claudeSessionId,
      folderProject: input.folderProject,
    });
    await storage.observationSources.addSource({
      observationId: id,
      projectId,
      teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: event.id,
    });
    return id;
  }

  beforeEach(async () => {
    spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
      spyOn(logger, level).mockImplementation(() => {}),
    );
    schemaName = await createIsolatedSchema(testDatabaseUrl!, 'cm_ctx_recency');
    pool = poolForSchema(testDatabaseUrl!, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'team' });
    teamId = team.id;
    const project = await storage.projects.create({ teamId, name: 'P' });
    projectId = project.id;

    const claudeSession = await storage.sessions.create({
      projectId, teamId, contentSessionId: 'claude-session', platformSource: 'claude',
    });
    claudeSessionId = claudeSession.id;
    const cursorSession = await storage.sessions.create({
      projectId, teamId, contentSessionId: 'cursor-session', platformSource: 'cursor',
    });

    await observation({ content: 'first observation about setup', minutesAgo: 30, serverSessionId: claudeSession.id, folderProject: 'alpha' });
    await observation({ content: 'second observation about routing', minutesAgo: 20, serverSessionId: claudeSession.id, folderProject: 'beta' });
    await observation({ content: 'third observation about deployment', minutesAgo: 10, serverSessionId: claudeSession.id, folderProject: 'alpha' });
    await observation({ content: 'cursor observation about deployment', minutesAgo: 5, serverSessionId: cursorSession.id, folderProject: 'alpha' });
    await observation({ content: 'unlabelled observation without a session', minutesAgo: 1 });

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

  async function context(body: Record<string, unknown>): Promise<{ status: number; contents: string[]; context: string }> {
    const response = await fetch(`http://127.0.0.1:${port}/v1/context`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, ...body }),
    });
    if (response.status !== 200) return { status: response.status, contents: [], context: '' };
    const json = await response.json() as { observations: Array<{ content: string }>; context: string };
    return { status: 200, contents: json.observations.map((o) => o.content), context: json.context };
  }

  it('applies the concept filter sent by the real hook client before limiting', async () => {
    const allowed = await storage.observations.create({ projectId, teamId, kind: 'bugfix',
      content: 'Hook context allowed evidence', metadata: { concepts: ['security'] } });
    await client.query("UPDATE observations SET created_at = now() - interval '1 day' WHERE id = $1", [allowed.id]);
    await storage.observations.create({ projectId, teamId, kind: 'bugfix',
      content: 'Hook context wrong concept', metadata: { concepts: ['performance'] } });
    const hookClient = new ServerClient({ serverBaseUrl: `http://127.0.0.1:${port}`, apiKey });
    const result = await hookClient.contextObservations({ projectId, limit: 1,
      observationTypes: ['bugfix'], observationConcepts: ['security'] });
    expect(result.observations.map(row => row.id)).toEqual([allowed.id]);
    expect(result.branchCounts?.onProject).toBe(1);
  });

  it('does not let malformed concept metadata consume a matching observation slot', async () => {
    const allowed = await storage.observations.create({ projectId, teamId, kind: 'bugfix',
      content: 'conceptshapefixture allowed evidence', metadata: { concepts: ['security'] } });
    await client.query("UPDATE observations SET created_at = now() - interval '1 day' WHERE id = $1", [allowed.id]);
    for (const concepts of [{ security: false }, 'security', null, 42]) {
      await storage.observations.create({ projectId, teamId, kind: 'bugfix',
        content: 'conceptshapefixture malformed evidence', metadata: { concepts } });
    }
    for (const query of [null, 'conceptshapefixture']) {
      const rows = await storage.observations.search({ projectId, teamId, query, limit: 1,
        observationTypes: ['bugfix'], concepts: ['security'], queryEmbedding: null });
      expect(rows.map(row => row.id)).toEqual([allowed.id]);
    }
    expect((await storage.observations.countBranches({ projectId, teamId,
      observationTypes: ['bugfix'], concepts: ['security'] })).onProject).toBe(1);
  });

  it('applies type and concept filters before recency and keyword limits', async () => {
    const allowed = await storage.observations.create({ projectId, teamId, kind: 'bugfix',
      content: 'modefilterfixture allowed evidence', metadata: { concepts: ['security'] } });
    await client.query("UPDATE observations SET created_at = now() - interval '1 day' WHERE id = $1", [allowed.id]);
    await storage.observations.create({ projectId, teamId, kind: 'discovery',
      content: 'modefilterfixture wrong type', metadata: { concepts: ['security'] } });
    await storage.observations.create({ projectId, teamId, kind: 'bugfix',
      content: 'modefilterfixture wrong concept', metadata: { concepts: ['performance'] } });
    for (const query of [undefined, 'modefilterfixture']) {
      const result = await context({ ...(query ? { query } : {}), limit: 1,
        observationTypes: ['bugfix'], observationConcepts: ['security'] });
      expect(result.status).toBe(200);
      expect(result.contents).toEqual(['modefilterfixture allowed evidence']);
    }
  });

  it('keeps summary allowance when an empty mode axis excludes observations', async () => {
    await storage.observations.create({ projectId, teamId, kind: 'summary', content: 'modefilterfixture summary' });
    for (const filters of [{ observationTypes: [] }, { observationConcepts: [] }]) {
      const result = await context({ limit: 2, summaryLimit: 1, ...filters });
      expect(result.status).toBe(200);
      expect(result.contents).toEqual(['modefilterfixture summary']);
    }
  });

  it('filters semantic candidates before the result limit', async () => {
    const allowed = await storage.observations.create({ projectId, teamId, kind: 'bugfix', content: 'semantic selected', metadata: { concepts: ['security'] } });
    const denied = await storage.observations.create({ projectId, teamId, kind: 'discovery', content: 'semantic excluded', metadata: { concepts: ['security'] } });
    const vector = Array.from({ length: 384 }, (_, i) => i === 0 ? 1 : 0);
    await pool.query(`INSERT INTO observation_embeddings (observation_id, model, content_hash, embedding)
      SELECT id, 'fixture', md5(content), $1::public.vector FROM observations WHERE id = ANY($2::text[])`, [JSON.stringify(vector), [allowed.id, denied.id]]);
    const rows = await storage.observations.search({ projectId, teamId, query: 'unknownword', queryEmbedding: vector,
      limit: 1, observationTypes: ['bugfix'], concepts: ['security'],
    } as Parameters<typeof storage.observations.search>[0]);
    expect(rows.map(row => row.id)).toEqual([allowed.id]);
  });

  it('returns observations newest first, with a joined context string, when query is omitted', async () => {
    const result = await context({});
    expect(result.status).toBe(200);
    expect(result.contents).toEqual([
      'unlabelled observation without a session',
      'cursor observation about deployment',
      'third observation about deployment',
      'second observation about routing',
      'first observation about setup',
    ]);
    expect(result.context).toContain('third observation');
  });

  it('respects `limit` in recency mode', async () => {
    const result = await context({ limit: 2 });
    expect(result.contents).toEqual([
      'unlabelled observation without a session',
      'cursor observation about deployment',
    ]);
  });

  it('selects summary and observation allowances within the same folder and platform scope', async () => {
    const summary = await storage.observations.create({
      projectId, teamId, serverSessionId: claudeSessionId, kind: 'summary',
      content: 'Older alpha session summary', metadata: { project: 'alpha' },
    });
    await client.query("UPDATE observations SET created_at = now() - interval '1 day' WHERE id = $1", [summary.id]);
    await storage.observations.create({
      projectId, teamId, serverSessionId: claudeSessionId, kind: 'summary',
      content: 'Newer beta session summary', metadata: { project: 'beta' },
    });
    const result = await context({ limit: 3, summaryLimit: 1, folderProjects: ['alpha'], platformSource: 'claude' });
    expect(result.status).toBe(200);
    expect(result.contents).toEqual([
      'third observation about deployment',
      'first observation about setup',
      'Older alpha session summary',
    ]);
    const noSummary = await context({ limit: 3, summaryLimit: 3, platformSource: 'cursor' });
    expect(noSummary.contents).toEqual([]);
    expect((await context({ limit: 2, summaryLimit: 0 })).contents).toHaveLength(2);
    expect((await context({ limit: 2, summaryLimit: 2 })).contents).toHaveLength(2);
  });

  it('rejects a summary allowance beyond the total limit or on a relevance request', async () => {
    for (const body of [
      { limit: 2, summaryLimit: 3 },
      { limit: 2, summaryLimit: -1 },
      { limit: 2, summaryLimit: 1, query: 'deployment' },
    ]) expect((await context(body)).status).toBe(400);
  });

  it('applies the platform filter in recency mode', async () => {
    const result = await context({ platformSource: 'claude' });
    expect(result.contents).toEqual([
      'third observation about deployment',
      'second observation about routing',
      'first observation about setup',
    ]);
  });

  it('applies the folder filter, excluding rows without a folder label', async () => {
    const result = await context({ folderProjects: ['alpha'] });
    expect(result.contents).toEqual([
      'cursor observation about deployment',
      'third observation about deployment',
      'first observation about setup',
    ]);
  });

  it('combines the platform and folder filters', async () => {
    const result = await context({ platformSource: 'claude', folderProjects: ['alpha', 'beta'] });
    expect(result.contents).toEqual([
      'third observation about deployment',
      'second observation about routing',
      'first observation about setup',
    ]);
  });

  it('matches folder labels case-insensitively, as the SQLite read path does (#3536)', async () => {
    await observation({ content: 'written from the PasteyPal checkout', minutesAgo: 3, folderProject: 'PasteyPal' });
    await observation({ content: 'written from the pasteypal checkout', minutesAgo: 2, folderProject: 'pasteypal' });

    expect((await context({ folderProjects: ['pasteypal'] })).contents).toEqual([
      'written from the pasteypal checkout',
      'written from the PasteyPal checkout',
    ]);
    expect((await context({ folderProjects: ['PASTEYPAL'] })).contents).toHaveLength(2);
    expect((await context({ folderProjects: ['ALPHA'], platformSource: 'claude' })).contents).toEqual([
      'third observation about deployment',
      'first observation about setup',
    ]);
  });

  it('folds only ASCII case in folder labels, exactly like SQLite NOCASE', async () => {
    await observation({ content: 'written from the École checkout', minutesAgo: 3, folderProject: 'École' });
    expect((await context({ folderProjects: ['école'] })).contents).toEqual([]);
    expect((await context({ folderProjects: ['ÉCOLE'] })).contents).toEqual(['written from the École checkout']);
  });

  it('leaves subagent rows out when excludeSubagents is set, keeping main-agent, agent-id-only and summary rows', async () => {
    await observationFromEvent({
      content: 'subagent step-log',
      minutesAgo: 4,
      folderProject: 'delta',
      payload: { tool_name: 'Bash', agentId: 'agent-1', agentType: 'Explore' },
    });
    await observationFromEvent({
      content: 'main agent decision',
      minutesAgo: 3,
      folderProject: 'delta',
      payload: { tool_name: 'Edit' },
    });
    await observationFromEvent({
      content: 'seat diary note',
      minutesAgo: 2,
      folderProject: 'delta',
      payload: { tool_name: 'Write', agentId: 'seat-7', agentType: '' },
    });
    const summaryId = await observation({ content: 'session summary', minutesAgo: 1, folderProject: 'delta' });
    await client.query(`UPDATE observations SET kind = 'summary' WHERE id = $1`, [summaryId]);

    expect((await context({ folderProjects: ['delta'], excludeSubagents: true })).contents).toEqual([
      'session summary',
      'seat diary note',
      'main agent decision',
    ]);
    expect((await context({ limit: 3, summaryLimit: 1, folderProjects: ['delta'], excludeSubagents: true })).contents).toEqual([
      'session summary',
      'seat diary note',
      'main agent decision',
    ]);
    expect((await context({ folderProjects: ['delta'], excludeSubagents: false })).contents).toHaveLength(4);
    expect((await context({ folderProjects: ['delta'] })).contents).toHaveLength(4);
  });

  it('still runs a relevance-ranked full-text search when a query is given', async () => {
    expect((await context({ query: 'routing' })).contents).toEqual(['second observation about routing']);
    expect((await context({ query: 'deployment', platformSource: 'cursor' })).contents)
      .toEqual(['cursor observation about deployment']);
  });

  it('orders by creation time, so updating an old observation does not move it to the top', async () => {
    await client.query(
      `UPDATE observations SET updated_at = now() + interval '1 day' WHERE content = 'first observation about setup'`,
    );
    const result = await context({});
    expect(result.contents[0]).toBe('unlabelled observation without a session');
    expect(result.contents.at(-1)).toBe('first observation about setup');
  });

  it('defaults to 50 rows without a query and 10 with one', async () => {
    for (let index = 0; index < 12; index++) {
      await observation({ content: `bulk note number ${index}`, minutesAgo: 60 + index });
    }
    expect((await context({})).contents).toHaveLength(17);
    expect((await context({ query: 'bulk note' })).contents).toHaveLength(10);
  });

  it('caps limit at 200 and rejects an empty query string', async () => {
    expect((await context({ limit: 200 })).status).toBe(200);
    expect((await context({ limit: 201 })).status).toBe(400);
    expect((await context({ query: '' })).status).toBe(400);
  });

  it('leaves /v1/search requiring a query', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId }),
    });
    expect(response.status).toBe(400);
  });
});
