// SPDX-License-Identifier: Apache-2.0
//
// AMEM-9: jobs are enqueued onto, and processed from, the server's own
// BullMQ lanes. The queue is a recording fake (no Redis); the outbox rows,
// the processor and the tenant checks run against real Postgres.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Job } from 'bullmq';
import type pg from 'pg';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { ReindexObservationProcessor } from '../../../src/server/generation/ReindexObservationProcessor.js';
import { EndSessionService } from '../../../src/server/services/EndSessionService.js';
import { ReindexObservationService } from '../../../src/server/services/ReindexObservationService.js';
import type { ServerGenerationJobPayload } from '../../../src/server/jobs/types.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

interface Added { jobId: string; payload: any }

function recordingQueue(): { added: Added[]; add: (jobId: string, payload: unknown) => Promise<void> } {
  const added: Added[] = [];
  return { added, add: async (jobId, payload) => { added.push({ jobId, payload }); } };
}

const asJob = (added: Added) => ({ id: added.jobId, data: added.payload }) as unknown as Job<ServerGenerationJobPayload>;

describe('AMEM-9 — summary and reindex run on the server queue lanes', () => {
  if (!testDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let pool: pg.Pool;
  let schemaName: string;
  let storage: PostgresStorageRepositories;
  let teamId: string;
  let otherTeamId: string;
  let projectId: string;
  let siblingProjectId: string;
  let observationId: string;

  beforeEach(async () => {
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'amem9_lanes');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    const client = await pool.connect();
    try { await bootstrapServerPostgresSchema(client); } finally { client.release(); }
    storage = createPostgresStorageRepositories(pool);
    teamId = (await storage.teams.create({ name: 'team-a' })).id;
    otherTeamId = (await storage.teams.create({ name: 'team-b' })).id;
    projectId = (await storage.projects.create({ teamId, name: 'p1' })).id;
    siblingProjectId = (await storage.projects.create({ teamId, name: 'p2' })).id;
    observationId = (await storage.observations.create({
      projectId, teamId, content: 'the zebra crossed the river', kind: 'observation',
    })).id;
  });

  afterEach(async () => {
    await pool.end();
    await dropSchema(testDatabaseUrl, schemaName);
  });

  it('enqueues a reindex job on the reindex lane and the processor completes it', async () => {
    const queue = recordingQueue();
    const service = new ReindexObservationService({ pool, resolveReindexQueue: () => queue });
    const result = await service.request({ observationId, teamId, apiKeyId: null });
    if (result.kind !== 'queued') throw new Error(`expected queued, got ${result.kind}`);
    expect(result.enqueueState).toBe('enqueued');
    expect(queue.added).toHaveLength(1);
    expect(queue.added[0]!.jobId.startsWith('rdx_')).toBe(true);
    expect(queue.added[0]!.payload).toMatchObject({ kind: 'reindex', team_id: teamId, project_id: projectId, observation_id: observationId });
    expect(result.outbox.status).toBe('queued');

    const outcome = await new ReindexObservationProcessor({ pool }).process(asJob(queue.added[0]!));
    expect(outcome).toMatchObject({ status: 'completed', reindexed: 1 });
    const job = await storage.observationGenerationJobs.getByIdForScope({ id: result.outbox.id, projectId, teamId });
    expect(job?.status).toBe('completed');

    // The content is intact and still found by search.
    const hits = await storage.observations.search({ projectId, teamId, query: 'zebra', limit: 5 });
    expect(hits.map(h => h.id)).toEqual([observationId]);

    // Running the same delivery again does nothing.
    expect((await new ReindexObservationProcessor({ pool }).process(asJob(queue.added[0]!))).status).toBe('skipped');
  });

  it('keeps a second reindex of the same observation as its own job', async () => {
    const queue = recordingQueue();
    const service = new ReindexObservationService({ pool, resolveReindexQueue: () => queue });
    const a = await service.request({ observationId, teamId });
    const b = await service.request({ observationId, teamId });
    if (a.kind !== 'queued' || b.kind !== 'queued') throw new Error('expected queued');
    expect(a.outbox.id).not.toBe(b.outbox.id);
    expect(queue.added[0]!.jobId).not.toBe(queue.added[1]!.jobId);
  });

  it('answers another team the same as a missing observation, and holds a project key to its project', async () => {
    const queue = recordingQueue();
    const service = new ReindexObservationService({ pool, resolveReindexQueue: () => queue });
    expect((await service.request({ observationId, teamId: otherTeamId })).kind).toBe('not_found');
    expect((await service.request({ observationId: crypto.randomUUID(), teamId })).kind).toBe('not_found');
    expect((await service.request({ observationId, teamId, allowedProjectId: siblingProjectId })).kind).toBe('forbidden');
    expect(queue.added).toHaveLength(0);
    const rows = await pool.query('SELECT count(*)::int AS n FROM observation_generation_jobs');
    expect(rows.rows[0].n).toBe(0);
  });

  it('leaves the outbox row queued when no queue is available', async () => {
    const service = new ReindexObservationService({ pool, resolveReindexQueue: () => null });
    const result = await service.request({ observationId, teamId });
    if (result.kind !== 'queued') throw new Error('expected queued');
    expect(result.enqueueState).toBe('queued_only');
    expect(result.outbox.status).toBe('queued');
  });

  it('ignores a delivery whose payload names a team that does not own the job', async () => {
    const queue = recordingQueue();
    const service = new ReindexObservationService({ pool, resolveReindexQueue: () => queue });
    const result = await service.request({ observationId, teamId });
    if (result.kind !== 'queued') throw new Error('expected queued');
    const forged = { ...queue.added[0]!, payload: { ...queue.added[0]!.payload, team_id: otherTeamId } };
    expect((await new ReindexObservationProcessor({ pool }).process(asJob(forged))).status).toBe('skipped');
    const job = await storage.observationGenerationJobs.getByIdForScope({ id: result.outbox.id, projectId, teamId });
    expect(job?.status).toBe('queued');
  });

  it('refuses to reindex for a key revoked while the job waited', async () => {
    await storage.teams.ensureMember({ teamId: teamId, userId: 'system:test', role: 'owner' });
    const key = await storage.auth.createApiKey({
      keyHash: 'h_' + crypto.randomUUID().replaceAll('-', ''), teamId, projectId,
      actorId: 'system:test', scopes: ['memories:write'],
    });
    const queue = recordingQueue();
    const service = new ReindexObservationService({ pool, resolveReindexQueue: () => queue });
    const result = await service.request({ observationId, teamId, apiKeyId: key.id });
    if (result.kind !== 'queued') throw new Error('expected queued');
    await pool.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [key.id]);
    const outcome = await new ReindexObservationProcessor({ pool }).process(asJob(queue.added[0]!));
    expect(outcome.status).toBe('failed');
    const job = await storage.observationGenerationJobs.getByIdForScope({ id: result.outbox.id, projectId, teamId });
    expect(job?.status).toBe('failed');
  });

  it('fails the job, without retry, when the observation is gone', async () => {
    const queue = recordingQueue();
    const service = new ReindexObservationService({ pool, resolveReindexQueue: () => queue });
    const result = await service.request({ observationId, teamId });
    if (result.kind !== 'queued') throw new Error('expected queued');
    await pool.query('DELETE FROM observations WHERE id = $1', [observationId]);
    const outcome = await new ReindexObservationProcessor({ pool }).process(asJob(queue.added[0]!));
    expect(outcome.status).toBe('failed');
    const job = await storage.observationGenerationJobs.getByIdForScope({ id: result.outbox.id, projectId, teamId });
    expect(job?.status).toBe('failed');
  });

  it('ending a session enqueues exactly one summary job on the summary lane', async () => {
    const session = await storage.sessions.create({ projectId, teamId, externalSessionId: 's-1', contentSessionId: 's-1' });
    const queue = recordingQueue();
    const service = new EndSessionService({ pool, resolveSummaryQueue: () => queue });
    const first = await service.end({ sessionId: session.id, projectId, teamId });
    expect(first.enqueueState).toBe('enqueued');
    expect(queue.added).toHaveLength(1);
    expect(queue.added[0]!.jobId.startsWith('sum_')).toBe(true);
    expect(queue.added[0]!.payload).toMatchObject({
      kind: 'summary', source_type: 'session_summary', server_session_id: session.id, team_id: teamId, project_id: projectId,
    });
    await service.end({ sessionId: session.id, projectId, teamId });
    const rows = await pool.query("SELECT count(*)::int AS n FROM observation_generation_jobs WHERE source_type = 'session_summary'");
    expect(rows.rows[0].n).toBe(1);
  });
});
