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
import { logger } from '../../../src/utils/logger.js';
import { createIsolatedSchema, newApiKey, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('Phase 12 — GET /v1/jobs + retry/cancel routes', () => {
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
  let writeKey: string;
  let adminKey: string;
  let jobId: string;
  let retryQueue: { add: ReturnType<typeof mock>; remove: ReturnType<typeof mock>; getJob?: ReturnType<typeof mock> } | null;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
    ];
    const messages = new Map<string, unknown>();
    retryQueue = {
      add: mock(async (id: string, payload: unknown) => { messages.set(id, payload); }),
      remove: mock(async (id: string) => { messages.delete(id); }),
      getJob: mock(async (id: string) => messages.get(id)),
    };
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_phase12_jobs');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'team-a' });
    const project = await storage.projects.create({ teamId: team.id, name: 'p1' });
    teamId = team.id;
    projectId = project.id;

    const writeMaterial = newApiKey();
    writeKey = writeMaterial.raw;
    await storage.teams.ensureMember({ teamId: teamId, userId: 'system:phase12-write', role: 'owner' });
    await storage.auth.createApiKey({
      keyHash: writeMaterial.hash,
      teamId,
      projectId: null,
      actorId: 'system:phase12-write',
      scopes: ['memories:read', 'memories:write'],
    });

    const adminMaterial = newApiKey();
    adminKey = adminMaterial.raw;
    await storage.teams.ensureMember({ teamId: teamId, userId: 'system:phase12-admin', role: 'owner' });
    await storage.auth.createApiKey({
      keyHash: adminMaterial.hash,
      teamId,
      projectId: null,
      actorId: 'system:phase12-admin',
      scopes: ['memories:read', 'memories:write', 'memories:admin'],
    });

    const event = await storage.agentEvents.create({
      projectId,
      teamId,
      sourceAdapter: 'api',
      eventType: 'tool_use',
      payload: { sensitive: 'should_not_leak' },
      occurredAt: new Date(),
    });
    const job = await storage.observationGenerationJobs.create({
      projectId,
      teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: event.id,
      jobType: 'observation_generate_for_event',
      bullmqJobId: 'bull-phase12',
      payload: { sensitive: 'should_not_leak', request_id: 'req-12345' },
    });
    jobId = job.id;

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
      getEventQueue: () => retryQueue as never,
      getSummaryQueue: () => null,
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

  function authedFetch(rawKey: string, path: string, init?: RequestInit): Promise<Response> {
    return fetch(`http://127.0.0.1:${port}${path}`, {
      ...(init ?? {}),
      headers: {
        Authorization: `Bearer ${rawKey}`,
        'Content-Type': 'application/json',
        ...((init?.headers as Record<string, string>) ?? {}),
      },
    });
  }

  it('GET /v1/jobs lists jobs without payload by default', async () => {
    const resp = await authedFetch(writeKey, '/v1/jobs');
    expect(resp.status).toBe(200);
    const body = await resp.json() as { jobs: Array<Record<string, unknown>>; total: number };
    expect(body.total).toBe(1);
    expect(body.jobs[0]!.payload).toBeUndefined();
  });

  it('GET /v1/jobs?include=payload rejects without admin scope', async () => {
    const resp = await authedFetch(writeKey, '/v1/jobs?include=payload');
    expect(resp.status).toBe(403);
  });

  it('GET /v1/jobs?include=payload succeeds with admin scope and returns payload', async () => {
    const resp = await authedFetch(adminKey, '/v1/jobs?include=payload');
    expect(resp.status).toBe(200);
    const body = await resp.json() as { jobs: Array<Record<string, unknown>> };
    const payload = body.jobs[0]!.payload as { sensitive: string; request_id?: string };
    expect(payload.sensitive).toBe('should_not_leak');
    expect(payload.request_id).toBe('req-12345');
  });

  it('GET /v1/jobs supports source_type and since filters', async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const resp = await authedFetch(writeKey, `/v1/jobs?source_type=agent_event&since=${future}`);
    expect(resp.status).toBe(200);
    const body = await resp.json() as { total: number };
    expect(body.total).toBe(0);
  });

  it('repairs a queued job missing from the queue and then leaves the existing message alone', async () => {
    const messages = new Map<string, unknown>();
    retryQueue = {
      add: mock(async (id: string, payload: unknown) => { messages.set(id, payload); }),
      remove: mock(async () => {}),
      getJob: mock(async (id: string) => messages.get(id)),
    };
    const resp = await authedFetch(writeKey, `/v1/jobs/${jobId}/retry`, { method: 'POST' });
    expect(resp.status).toBe(200);
    expect(await resp.json()).toMatchObject({ alreadyQueued: false, retriedCount: 0 });
    expect(messages.get('bull-phase12')).toMatchObject({ request_id: 'req-12345' });
    const resp2 = await authedFetch(writeKey, `/v1/jobs/${jobId}/retry`, { method: 'POST' });
    expect(resp2.status).toBe(200);
    expect(await resp2.json()).toMatchObject({ alreadyQueued: true, retriedCount: 0 });
    expect(retryQueue.add).toHaveBeenCalledTimes(1);
    expect(retryQueue.remove).not.toHaveBeenCalled();
    const row = (await client.query('SELECT status, attempts FROM observation_generation_jobs WHERE id = $1', [jobId])).rows[0];
    expect(row).toEqual({ status: 'queued', attempts: 0 });
  });

  for (const failure of ['disabled', 'lookup', 'publish', 'blocked_lookup', 'blocked_publish']) {
    it(`reports an unavailable queue instead of a successful queued retry when ${failure} fails`, async () => {
      if (failure === 'disabled') retryQueue = null;
      else if (failure === 'lookup') retryQueue!.getJob = mock(async () => { throw new Error('redis unavailable'); });
      else if (failure === 'blocked_lookup') retryQueue!.getJob = mock(() => new Promise(() => {}));
      else if (failure === 'blocked_publish') retryQueue!.add = mock(() => new Promise(() => {}));
      else retryQueue!.add = mock(async () => { throw new Error('redis unavailable'); });
      const response = await authedFetch(writeKey, `/v1/jobs/${jobId}/retry`, { method: 'POST' });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: 'ServiceUnavailable' });
      expect((await client.query('SELECT status, attempts FROM observation_generation_jobs WHERE id = $1', [jobId])).rows)
        .toEqual([{ status: 'queued', attempts: 0 }]);
    });
  }

  it('POST /v1/jobs/:id/retry on a failed job re-queues idempotently', async () => {
    await client.query(
      `UPDATE observation_generation_jobs SET status = 'failed', failed_at = now() WHERE id = $1`,
      [jobId],
    );
    const resp = await authedFetch(writeKey, `/v1/jobs/${jobId}/retry`, { method: 'POST' });
    expect(resp.status).toBe(200);
    const body = await resp.json() as {
      alreadyQueued: boolean;
      retriedCount: number;
      generationJob: { status: string };
    };
    expect(body.alreadyQueued).toBe(false);
    expect(body.retriedCount).toBe(1);
    expect(body.generationJob.status).toBe('queued');

    const resp2 = await authedFetch(writeKey, `/v1/jobs/${jobId}/retry`, { method: 'POST' });
    const body2 = await resp2.json() as { alreadyQueued: boolean };
    expect(body2.alreadyQueued).toBe(true);

    const audit = await client.query(
      `SELECT * FROM audit_log WHERE action = 'generation_job.retried_by_operator' AND resource_id = $1`,
      [jobId],
    );
    expect(audit.rows.length).toBeGreaterThanOrEqual(1);
  });

  for (const eligibleStatus of ['failed', 'cancelled']) {
    for (const changedStatus of ['queued', 'processing', 'completed']) {
      it(`preserves a concurrent ${changedStatus} state after retry first reads ${eligibleStatus}`, async () => {
        await client.query('UPDATE observation_generation_jobs SET status = $2 WHERE id = $1', [jobId, eligibleStatus]);
        const originalPayload = (await client.query('SELECT payload FROM observation_generation_jobs WHERE id = $1', [jobId])).rows[0].payload;
        retryQueue = {
          add: mock(async () => {}), remove: mock(async () => {}),
          getJob: mock(async (id: string) => changedStatus === 'queued' ? { id } : null),
        };
        const query = pool.query.bind(pool);
        let raced = false;
        const querySpy = spyOn(pool, 'query').mockImplementation((async (sql: string, params?: unknown[]) => {
          const result = await query(sql, params);
          if (!raced && /SELECT \*, extract\(epoch from locked_at\)/.test(sql)
            && sql.includes('FROM observation_generation_jobs WHERE id = $1') && !sql.includes('FOR UPDATE')) {
            raced = true;
            await client.query(
              'UPDATE observation_generation_jobs SET status = $2, locked_by = $3 WHERE id = $1',
              [jobId, changedStatus, 'new-worker'],
            );
          }
          return result;
        }) as typeof pool.query);
        try {
          const response = await authedFetch(writeKey, `/v1/jobs/${jobId}/retry`, { method: 'POST' });
          expect(raced).toBe(true);
          if (changedStatus === 'queued') {
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({
              alreadyQueued: true, retriedCount: 0, generationJob: { status: 'queued' },
            });
          } else {
            expect(response.status).toBe(409);
            expect(await response.json()).toMatchObject({
              error: 'Conflict',
              message: changedStatus === 'processing'
                ? 'Generation job is currently processing; cancel or wait for completion before retrying'
                : 'Generation job already completed; retrying would duplicate observations',
            });
          }
          const row = (await client.query('SELECT status, locked_by, payload FROM observation_generation_jobs WHERE id = $1', [jobId])).rows[0];
          expect(row.status).toBe(changedStatus);
          expect(row.locked_by).toBe('new-worker');
          expect(row.payload).toEqual(originalPayload);
          expect(row.payload.retried_count).toBeUndefined();
          expect(retryQueue.add).not.toHaveBeenCalled();
          expect(retryQueue.remove).not.toHaveBeenCalled();
          expect((await client.query('SELECT * FROM observation_generation_job_events WHERE generation_job_id = $1', [jobId])).rows).toHaveLength(0);
        } finally {
          querySpy.mockRestore();
        }
      });
    }
  }

  it('retries a cancelled job', async () => {
    await client.query("UPDATE observation_generation_jobs SET status = 'cancelled' WHERE id = $1", [jobId]);
    const response = await authedFetch(writeKey, `/v1/jobs/${jobId}/retry`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ generationJob: { status: 'queued' }, retriedCount: 1 });
  });

  it('POST /v1/jobs/:id/cancel cancels a queued job and emits audit', async () => {
    const resp = await authedFetch(writeKey, `/v1/jobs/${jobId}/cancel`, { method: 'POST' });
    expect(resp.status).toBe(200);
    const body = await resp.json() as { generationJob: { status: string }; alreadyCancelled: boolean };
    expect(body.alreadyCancelled).toBe(false);
    expect(body.generationJob.status).toBe('cancelled');

    const resp2 = await authedFetch(writeKey, `/v1/jobs/${jobId}/cancel`, { method: 'POST' });
    const body2 = await resp2.json() as { alreadyCancelled: boolean };
    expect(body2.alreadyCancelled).toBe(true);

    const audit = await client.query(
      `SELECT * FROM audit_log WHERE action = 'generation_job.cancelled_by_operator' AND resource_id = $1`,
      [jobId],
    );
    expect(audit.rows.length).toBeGreaterThanOrEqual(1);
  });

  it('request_id flows from header into audit details', async () => {
    const resp = await authedFetch(writeKey, '/v1/jobs', {
      headers: { 'X-Request-Id': 'op-correlation-007' },
    });
    expect(resp.status).toBe(200);
    expect(resp.headers.get('x-request-id')).toBe('op-correlation-007');
    const body = await resp.json() as { requestId: string };
    expect(body.requestId).toBe('op-correlation-007');

    const audit = await client.query(
      `SELECT details FROM audit_log WHERE action = 'observation.read' ORDER BY created_at DESC LIMIT 1`,
    );
    const details = audit.rows[0]?.details as { requestId?: string };
    expect(details?.requestId).toBe('op-correlation-007');
  });
});
