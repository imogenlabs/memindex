import { beforeAll, describe, expect, it } from 'bun:test';
import type { Job } from 'bullmq';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { IngestEventsService } from '../../../src/server/services/IngestEventsService.js';
import { ProviderObservationGenerator } from '../../../src/server/generation/ProviderObservationGenerator.js';
import { ReindexObservationProcessor } from '../../../src/server/generation/ReindexObservationProcessor.js';
import { markGenerationFailed, processGeneratedResponse, processSessionSummaryResponse } from '../../../src/server/generation/processGeneratedResponse.js';
import { PostgresObservationGenerationJobRepository } from '../../../src/storage/postgres/generation-jobs.js';
import type { ServerGenerationJobPayload } from '../../../src/server/jobs/types.js';
import type { ServerGenerationProvider } from '../../../src/server/generation/providers/shared/types.js';
import { ServerClassifiedProviderError } from '../../../src/server/generation/providers/shared/error-classification.js';
import { TeamServerPoolFixture } from './team-server-pool-fixture.js';

const xml = `<observation><type>discovery</type><title>Scoped storage</title><subtitle>One owner</subtitle>
  <facts><fact>Retries reuse durable memory.</fact></facts><narrative>Writes remain scoped.</narrative>
  <concepts><concept>idempotence</concept></concepts></observation>`;

beforeAll(() => { ModeManager.getInstance().loadMode('code'); });

async function fixture(processing = false) {
  const db = new TeamServerPoolFixture();
  let { outbox } = await new IngestEventsService({ pool: db.pool, resolveEventQueue: () => null }).ingestOne({
    id: 'event-a', teamId: 'team-a', projectId: 'project-a', serverSessionId: 'session-a',
    sourceAdapter: 'hooks', sourceEventId: 'source-a', eventType: 'tool_use',
    occurredAt: new Date(), payload: { tool: 'Read', result: 'hello' },
  });
  if (processing) {
    outbox = await new PostgresObservationGenerationJobRepository(db.pool).transitionStatus({
      id: outbox!.id, projectId: outbox!.projectId, teamId: outbox!.teamId, status: 'processing',
    });
  }
  const payload = outbox!.payload as unknown as ServerGenerationJobPayload;
  const job = { id: 'bull-a', data: payload } as Job<ServerGenerationJobPayload>;
  return { db, outbox: outbox!, payload, job };
}

describe('team server generated response persistence', () => {
  it('renders XML, links provenance, inherits the folder and commits observations with completion audit', async () => {
    const { db, outbox } = await fixture(true);
    const input = { pool: db.pool, job: outbox, rawText: xml, providerLabel: 'test-provider', modelId: 'test-model',
      apiKeyId: 'key-a', actorId: 'actor-a', sourceAdapter: 'hooks', inputEventCount: 1 };
    const result = await processGeneratedResponse(input);
    expect(result.kind).toBe('completed');
    expect(db.rows('observations')).toHaveLength(1);
    expect(db.rows('observations')[0]).toMatchObject({
      content: 'Scoped storage\n\nOne owner\n\nWrites remain scoped.\n\n- Retries reuse durable memory.',
      team_id: 'team-a', project_id: 'project-a', created_by_job_id: outbox.id,
      metadata: { project: 'checkout', provider: 'test-provider', model: 'test-model' },
    });
    expect(db.rows('observation_sources')[0]).toMatchObject({
      source_id: 'event-a', generation_job_id: outbox.id,
      metadata: { api_key_id: 'key-a', actor_id: 'actor-a', source_adapter: 'hooks' },
    });
    expect(db.rows('audit_log').map(row => row.action)).toEqual(['observation.created', 'generation_job.completed']);
    expect(db.rows('observation_generation_jobs')[0]!.status).toBe('completed');
    expect(db.rows('observation_generation_job_events').at(-1)!.details).toMatchObject({ observationCount: 1, inputEventCount: 1 });
    expect(db.statements.at(-1)).toBe('COMMIT');
    await processGeneratedResponse(input);
    expect(db.rows('observations')).toHaveLength(1);
    expect(db.rows('audit_log')).toHaveLength(2);
  });

  it('rolls back observations, links and completion when the lifecycle write fails', async () => {
    const { db, outbox } = await fixture(true);
    db.failInsert = 'observation_generation_job_events';
    await expect(processGeneratedResponse({ pool: db.pool, job: outbox, rawText: xml, providerLabel: 'test' })).rejects.toThrow('injected');
    expect(db.rows('observations')).toEqual([]);
    expect(db.rows('observation_sources')).toEqual([]);
    expect(db.rows('audit_log')).toEqual([]);
    expect(db.rows('observation_generation_jobs')[0]!.status).toBe('processing');
    expect(db.statements.at(-1)).toBe('ROLLBACK');
  });

  it.each([
    ['<summary><request>Ship</request><investigated>Scope</investigated><learned>Retry</learned><completed>Tests</completed><next_steps>Review</next_steps><notes>Keep</notes></summary>', 'Request: Ship'],
    [xml, 'Scoped storage'],
    ['<observation><type>discovery</type><concepts><concept>single ownership</concept></concepts></observation>', 'Concepts: single ownership'],
  ])('stores summary prose or provider observation fallback (%#)', async (rawText, content) => {
    const { db, outbox } = await fixture(true);
    const row = db.rows('observation_generation_jobs')[0]!;
    row.source_type = 'session_summary'; row.source_id = 'session-a'; row.agent_event_id = null;
    const summaryJob = { ...outbox, sourceType: 'session_summary' as const, sourceId: 'session-a', agentEventId: null };
    await processSessionSummaryResponse({ pool: db.pool, job: summaryJob, rawText, providerLabel: 'test' });
    expect(db.rows('observations')).toHaveLength(1);
    expect(db.rows('observations')[0]!.kind).toBe('summary');
    expect(db.rows('observations')[0]!.content).toContain(content);
  });

  it('completes a deliberately skipped summary with an explicit reason and no observation', async () => {
    const { db, outbox } = await fixture(true);
    const row = db.rows('observation_generation_jobs')[0]!;
    row.source_type = 'session_summary'; row.source_id = 'session-a'; row.agent_event_id = null;
    await processSessionSummaryResponse({ pool: db.pool,
      job: { ...outbox, sourceType: 'session_summary', sourceId: 'session-a', agentEventId: null },
      rawText: '<skip_summary reason="private"/>', providerLabel: 'test' });
    expect(db.rows('observations')).toEqual([]);
    expect(db.rows('observation_generation_job_events').at(-1)!.details).toMatchObject({ privateContentDetected: true, observationCount: 0, skipReason: 'private' });
    expect(row.status).toBe('completed');
  });

  it.each([true, false])('records retryable=%s failure with scoped lifecycle and backoff', async retryable => {
    const { db, outbox } = await fixture();
    const row = db.rows('observation_generation_jobs')[0]!;
    row.status = 'processing'; row.attempts = 1;
    const start = Date.now();
    await markGenerationFailed({ pool: db.pool, job: outbox, reason: 'provider failed', classification: 'transient', retryable, workerId: 'test-worker' });
    expect(row.status).toBe(retryable ? 'queued' : 'failed');
    expect(row.last_error).toEqual({ reason: 'provider failed', classification: 'transient' });
    if (retryable) expect(row.next_attempt_at.getTime()).toBeGreaterThanOrEqual(start + 25_000);
    expect(db.rows('observation_generation_job_events').at(-1)!.event_type).toBe(retryable ? 'retry_scheduled' : 'failed');
  });
});

describe('team server provider orchestration', () => {
  it('reloads canonical data, calls the provider once and persists its response; duplicate delivery does not pay again', async () => {
    const { db, job, outbox } = await fixture();
    const contexts: Parameters<ServerGenerationProvider['generate']>[0][] = [];
    const provider: ServerGenerationProvider = { providerLabel: 'claude', generate: async (context, signal) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      contexts.push(context);
      return { rawText: xml, providerLabel: 'test', modelId: 'test-model' };
    } };
    const generator = new ProviderObservationGenerator({ pool: db.pool, provider, workerId: 'test-worker' });
    expect(await generator.process(job)).toEqual({ jobId: outbox.id, status: 'completed', observationCount: 1 });
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.events[0]!.id).toBe('event-a');
    expect(contexts[0]!.project).toMatchObject({ projectId: 'project-a', teamId: 'team-a', projectName: 'Shared memory' });
    expect(db.rows('observations')[0]!.content).toContain('Scoped storage');
    expect(db.rows('audit_log').map(row => row.action)).toEqual(['generation_job.processing', 'observation.created', 'generation_job.completed']);
    expect((await generator.process(job)).observationCount).toBe(0);
    expect(contexts).toHaveLength(1);
  });

  it('rejects a tampered tenant before invoking the provider and records the canonical scope failure', async () => {
    const { db, job } = await fixture();
    job.data.project_id = 'project-b';
    let called = false;
    const generator = new ProviderObservationGenerator({ pool: db.pool, provider: { providerLabel: 'claude', generate: async () => {
      called = true; throw new Error('must not call provider');
    } } });
    await expect(generator.process(job)).rejects.toThrow('does not match outbox');
    expect(called).toBe(false);
    expect(db.rows('observations')).toEqual([]);
    expect(db.rows('observation_generation_jobs')[0]).toMatchObject({ status: 'failed', last_error: { classification: 'scope_mismatch' } });
    expect(db.rows('audit_log')[0]).toMatchObject({ action: 'generation_job.scope_violation', project_id: 'project-a' });
  });

  it('marks empty output terminal without burning another paid provider attempt', async () => {
    const { db, job } = await fixture();
    const generator = new ProviderObservationGenerator({ pool: db.pool,
      provider: { providerLabel: 'claude', generate: async () => ({ rawText: '', providerLabel: 'test' }) } });
    await expect(generator.process(job)).rejects.toMatchObject({ name: 'UnrecoverableError', classification: 'empty_response' });
    expect(db.rows('observation_generation_job_events').filter(row => row.event_type === 'failed')).toHaveLength(1);
    expect(db.rows('observation_generation_jobs')[0]!.status).toBe('failed');
  });

  it('requeues a provider refusal before work with the original failure classification', async () => {
    const { db, job } = await fixture();
    const error = new ServerClassifiedProviderError('rate limited', { kind: 'rate_limit', paidSendOutcome: 'refused_before_work', cause: null });
    const generator = new ProviderObservationGenerator({ pool: db.pool, provider: { providerLabel: 'claude', generate: async () => { throw error; } } });
    await expect(generator.process(job)).rejects.toBe(error);
    expect(db.rows('observation_generation_jobs')[0]).toMatchObject({ status: 'queued', attempts: 1, last_error: { classification: 'rate_limit' } });
    expect(db.rows('observations')).toEqual([]);
  });
});

describe('team server reindex orchestration', () => {
  async function reindexFixture() {
    const context = await fixture();
    const row = context.db.rows('observation_generation_jobs')[0]!;
    row.source_type = 'observation_reindex'; row.source_id = 'observation-a'; row.agent_event_id = null;
    context.db.seed('observations', { id: 'observation-a', project_id: 'project-a', team_id: 'team-a', content: 'Keep this', metadata: {} });
    const job = { id: 'reindex-a', data: { ...context.payload, kind: 'reindex', source_type: 'observation_reindex', source_id: 'observation-a', observation_id: 'observation-a' } } as Job<ServerGenerationJobPayload>;
    return { ...context, job };
  }

  it('reindexes the scoped observation and completes the outbox without changing its content', async () => {
    const { db, job, outbox } = await reindexFixture();
    const before = structuredClone(db.rows('observations'));
    expect(await new ReindexObservationProcessor({ pool: db.pool }).process(job)).toEqual({ jobId: outbox.id, status: 'completed', reindexed: 1 });
    expect(db.rows('observations')).toEqual(before);
    expect(db.statements.some(sql => sql.startsWith('UPDATE observations SET content = content'))).toBe(true);
    expect(db.rows('observation_generation_jobs')[0]!.status).toBe('completed');
    expect(db.rows('observation_generation_job_events').at(-1)!.event_type).toBe('completed');
  });

  it('skips a foreign payload without touching the canonical row', async () => {
    const { db, job } = await reindexFixture();
    job.data.project_id = 'project-b';
    expect((await new ReindexObservationProcessor({ pool: db.pool }).process(job)).status).toBe('skipped');
    expect(db.rows('observation_generation_jobs')[0]!.status).toBe('queued');
    expect(db.statements.some(sql => sql.startsWith('UPDATE observations'))).toBe(false);
  });

  it.each(['missing', 'error'] as const)('records a %s source reindex failure without leaving the job processing', async failure => {
    const { db, job } = await reindexFixture();
    if (failure === 'missing') db.tables.observations = [];
    else db.failReindex = true;
    const processor = new ReindexObservationProcessor({ pool: db.pool });
    if (failure === 'missing') expect((await processor.process(job)).status).toBe('failed');
    else await expect(processor.process(job)).rejects.toThrow('injected reindex');
    expect(db.rows('observation_generation_jobs')[0]!.status).toBe(failure === 'missing' ? 'failed' : 'queued');
    expect(db.rows('observation_generation_jobs')[0]!.last_error.classification).toBe(failure === 'missing' ? 'source_missing' : 'reindex_error');
  });
});
