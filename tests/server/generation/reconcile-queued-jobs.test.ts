import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import pg from 'pg';
import { PostgresServerSessionsRepository } from '../../../src/storage/postgres/server-sessions.js';
import { reconcileQueuedJobs } from '../../../src/server/generation/reconcileQueuedJobs.js';
import { IngestEventsService } from '../../../src/server/services/IngestEventsService.js';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories } from '../../../src/storage/postgres/index.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../../sdk/pg-isolation.js';

const databaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('queued generation reconciliation', () => {
  if (!databaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  let pool: pg.Pool;
  let schema: string;
  let teamId: string;
  let projectId: string;
  let storage: ReturnType<typeof createPostgresStorageRepositories>;
  let messages: Map<string, unknown>;
  let added: string[];
  const queue = {
    getJob: async (id: string) => messages.get(id),
    add: async (id: string, payload: unknown) => { added.push(id); messages.set(id, payload); },
  };
  const sweep = (batchSize = 50) => reconcileQueuedJobs({ pool, resolveQueue: () => queue, batchSize });

  beforeEach(async () => {
    schema = await createIsolatedSchema(databaseUrl, 'queued_reconcile');
    pool = poolForSchema(databaseUrl, schema);
    // Prove the reconciler can use a pool with only one connection.
    pool.options.max = 1;
    await bootstrapServerPostgresSchema(pool);
    storage = createPostgresStorageRepositories(pool);
    teamId = (await storage.teams.create({ name: 'team' })).id;
    projectId = (await storage.projects.create({ teamId, name: 'project' })).id;
    messages = new Map();
    added = [];
  });
  afterEach(async () => {
    await pool.end();
    await dropSchema(databaseUrl, schema);
  });
  async function accept() {
    const result = await new IngestEventsService({ pool, resolveEventQueue: () => null }).ingestOne({
      teamId, projectId, sourceAdapter: 'api', eventType: 'tool_use',
      payload: { tool: 'Read', result: 'saved' }, occurredAt: new Date(),
    });
    return result.outbox!;
  }

  it('reuses persisted ids and payloads, leaves existing messages alone, and reaches missing jobs beyond a full page', async () => {
    const jobs = [];
    for (let i = 0; i < 6; i++) jobs.push(await accept());
    jobs.sort((a, b) => a.id.localeCompare(b.id));
    for (const job of jobs.slice(0, 4)) messages.set(job.bullmqJobId!, { retained: true });
    expect(await sweep(2)).toBe(2);
    expect(added.sort()).toEqual(jobs.slice(4).map(j => j.bullmqJobId!).sort());
    for (const job of jobs.slice(4)) expect(messages.get(job.bullmqJobId!)).toEqual(job.payload);
    for (const job of jobs.slice(0, 4)) expect(messages.get(job.bullmqJobId!)).toEqual({ retained: true });
    expect(await sweep(2)).toBe(0);
    expect(added).toHaveLength(2);
    expect((await pool.query('SELECT DISTINCT status, attempts FROM observation_generation_jobs')).rows)
      .toEqual([{ status: 'queued', attempts: 0 }]);
  });

  it('keeps failures queued and recovers on a later sweep, including after the publisher accepted then lost its reply', async () => {
    const job = await accept();
    expect(await reconcileQueuedJobs({ pool, resolveQueue: () => ({
      ...queue, getJob: async () => { throw new Error('redis down'); },
    }) })).toBe(0);
    expect(messages.size).toBe(0);
    expect(await reconcileQueuedJobs({ pool, resolveQueue: () => ({
      ...queue, add: async (id, payload) => { await queue.add(id, payload); throw new Error('reply lost'); },
    }) })).toBe(0);
    expect(await sweep()).toBe(0);
    expect(added).toEqual([job.bullmqJobId!]);
    expect((await storage.observationGenerationJobs.getByIdForScope({ id: job.id, projectId, teamId }))!.status).toBe('queued');
    messages.clear();
    expect(await sweep()).toBe(1);
  });

  it('uses a database lock to exclude a second reconciler and releases it after completion', async () => {
    const job = await accept();
    const racingPool = poolForSchema(databaseUrl, schema);
    let entered!: () => void;
    let resume!: () => void;
    const reading = new Promise<void>(resolve => { entered = resolve; });
    const resumed = new Promise<void>(resolve => { resume = resolve; });
    const first = reconcileQueuedJobs({ pool, resolveQueue: () => ({
      ...queue, getJob: async (id) => { entered(); await resumed; return queue.getJob(id); },
    }) });
    try {
      await reading;
      expect(await reconcileQueuedJobs({ pool: racingPool, resolveQueue: () => queue })).toBe(0);
      expect(messages.size).toBe(0);
    } finally {
      resume();
      await racingPool.end();
    }
    expect(await first).toBe(1);
    expect(added).toEqual([job.bullmqJobId!]);
    messages.clear();
    expect(await sweep()).toBe(1);
  });

  it('releases a single-connection pool after a blocked Redis lookup so another event can be accepted', async () => {
    await accept();
    let resume!: () => void;
    const blocked = new Promise<void>(resolve => { resume = resolve; });
    const running = reconcileQueuedJobs({ pool, resolveQueue: () => ({
      ...queue, getJob: async () => { await blocked; return null; },
    }) });
    let result: number | string;
    try {
      result = await Promise.race([running, Bun.sleep(1500).then(() => 'blocked')]);
      if (result === 0) expect((await accept()).status).toBe('queued');
    } finally {
      resume();
      await running;
    }
    expect(result).toBe(0);
    expect(added).toHaveLength(0);
  });

  it('leaves terminal, processing, exhausted and future retry rows alone', async () => {
    for (const status of ['failed', 'cancelled', 'completed', 'processing']) {
      const job = await accept();
      await pool.query('UPDATE observation_generation_jobs SET status = $2 WHERE id = $1', [job.id, status]);
    }
    const exhausted = await accept();
    await pool.query('UPDATE observation_generation_jobs SET attempts = max_attempts WHERE id = $1', [exhausted.id]);
    const delayed = await accept();
    await pool.query("UPDATE observation_generation_jobs SET next_attempt_at = now() + interval '1 hour' WHERE id = $1", [delayed.id]);
    expect(await sweep()).toBe(0);
    expect(messages.size).toBe(0);
    await pool.query("UPDATE observation_generation_jobs SET next_attempt_at = now() - interval '1 second' WHERE id = $1", [delayed.id]);
    expect(await sweep()).toBe(1);
    expect(added).toEqual([delayed.bullmqJobId!]);
  });

  it('routes event, summary and reindex payloads to their own lanes', async () => {
    const event = await accept();
    const session = await new PostgresServerSessionsRepository(pool).create({ teamId, projectId, contentSessionId: 'content' });
    const summary = await storage.observationGenerationJobs.create({
      teamId, projectId, sourceType: 'session_summary', sourceId: session.id, serverSessionId: session.id,
      jobType: 'session_summary', bullmqJobId: 'summary-id', payload: { kind: 'summary' },
    });
    const observation = await storage.observations.create({ teamId, projectId, content: 'note' });
    const reindex = await storage.observationGenerationJobs.create({
      teamId, projectId, sourceType: 'observation_reindex', sourceId: observation.id,
      jobType: 'observation_reindex', bullmqJobId: 'reindex-id', payload: { kind: 'reindex' },
    });
    const lanes = new Map<string, Map<string, unknown>>();
    expect(await reconcileQueuedJobs({ pool, resolveQueue: lane => ({
      getJob: async id => lanes.get(lane)?.get(id),
      add: async (id, payload) => { if (!lanes.has(lane)) lanes.set(lane, new Map()); lanes.get(lane)!.set(id, payload); },
    }) })).toBe(3);
    expect(lanes.get('event')!.get(event.bullmqJobId!)).toEqual(event.payload);
    expect(lanes.get('summary')!.get('summary-id')).toEqual(summary.payload);
    expect(lanes.get('reindex')!.get('reindex-id')).toEqual(reindex.payload);
  });
});
