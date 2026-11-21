// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type pg from 'pg';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories, type PostgresStorageRepositories } from '../../src/storage/postgres/index.js';
import { PostgresDataDeletionRepository } from '../../src/storage/postgres/data-deletion.js';
import { PostgresObservationGenerationJobRepository } from '../../src/storage/postgres/generation-jobs.js';
import { processGeneratedResponse } from '../../src/server/generation/processGeneratedResponse.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../sdk/pg-isolation.js';

const databaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

describe('project purge concurrent with generation commit', () => {
  if (!databaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  let pool: pg.Pool;
  let schema: string;
  let storage: PostgresStorageRepositories;
  let teamId: string;
  let projectId: string;

  beforeEach(async () => {
    ModeManager.getInstance().loadMode('code');
    schema = await createIsolatedSchema(databaseUrl, 'mi_concurrent_purge');
    pool = poolForSchema(databaseUrl, schema);
    await bootstrapServerPostgresSchema(pool);
    storage = createPostgresStorageRepositories(pool);
    teamId = (await storage.teams.create({ name: 'Purge team' })).id;
    projectId = (await storage.projects.create({ teamId, name: 'Purge project' })).id;
  });
  afterEach(async () => {
    await pool.end();
    await dropSchema(databaseUrl, schema);
  });

  it('waits for the active generation transaction before sweeping observations', async () => {
    await storage.observations.create({ projectId, teamId, content: 'Existing memory' });
    const otherProject = await storage.projects.create({ teamId, name: 'Other project' });
    const otherTeam = await storage.teams.create({ name: 'Other team' });
    const foreignProject = await storage.projects.create({ teamId: otherTeam.id, name: 'Foreign project' });
    for (const scope of [{ projectId: otherProject.id, teamId }, { projectId: foreignProject.id, teamId: otherTeam.id }]) {
      await storage.observations.create({ ...scope, content: 'Preserved memory' });
    }
    const event = await storage.agentEvents.create({ projectId, teamId, sourceAdapter: 'api',
      eventType: 'tool_use', occurredAt: new Date(), payload: { result: 'deployed' } });
    const created = await storage.observationGenerationJobs.create({ projectId, teamId, sourceType: 'agent_event',
      sourceId: event.id, agentEventId: event.id, jobType: 'observation_generate_for_event' });
    const job = (await storage.observationGenerationJobs.transitionStatus({
      id: created.id, projectId, teamId, status: 'processing', lockedBy: 'test-worker',
    }))!;

    const locked = barrier();
    const resume = barrier();
    const originalLoad = PostgresObservationGenerationJobRepository.prototype.getByIdForScopeForUpdate;
    const load = spyOn(PostgresObservationGenerationJobRepository.prototype, 'getByIdForScopeForUpdate')
      .mockImplementation(async function (input) {
        const row = await originalLoad.call(this, input);
        if (input.id === job.id) {
          locked.release();
          await resume.promise;
        }
        return row;
      });
    const deletingPool = { async connect() {
      const client = await pool.connect();
      return {
        async query(sql: string, values?: unknown[]) {
          if (/^DELETE FROM observation_generation_jobs/.test(sql.trim())) resume.release();
          return client.query(sql, values);
        },
        release(discard?: boolean) { client.release(discard); },
      };
    } } as unknown as pg.Pool;
    const generating = processGeneratedResponse({ pool, job, providerLabel: 'offline-test',
      rawText: '<observation><type>discovery</type><title>Concurrent result</title><facts><fact>Captured before purge</fact></facts></observation>' });
    try {
      await locked.promise;
      const counts = await new PostgresDataDeletionRepository(deletingPool).purgeProjectMemory({ projectId, teamId });
      expect((await generating).kind).toBe('completed');
      expect(counts).toEqual({ observations: 2, agentEvents: 1, sessions: 0, jobs: 1 });
      expect(await storage.observations.listByProject({ projectId, teamId })).toHaveLength(0);
      expect(await storage.observations.listByProject({ projectId: otherProject.id, teamId })).toHaveLength(1);
      expect(await storage.observations.listByProject({ projectId: foreignProject.id, teamId: otherTeam.id })).toHaveLength(1);
    } finally {
      resume.release();
      await generating;
      load.mockRestore();
    }
  });
});
