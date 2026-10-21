import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import { ServerService } from '../../src/server/runtime/ServerService.js';
import {
  DisabledServerGenerationWorkerManager,
  DisabledServerQueueManager,
  type ServerServiceGraph,
} from '../../src/server/runtime/types.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
} from '../../src/storage/postgres/index.js';
import { logger } from '../../src/utils/logger.js';

const loggerSpies: ReturnType<typeof spyOn>[] = [];
const TEST_DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('ServerService', () => {
  let service: ServerService | null = null;

  afterEach(async () => {
    if (service) {
      await service.stop();
      service = null;
    }
    loggerSpies.splice(0).forEach(spy => spy.mockRestore());
    mock.restore();
  });

  it('serves server-beta runtime labels from independent runtime routes', async () => {
    loggerSpies.push(
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    );

    service = new ServerService({
      graph: createStubGraph(),
      port: 0,
      host: '127.0.0.1',
      persistRuntimeState: false,
    });
    await service.start();
    const address = service.getRuntimeState();

    const health = await fetch(`http://127.0.0.1:${address.port}/api/health`);
    expect(health.status).toBe(200);
    expect((await health.json()).runtime).toBe('server-beta');

    const info = await fetch(`http://127.0.0.1:${address.port}/v1/info`);
    expect(info.status).toBe(200);
    const body = await info.json();
    expect(body.runtime).toBe('server-beta');
    expect(body.boundaries.queueManager.status).toBe('disabled');
  });

  if (TEST_DATABASE_URL) {
    it('writes events and outbox rows transactionally on POST /v1/events', async () => {
      loggerSpies.push(
        spyOn(logger, 'info').mockImplementation(() => {}),
        spyOn(logger, 'debug').mockImplementation(() => {}),
        spyOn(logger, 'warn').mockImplementation(() => {}),
        spyOn(logger, 'error').mockImplementation(() => {}),
      );
      const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
      try {
        await bootstrapServerPostgresSchema(pool);
        const repos = createPostgresStorageRepositories(pool);

        const team = await repos.teams.create({ name: `phase4-${Date.now()}` });
        const project = await repos.projects.create({
          teamId: team.id,
          name: `phase4-project-${Date.now()}`,
        });
        const rawKey = `cmem_test_phase4_${Date.now()}`;
        const { createHash } = await import('crypto');
        const keyHash = createHash('sha256').update(rawKey).digest('hex');
        await repos.teams.ensureMember({ teamId: team.id, userId: 'test', role: 'owner' });
        await repos.auth.createApiKey({
          keyHash,
          teamId: team.id,
          actorId: 'test',
          scopes: ['memories:write', 'memories:read'],
        });

        service = new ServerService({
          graph: createPostgresGraph(pool, 'api-key'),
          port: 0,
          host: '127.0.0.1',
          persistRuntimeState: false,
        });
        await service.start();
        const port = service.getRuntimeState().port;

        const response = await fetch(`http://127.0.0.1:${port}/v1/events`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${rawKey}`,
          },
          body: JSON.stringify({
            projectId: project.id,
            sourceType: 'api',
            eventType: 'observation.created',
            payload: { phase: 4 },
            occurredAtEpoch: Date.now(),
          }),
        });
        expect(response.status).toBe(201);
        const body = await response.json();
        expect(body.event.projectId).toBe(project.id);
        expect(body.event.teamId).toBe(team.id);
        expect(body.generationJob).toBeDefined();
        expect(body.generationJob.sourceType).toBe('agent_event');
        expect(body.generationJob.sourceId).toBe(body.event.id);
        expect(body.generationJob.transport).toBe('queued_only');
      } finally {
        if (!service) await pool.end();
      }
    });

    it('skips outbox creation when ?generate=false', async () => {
      loggerSpies.push(
        spyOn(logger, 'info').mockImplementation(() => {}),
        spyOn(logger, 'debug').mockImplementation(() => {}),
        spyOn(logger, 'warn').mockImplementation(() => {}),
        spyOn(logger, 'error').mockImplementation(() => {}),
      );
      const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
      try {
        await bootstrapServerPostgresSchema(pool);
        const repos = createPostgresStorageRepositories(pool);
        const team = await repos.teams.create({ name: `phase4-skip-${Date.now()}` });
        const project = await repos.projects.create({
          teamId: team.id,
          name: `phase4-skip-project-${Date.now()}`,
        });
        const rawKey = `cmem_test_phase4_skip_${Date.now()}`;
        const { createHash } = await import('crypto');
        await repos.teams.ensureMember({ teamId: team.id, userId: 'test', role: 'owner' });
        await repos.auth.createApiKey({
          keyHash: createHash('sha256').update(rawKey).digest('hex'),
          teamId: team.id,
          actorId: 'test',
          scopes: ['memories:write', 'memories:read'],
        });

        service = new ServerService({
          graph: createPostgresGraph(pool, 'api-key'),
          port: 0,
          host: '127.0.0.1',
          persistRuntimeState: false,
        });
        await service.start();
        const port = service.getRuntimeState().port;

        const response = await fetch(`http://127.0.0.1:${port}/v1/events?generate=false`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${rawKey}`,
          },
          body: JSON.stringify({
            projectId: project.id,
            sourceType: 'api',
            eventType: 'observation.created',
            payload: { phase: 4 },
            occurredAtEpoch: Date.now(),
          }),
        });
        expect(response.status).toBe(201);
        const body = await response.json();
        expect(body.event).toBeDefined();
        expect(body.generationJob).toBeUndefined();

        const result = await pool.query(
          'SELECT count(*)::int AS count FROM observation_generation_jobs WHERE agent_event_id = $1',
          [body.event.id],
        );
        expect((result.rows[0] as { count: number }).count).toBe(0);
      } finally {
        if (!service) await pool.end();
      }
    });

    it('rejects mixed-project batches before any side effect', async () => {
      loggerSpies.push(
        spyOn(logger, 'info').mockImplementation(() => {}),
        spyOn(logger, 'debug').mockImplementation(() => {}),
        spyOn(logger, 'warn').mockImplementation(() => {}),
        spyOn(logger, 'error').mockImplementation(() => {}),
      );
      const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
      try {
        await bootstrapServerPostgresSchema(pool);
        const repos = createPostgresStorageRepositories(pool);
        const team = await repos.teams.create({ name: `phase4-batch-${Date.now()}` });
        const projectA = await repos.projects.create({ teamId: team.id, name: `pa-${Date.now()}` });
        const projectB = await repos.projects.create({ teamId: team.id, name: `pb-${Date.now()}` });
        const rawKey = `cmem_test_phase4_batch_${Date.now()}`;
        const { createHash } = await import('crypto');
        await repos.teams.ensureMember({ teamId: team.id, userId: 'test', role: 'owner' });
        await repos.auth.createApiKey({
          keyHash: createHash('sha256').update(rawKey).digest('hex'),
          teamId: team.id,
          projectId: projectA.id,
          actorId: 'test',
          scopes: ['memories:write', 'memories:read'],
        });

        service = new ServerService({
          graph: createPostgresGraph(pool, 'api-key'),
          port: 0,
          host: '127.0.0.1',
          persistRuntimeState: false,
        });
        await service.start();
        const port = service.getRuntimeState().port;

        const response = await fetch(`http://127.0.0.1:${port}/v1/events/batch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${rawKey}`,
          },
          body: JSON.stringify([
            {
              projectId: projectA.id,
              sourceType: 'api',
              eventType: 'observation.created',
              payload: {},
              occurredAtEpoch: Date.now(),
            },
            {
              projectId: projectB.id,
              sourceType: 'api',
              eventType: 'observation.created',
              payload: {},
              occurredAtEpoch: Date.now(),
            },
          ]),
        });
        expect(response.status).toBe(403);
        const eventCount = await pool.query(
          'SELECT count(*)::int AS count FROM agent_events WHERE team_id = $1',
          [team.id],
        );
        expect((eventCount.rows[0] as { count: number }).count).toBe(0);
      } finally {
        if (!service) await pool.end();
      }
    });
  } else {
    it.skip('postgres integration tests skipped (set MEMINDEX_TEST_POSTGRES_URL to enable)', () => {});
  }
});

function createStubGraph(): ServerServiceGraph {
  return {
    runtime: 'server-beta',
    postgres: {
      pool: {
        end: mock(() => Promise.resolve()),
        query: mock(() => Promise.reject(new Error('stub pool: query not supported in this test'))),
      } as any,
      bootstrap: {
        initialized: true,
        schemaVersion: 1,
        appliedAt: new Date(0).toISOString(),
      },
    },
    authMode: 'local-dev',
    queueManager: new DisabledServerQueueManager('test'),
    generationWorkerManager: new DisabledServerGenerationWorkerManager('test'),
  };
}

function createPostgresGraph(pool: pg.Pool, authMode: 'api-key' | 'local-dev'): ServerServiceGraph {
  return {
    runtime: 'server-beta',
    postgres: {
      pool: pool as any,
      bootstrap: {
        initialized: true,
        schemaVersion: 1,
        appliedAt: new Date().toISOString(),
      },
    },
    authMode,
    queueManager: new DisabledServerQueueManager('phase 4 integration test'),
    generationWorkerManager: new DisabledServerGenerationWorkerManager('test'),
  };
}
