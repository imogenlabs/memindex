import { describe, expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Queue } from 'bullmq';
import { ServerJobQueue } from '../../../src/server/jobs/ServerJobQueue.js';
import { ActiveServerQueueManager } from '../../../src/server/runtime/ActiveServerQueueManager.js';
import { ActiveServerGenerationWorkerManager } from '../../../src/server/runtime/ActiveServerGenerationWorkerManager.js';
import { IngestEventsService } from '../../../src/server/services/IngestEventsService.js';
import { reconcileQueuedJobs } from '../../../src/server/generation/reconcileQueuedJobs.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories } from '../../../src/storage/postgres/index.js';
import { SERVER_JOB_QUEUE_NAMES, type ServerGenerationJobKind, type ServerGenerationJobPayload } from '../../../src/server/jobs/types.js';
import type { RedisQueueConfig } from '../../../src/server/queue/redis-config.js';
import type { ServerGenerationProvider } from '../../../src/server/generation/providers/shared/types.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../../sdk/pg-isolation.js';

const databaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;
// Opt in only with a disposable container dedicated to this test. Redis must be installed in it.
const redisContainer = process.env.MEMINDEX_TEST_REDIS_CONTAINER;
const redisPort = Number(process.env.MEMINDEX_TEST_REDIS_PORT);
const exec = promisify(execFile);
const NOTE = '<observation><type>discovery</type><title>Recovered event</title><facts><fact>The accepted event became a note.</fact></facts></observation>';

async function until(check: () => Promise<boolean>, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() >= end) throw new Error('timed out waiting for queue recovery');
    await Bun.sleep(25);
  }
}

// This is a real Redis outage, not a paused worker: publication fails while Postgres still accepts events.
// Run this file separately from suites that use Redis, since the test deliberately stops its own Redis.
describe('accepted events during a queue outage', () => {
  if (!databaseUrl || !redisContainer || !redisPort) {
    it.skip('requires Postgres and a disposable Redis container and mapped port', () => {});
    return;
  }
  it('recovers every note exactly once after Redis stops and restarts, without restarting the generation manager', async () => {
    ModeManager.getInstance().loadMode('code');
    const schema = await createIsolatedSchema(databaseUrl, 'queue_outage');
    const pool = poolForSchema(databaseUrl, schema);
    const prefix = `outage_${crypto.randomUUID().replaceAll('-', '')}`;
    const connection = { host: '127.0.0.1', port: redisPort, maxRetriesPerRequest: null, retryStrategy: () => 100 };
    const config: RedisQueueConfig = {
      engine: 'bullmq', mode: 'external', url: null, host: connection.host, port: redisPort, prefix, connection,
    };
    const queues = new Map<ServerGenerationJobKind, ServerJobQueue<ServerGenerationJobPayload>>();
    for (const lane of ['event', 'summary', 'reindex'] as const) {
      queues.set(lane, new ServerJobQueue({ name: SERVER_JOB_QUEUE_NAMES[lane], config, lockDurationMs: 250 }));
    }
    const queueManager = new ActiveServerQueueManager(config, queues);
    const calls = new Map<string, number>();
    const provider: ServerGenerationProvider = {
      providerLabel: 'openrouter',
      async generate(context) {
        calls.set(context.job.id, (calls.get(context.job.id) ?? 0) + 1);
        return { rawText: NOTE, providerLabel: 'openrouter' };
      },
    };
    const manager = new ActiveServerGenerationWorkerManager({ pool, queueManager, provider });
    const fastProducer = new ServerJobQueue<ServerGenerationJobPayload>({
      name: SERVER_JOB_QUEUE_NAMES.event,
      config: { ...config, connection: { ...connection, maxRetriesPerRequest: 0, retryStrategy: () => null, enableOfflineQueue: false } },
    });
    const redis = (...args: string[]) => exec('docker', ['exec', redisContainer, ...args]);
    const startRedis = () => redis('redis-server', '--bind', '0.0.0.0', '--protected-mode', 'no', '--save', '', '--appendonly', 'no', '--daemonize', 'yes');
    try {
      await bootstrapServerPostgresSchema(pool);
      const storage = createPostgresStorageRepositories(pool);
      const teamId = (await storage.teams.create({ name: 'team' })).id;
      const projectId = (await storage.projects.create({ teamId, name: 'project' })).id;
      await startRedis();
      manager.start();
      await until(async () => { await queueManager.getQueue('event').getCounts(); return true; });
      await redis('redis-cli', 'shutdown', 'nosave');
      // Establish the producer while Redis is down; no reconnect can hide the failed publications.
      const ingest = new IngestEventsService({ pool, resolveEventQueue: () => fastProducer });
      const accepted = [];
      for (let i = 0; i < 5; i++) {
        const result = await ingest.ingestOne({
          teamId, projectId, sourceAdapter: 'api', sourceEventId: `outage-event-${i}`, eventType: 'tool_use',
          payload: { tool: 'Read', result: `accepted event ${i}` }, occurredAt: new Date(),
        });
        expect(result.enqueueState).toBe('queued_only');
        accepted.push(result.outbox!);
      }
      expect((await pool.query('SELECT count(*)::int AS n FROM agent_events')).rows[0].n).toBe(5);
      expect((await pool.query('SELECT count(*)::int AS n FROM observations')).rows[0].n).toBe(0);
      await startRedis();
      // The existing manager's periodic sweep must recover all five; the test does not publish them itself.
      await until(async () => (await pool.query("SELECT count(*)::int AS n FROM observation_generation_jobs WHERE status = 'completed'")).rows[0].n === 5);
      expect(await reconcileQueuedJobs({ pool, resolveQueue: lane => queueManager.getQueue(lane) })).toBe(0);
      for (const job of accepted) {
        await until(async () => {
          const message = await queueManager.getQueue('event').getJob(job.bullmqJobId!);
          return await message?.getState() === 'completed';
        });
      }
      // Explicit duplicate deliveries also remain harmless at the persistence boundary.
      const redelivered = new Set<string>();
      queueManager.getQueue('event').observe({ onCompleted: id => { redelivered.add(id); } });
      for (const job of accepted) {
        await queueManager.getQueue('event').remove(job.bullmqJobId!);
        await queueManager.getQueue('event').add(job.bullmqJobId!, job.payload as unknown as ServerGenerationJobPayload);
      }
      await until(async () => redelivered.size === 5);
      const notes = await pool.query('SELECT created_by_job_id, count(*)::int AS n FROM observations GROUP BY created_by_job_id');
      expect(notes.rows).toHaveLength(5);
      for (const job of accepted) {
        expect(notes.rows.find(row => row.created_by_job_id === job.id)?.n).toBe(1);
        expect(calls.get(job.id)).toBe(1);
      }
      expect((await pool.query('SELECT DISTINCT attempts FROM observation_generation_jobs')).rows).toEqual([{ attempts: 1 }]);
    } finally {
      // Restore the disposable service even after a failed assertion, then close all clients before dropping data.
      await startRedis();
      await manager.close();
      await queueManager.close();
      await fastProducer.close();
      for (const lane of ['event', 'summary', 'reindex'] as const) {
        const queue = new Queue(SERVER_JOB_QUEUE_NAMES[lane], { connection, prefix });
        try { await queue.obliterate({ force: true }); } finally { await queue.close(); }
      }
      await pool.end();
      await dropSchema(databaseUrl, schema);
    }
  });
});
