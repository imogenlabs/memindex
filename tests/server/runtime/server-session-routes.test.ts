import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import { Server } from '../../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
import { PostgresAgentEventsRepository } from '../../../src/storage/postgres/agent-events.js';
import { logger } from '../../../src/utils/logger.js';
import { createIsolatedSchema, newApiKey, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';
import { toLocalObservationShape, toLocalSummaryShape } from '../../../src/services/context/ServerContextRows.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('ServerV1PostgresRoutes Phase 6 session endpoints', () => {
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
  let enqueuedEventJobs: { id: string; payload: unknown }[] = [];
  let enqueuedSummaryJobs: { id: string; payload: unknown }[] = [];
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
    ];
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_phase6_routes');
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
      scopes: ['memories:read', 'memories:write'],
    });

    enqueuedEventJobs = [];
    enqueuedSummaryJobs = [];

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
      getEventQueue: () => ({
        async add(jobId: string, payload: unknown) {
          enqueuedEventJobs.push({ id: jobId, payload });
        },
        async getJob() { return null; },
        async remove() {},
      }) as never,
      getSummaryQueue: () => ({
        async add(jobId: string, payload: unknown) {
          enqueuedSummaryJobs.push({ id: jobId, payload });
        },
        async getJob() { return null; },
        async remove() {},
      }) as never,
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

  function authedFetch(path: string, init: RequestInit = {}, key = apiKeyRaw): Promise<Response> {
    return fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
    });
  }

  async function captureKey(scopes: string[]): Promise<string> {
    const key = newApiKey();
    await storage.auth.createApiKey({ keyHash: key.hash, teamId, projectId, actorId: 'test', scopes });
    return key.raw;
  }

  it('returns stored platforms through HTTP context and prior-reply mappings', async () => {
    const session = await storage.sessions.create({ projectId, teamId,
      contentSessionId: 'shared-prior-reply', platformSource: 'codex' });
    for (const kind of ['discovery', 'summary']) {
      await storage.observations.create({ projectId, teamId, serverSessionId: session.id,
        kind, content: `platformreplyfixture ${kind}`, metadata: { platformSource: 'claude' } });
    }
    for (const path of ['/v1/search', '/v1/context']) {
      const response = await authedFetch(path, { method: 'POST', body: JSON.stringify({ projectId, query: 'platformreplyfixture' }) });
      expect(response.status).toBe(200);
      const rows = (await response.json()).observations;
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.platformSource).toBe('codex');
        expect(row.contentSessionId).toBe('shared-prior-reply');
        const local = row.kind === 'summary' ? toLocalSummaryShape(row, 'fixture', 'claude') : toLocalObservationShape(row, 'fixture', 'claude');
        expect(local.platform_source).toBe('codex');
      }
    }
    const vector = Array.from({ length: 384 }, (_, i) => i === 0 ? 1 : 0);
    await pool.query(`INSERT INTO observation_embeddings (observation_id, model, content_hash, embedding)
      SELECT id, 'fixture', md5(content), $1::public.vector FROM observations WHERE server_session_id = $2`, [JSON.stringify(vector), session.id]);
    const rows = await storage.observations.search({ projectId, teamId, query: 'unknownword', queryEmbedding: vector });
    expect(rows).toHaveLength(2);
    expect(rows.every(row => (row as unknown as { platformSource: string }).platformSource === 'codex')).toBe(true);
  });

  it('retains normalized platform scope on unlinked manual memories in every search path', async () => {
    const response = await authedFetch('/v1/memories', { method: 'POST', body: JSON.stringify({
      projectId, content: 'manualplatformfixture credential repair', platformSource: 'Cursor CLI',
      metadata: { branch: 'main' },
    }) });
    expect(response.status).toBe(201);
    const memory = (await response.json()).memory;
    expect(memory.metadata.platformSource).toBe('cursor');
    const session = await storage.sessions.create({ projectId, teamId, platformSource: 'codex' });
    const linked = await storage.observations.create({ projectId, teamId, serverSessionId: session.id,
      content: 'manualplatformfixture linked credential repair', metadata: { platformSource: 'cursor' } });
    const scope = { projectId, teamId, platformSource: 'cursor' };
    expect((await storage.observations.search({ ...scope, query: 'manualplatformfixture', queryEmbedding: null })).map(row => row.id)).toEqual([memory.id]);
    expect(await storage.observations.countBranches({ ...scope, branch: 'main' })).toEqual({ onProject: 1, onBranch: 1 });
    const vector = Array.from({ length: 384 }, (_, i) => i === 0 ? 1 : 0);
    await pool.query(`INSERT INTO observation_embeddings (observation_id, model, content_hash, embedding)
      SELECT id, 'fixture', md5(content), $1::public.vector FROM observations WHERE id = ANY($2::text[])`,
      [JSON.stringify(vector), [memory.id, linked.id]]);
    expect((await storage.observations.search({ ...scope, query: 'unknownword', queryEmbedding: vector })).map(row => row.id)).toEqual([memory.id]);
  });

  for (const batch of [false, true]) {
    it(`preserves native receipt identity and metadata for ${batch ? 'batch' : 'single'} events`, async () => {
      const body = { projectId, sourceType: 'api', sourceEventId: 'native-receipt', eventType: 'tool_use',
        payload: { version: 1 }, metadata: { nested: { native: true } }, occurredAtEpoch: Date.now() };
      const path = `/v1/events${batch ? '/batch' : ''}?generate=false`;
      const post = (event: Record<string, unknown>) => authedFetch(path, { method: 'POST', body: JSON.stringify(batch ? [event] : event) });
      const first = await post(body);
      expect(first.status).toBe(201);
      const firstJson = await first.json();
      const original = batch ? firstJson.events[0].event : firstJson.event;
      expect(original.sourceEventId).toBe('native-receipt');
      expect(original.metadata).toEqual(body.metadata);
      const replay = await post({ ...body, payload: { version: 2 }, occurredAtEpoch: body.occurredAtEpoch + 1 });
      const replayJson = await replay.json();
      const receipt = batch ? replayJson.events[0].event : replayJson.event;
      expect(receipt.id).toBe(original.id);
      expect(receipt.payload).toEqual(body.payload);
      for (const invalid of [{ sourceEventId: 42 }, { sourceEventId: '' }, { metadata: [] }]) {
        expect((await post({ ...body, ...invalid })).status).toBe(400);
      }
    });
  }

  it('returns identifiers without stored session metadata to a write-only caller', async () => {
    const session = await storage.sessions.create({ projectId, teamId, externalSessionId: 'private-session',
      platformSource: 'cursor', metadata: { prompt: 'Saved private planning details' } });
    const key = await captureKey(['memories:write']);
    expect((await authedFetch(`/v1/sessions/${session.id}`, {}, key)).status).toBe(403);
    const replay = await authedFetch('/v1/sessions/start', { method: 'POST', body: JSON.stringify({
      projectId, externalSessionId: 'private-session', platformSource: 'cursor',
    }) }, key);
    expect(replay.status).toBe(200);
    expect((await replay.json()).session).toMatchObject({ id: session.id, projectId, teamId, platformSource: 'cursor' });
    // A replay and both initial/repeated end calls must not grant recall permission.
    const replayAgain = await authedFetch('/v1/sessions/start', { method: 'POST', body: JSON.stringify({
      projectId, externalSessionId: 'private-session', platformSource: 'cursor',
    }) }, key);
    expect((await replayAgain.json()).session.metadata).toBeUndefined();
    for (let n = 0; n < 2; n++) {
      const ended = await authedFetch(`/v1/sessions/${session.id}/end`, { method: 'POST' }, key);
      expect(ended.status).toBe(200);
      const receipt = (await ended.json()).session;
      expect(receipt.id).toBe(session.id);
      expect(receipt.endedAtEpoch).not.toBeNull();
      expect(receipt.metadata).toBeUndefined();
    }
    const owner = await authedFetch(`/v1/sessions/${session.id}`);
    expect((await owner.json()).session.metadata).toEqual(session.metadata);
  });

  for (const batch of [false, true]) for (const wait of [false, true]) {
    it(`keeps stored content out of write-only ${batch ? 'batch' : 'single'} event receipts with wait=${wait}`, async () => {
      const body = { projectId, sourceType: 'api', eventType: 'tool_use', platformSource: 'cursor',
        payload: { result: 'saved event content' }, occurredAtEpoch: 1700000000000 };
      const original = await storage.agentEvents.create({ projectId, teamId, sourceAdapter: 'api', eventType: 'tool_use',
        platformSource: 'cursor', payload: body.payload, occurredAt: new Date(body.occurredAtEpoch),
        metadata: { note: 'Saved metadata from another writer' } });
      const key = await captureKey(['memories:write']);
      const response = await authedFetch(`/v1/events${batch ? '/batch' : ''}${wait ? '?generate=false&wait=true' : ''}`, {
        method: 'POST', body: JSON.stringify(batch ? [body] : body),
      }, key);
      expect(response.status).toBe(201);
      const result = await response.json();
      const receipt = batch ? result.events[0] : result;
      expect(receipt.event.id).toBe(original.id);
      expect(receipt.event.payload).toBeUndefined();
      expect(receipt.event.metadata).toBeUndefined();
      expect(receipt.event).toMatchObject({ projectId, teamId, platformSource: 'cursor' });
      const owner = await authedFetch(`/v1/events/${original.id}`);
      expect((await owner.json()).event.metadata).toEqual(original.metadata);
    });
  }

  for (const scopes of [['memories:read', 'memories:write'], ['*']]) {
    it(`keeps full capture receipts for ${scopes.join(',')}`, async () => {
      const key = await captureKey(scopes);
      const started = await authedFetch('/v1/sessions/start', { method: 'POST', body: JSON.stringify({
        projectId, externalSessionId: 'full-receipt', metadata: { prompt: 'Readable planning' },
      }) }, key);
      const session = (await started.json()).session;
      expect(session.metadata).toEqual({ prompt: 'Readable planning' });
      const event = await authedFetch('/v1/events?generate=false', { method: 'POST', body: JSON.stringify({
        projectId, serverSessionId: session.id, sourceType: 'api', eventType: 'tool_use',
        occurredAtEpoch: Date.now(), payload: { output: 'Readable event' },
      }) }, key);
      expect((await event.json()).event.payload).toEqual({ output: 'Readable event' });
    });
  }

  it('POST /v1/sessions/start is idempotent on legacy no-platform external_session_id', async () => {
    const a = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'ext-1' }),
    });
    expect(a.status).toBe(201);
    const aJson = await a.json();
    const b = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'ext-1' }),
    });
    expect(b.status).toBe(200);
    const bJson = await b.json();
    expect(bJson.session.id).toBe(aJson.session.id);
  });

  it('POST /v1/sessions/start scopes external_session_id by normalized platformSource', async () => {
    const cursor = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'shared-ext', platformSource: 'Cursor' }),
    });
    expect(cursor.status).toBe(201);
    const cursorJson = await cursor.json();
    expect(cursorJson.session.platformSource).toBe('cursor');

    const cursorAgain = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'shared-ext', platformSource: 'cursor-cli' }),
    });
    expect(cursorAgain.status).toBe(200);
    const cursorAgainJson = await cursorAgain.json();
    expect(cursorAgainJson.session.id).toBe(cursorJson.session.id);

    const codex = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'shared-ext', platformSource: 'Codex CLI' }),
    });
    expect(codex.status).toBe(201);
    const codexJson = await codex.json();
    expect(codexJson.session.platformSource).toBe('codex');
    expect(codexJson.session.id).not.toBe(cursorJson.session.id);

    const legacy = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'shared-ext' }),
    });
    expect(legacy.status).toBe(201);
    const legacyJson = await legacy.json();
    expect(legacyJson.session.platformSource).toBeNull();
    expect(legacyJson.session.id).not.toBe(cursorJson.session.id);
    expect(legacyJson.session.id).not.toBe(codexJson.session.id);
  });

  it('POST /v1/sessions/:id/end enqueues exactly one summary job, idempotent on re-end', async () => {
    const startResp = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'ext-end' }),
    });
    const { session } = await startResp.json();

    const end1 = await authedFetch(`/v1/sessions/${session.id}/end`, { method: 'POST' });
    expect(end1.status).toBe(200);
    const end1Json = await end1.json();
    expect(end1Json.generationJob.sourceType).toBe('session_summary');
    expect(end1Json.session.endedAtEpoch).not.toBeNull();
    expect(enqueuedSummaryJobs.length).toBe(1);

    const end2 = await authedFetch(`/v1/sessions/${session.id}/end`, { method: 'POST' });
    expect(end2.status).toBe(200);
    const end2Json = await end2.json();
    expect(end2Json.generationJob.id).toBe(end1Json.generationJob.id);
    const allJobs = await storage.observationGenerationJobs.listByStatusForScope({
      status: 'queued',
      projectId,
      teamId,
    });
    const summaryJobs = allJobs.filter(j => j.sourceType === 'session_summary');
    expect(summaryJobs.length).toBe(1);
  });

  it('GET /v1/sessions/:id returns 404 for cross-project requests', async () => {
    const otherTeam = await storage.teams.create({ name: 'other' });
    const otherProject = await storage.projects.create({ teamId: otherTeam.id, name: 'other-p' });
    const otherSession = await storage.sessions.create({
      teamId: otherTeam.id,
      projectId: otherProject.id,
      externalSessionId: 'foreign',
    });

    const resp = await authedFetch(`/v1/sessions/${otherSession.id}`);
    expect(resp.status).toBe(404);
  });

  it('POST /v1/events with per-event policy enqueues immediately', async () => {
    const startResp = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'ext-evt' }),
    });
    const { session } = await startResp.json();

    const eventResp = await authedFetch('/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        serverSessionId: session.id,
        sourceType: 'api',
        eventType: 'tool_use',
        payload: { tool: 'read' },
        occurredAtEpoch: Date.now(),
      }),
    });
    expect(eventResp.status).toBe(201);
    expect(enqueuedEventJobs.length).toBe(1);
  });

  it('POST /v1/events rejects an occurredAtEpoch past the JS Date range with 400', async () => {
    const eventResp = await authedFetch('/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        sourceType: 'api',
        eventType: 'tool_use',
        payload: { tool: 'read' },
        occurredAtEpoch: 9e15,
      }),
    });
    expect(eventResp.status).toBe(400);
    expect((await eventResp.json()).error).toBe('ValidationError');
  });

  it('POST /v1/events answers 400 InvalidData when Postgres rejects the data (SQLSTATE class 22)', async () => {
    // A real data exception from this Postgres (NUL in jsonb -> 22P05).
    const pgError = await client.query('SELECT $1::jsonb', ['{"a":"\\u0000"}']).then(() => null, (e: unknown) => e);
    expect((pgError as { code?: string }).code).toBe('22P05');
    const createSpy = spyOn(PostgresAgentEventsRepository.prototype, 'create').mockRejectedValueOnce(pgError);
    try {
      const eventResp = await authedFetch('/v1/events', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          sourceType: 'api',
          eventType: 'tool_use',
          payload: { tool: 'read' },
          occurredAtEpoch: Date.now(),
        }),
      });
      expect(eventResp.status).toBe(400);
      expect((await eventResp.json()).error).toBe('InvalidData');
    } finally {
      createSpy.mockRestore();
    }
  });

  it('POST /v1/events links by normalized platformSource when resolving contentSessionId', async () => {
    const cursorStart = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'shared-content-link',
        contentSessionId: 'shared-content-link',
        platformSource: 'Cursor',
      }),
    });
    const cursorSession = (await cursorStart.json()).session;
    await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'shared-content-link',
        contentSessionId: 'shared-content-link',
        platformSource: 'Codex CLI',
      }),
    });

    const eventResp = await authedFetch('/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        contentSessionId: 'shared-content-link',
        platformSource: 'cursor-cli',
        sourceType: 'api',
        eventType: 'tool_use',
        payload: { tool: 'Read' },
        occurredAtEpoch: Date.now(),
      }),
    });
    expect(eventResp.status).toBe(201);
    const eventJson = await eventResp.json();
    expect(eventJson.event.serverSessionId).toBe(cursorSession.id);
    expect(eventJson.event.platformSource).toBe('cursor');
  });

  it('POST /v1/events with explicit platformSource null links only the legacy contentSessionId session', async () => {
    const legacyStart = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'explicit-null-content-link',
        contentSessionId: 'explicit-null-content-link',
        platformSource: null,
      }),
    });
    const legacySession = (await legacyStart.json()).session;
    await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'explicit-null-content-link',
        contentSessionId: 'explicit-null-content-link',
        platformSource: 'Cursor',
      }),
    });

    const eventResp = await authedFetch('/v1/events?generate=false', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        contentSessionId: 'explicit-null-content-link',
        platformSource: null,
        sourceType: 'api',
        eventType: 'tool_use',
        payload: { tool: 'LegacyNull' },
        occurredAtEpoch: Date.now(),
      }),
    });
    expect(eventResp.status).toBe(201);
    const eventJson = await eventResp.json();
    expect(eventJson.event.serverSessionId).toBe(legacySession.id);
    expect(eventJson.event.platformSource).toBeNull();
  });

  it('POST /v1/events/batch links each event by normalized platformSource without requiring a session match', async () => {
    const cursorStart = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'batch-shared-content',
        contentSessionId: 'batch-shared-content',
        platformSource: 'Cursor',
      }),
    });
    const cursorSession = (await cursorStart.json()).session;
    const codexStart = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'batch-shared-content',
        contentSessionId: 'batch-shared-content',
        platformSource: 'Codex CLI',
      }),
    });
    const codexSession = (await codexStart.json()).session;

    const batchResp = await authedFetch('/v1/events/batch?generate=false', {
      method: 'POST',
      body: JSON.stringify([
        {
          projectId,
          contentSessionId: 'batch-shared-content',
          platformSource: 'cursor-cli',
          sourceType: 'api',
          eventType: 'tool_use',
          payload: { index: 1 },
          occurredAtEpoch: Date.now(),
        },
        {
          projectId,
          contentSessionId: 'batch-shared-content',
          platformSource: 'Codex',
          sourceType: 'api',
          eventType: 'tool_use',
          payload: { index: 2 },
          occurredAtEpoch: Date.now() + 1,
        },
        {
          projectId,
          contentSessionId: 'missing-batch-content-session',
          platformSource: 'cursor',
          sourceType: 'api',
          eventType: 'tool_use',
          payload: { index: 3 },
          occurredAtEpoch: Date.now() + 2,
        },
      ]),
    });
    expect(batchResp.status).toBe(201);
    const batchJson = await batchResp.json();
    expect(batchJson.events.map((item: { event: { serverSessionId: string | null } }) => item.event.serverSessionId)).toEqual([
      cursorSession.id,
      codexSession.id,
      null,
    ]);
    expect(batchJson.events.map((item: { event: { platformSource: string | null } }) => item.event.platformSource)).toEqual([
      'cursor',
      'codex',
      'cursor',
    ]);
  });

  it('POST /v1/search and /v1/context normalize platformSource filters', async () => {
    const cursorSession = await storage.sessions.create({
      projectId,
      teamId,
      externalSessionId: 'cursor-search-session',
      platformSource: 'cursor',
    });
    const codexSession = await storage.sessions.create({
      projectId,
      teamId,
      externalSessionId: 'codex-search-session',
      platformSource: 'codex',
    });
    await storage.observations.create({
      projectId,
      teamId,
      serverSessionId: cursorSession.id,
      content: 'platformscoped cursor observation',
    });
    await storage.observations.create({
      projectId,
      teamId,
      serverSessionId: codexSession.id,
      content: 'platformscoped codex observation',
    });

    const search = await authedFetch('/v1/search', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        query: 'platformscoped',
        platformSource: 'Cursor CLI',
      }),
    });
    expect(search.status).toBe(200);
    const searchJson = await search.json();
    expect(searchJson.observations.map((item: { content: string }) => item.content)).toEqual([
      'platformscoped cursor observation',
    ]);

    const context = await authedFetch('/v1/context', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        query: 'platformscoped',
        platformSource: 'Cursor',
      }),
    });
    expect(context.status).toBe(200);
    const contextJson = await context.json();
    expect(contextJson.context).toContain('platformscoped cursor observation');
    expect(contextJson.context).not.toContain('platformscoped codex observation');
  });
});
