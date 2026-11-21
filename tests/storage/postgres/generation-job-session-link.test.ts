// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type pg from 'pg';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories, type PostgresStorageRepositories } from '../../../src/storage/postgres/index.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../../sdk/pg-isolation.js';

const databaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('generation job replay session linkage', () => {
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
    schema = await createIsolatedSchema(databaseUrl, 'mi_replay');
    pool = poolForSchema(databaseUrl, schema);
    await bootstrapServerPostgresSchema(pool);
    storage = createPostgresStorageRepositories(pool);
    teamId = (await storage.teams.create({ name: 'Replay team' })).id;
    projectId = (await storage.projects.create({ teamId, name: 'Replay project' })).id;
  });
  afterEach(async () => {
    await pool.end();
    await dropSchema(databaseUrl, schema);
  });

  it('fills a missing job session once and keeps its worker payload identity', async () => {
    const scope = { projectId, teamId };
    const event = await storage.agentEvents.create({ ...scope, sourceAdapter: 'api',
      sourceEventId: 'event-one', eventType: 'tool_use', occurredAt: new Date(1000), payload: {} });
    const input = { ...scope, sourceType: 'agent_event' as const, sourceId: event.id,
      agentEventId: event.id, jobType: 'observation_generate_for_event' };
    const first = await storage.observationGenerationJobs.create(input);
    expect(first.serverSessionId).toBeNull();
    const session = await storage.sessions.create({ ...scope, contentSessionId: 'native-session' });
    const replay = await storage.observationGenerationJobs.create({ ...input, serverSessionId: session.id,
      payload: { generation_job_id: 'discarded-job-id', delivery: 'second' } });
    expect(replay.id).toBe(first.id);
    expect(replay.serverSessionId).toBe(session.id);
    expect(replay.payload.generation_job_id).toBe(first.id);
    expect(replay.payload.delivery).toBe('second');
    const other = await storage.sessions.create({ ...scope, contentSessionId: 'other-session' });
    for (const serverSessionId of [other.id, null]) {
      const later = await storage.observationGenerationJobs.create({ ...input, serverSessionId });
      expect(later.id).toBe(first.id);
      expect(later.serverSessionId).toBe(session.id);
    }
    expect(await storage.observationGenerationJobs.getByIdForScope({ id: first.id, ...scope })).toMatchObject({
      serverSessionId: session.id, status: 'queued', attempts: 0,
    });
  });
});
