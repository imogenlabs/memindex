// SPDX-License-Identifier: Apache-2.0

import { beforeAll, describe, expect, it } from 'bun:test';
import { Job } from 'bullmq';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { IngestEventsService } from '../../../src/server/services/IngestEventsService.js';
import { ProviderObservationGenerator } from '../../../src/server/generation/ProviderObservationGenerator.js';
import { ServerClassifiedProviderError } from '../../../src/server/generation/providers/shared/error-classification.js';
import type { ServerGenerationJobPayload } from '../../../src/server/jobs/types.js';
import { TeamServerPoolFixture } from './team-server-pool-fixture.js';

beforeAll(() => { ModeManager.getInstance().loadMode('code'); });

async function fixture() {
  const db = new TeamServerPoolFixture();
  const { outbox } = await new IngestEventsService({ pool: db.pool, resolveEventQueue: () => null }).ingestOne({
    id: 'redelivery-event', teamId: 'team-a', projectId: 'project-a', serverSessionId: 'session-a',
    sourceAdapter: 'hooks', sourceEventId: 'redelivery-source', eventType: 'tool_use',
    occurredAt: new Date(), payload: { tool: 'Read', result: 'A durable provider job' },
  });
  if (!outbox) throw new Error('Missing fixture outbox');
  // These are the production queue's attempts and backoff. Constructing a Job
  // lets BullMQ itself decide whether another delivery is due, without Redis.
  const queue = { opts: {}, keys: {}, toKey: (type: string) => type };
  const job = new Job<ServerGenerationJobPayload>(queue as never, 'generate-event',
    outbox.payload as unknown as ServerGenerationJobPayload,
    { attempts: 3, backoff: { type: 'exponential', delay: 5000 } }, 'redelivery-job');
  return { db, job, row: db.rows('observation_generation_jobs')[0]! };
}

function retryDecision(job: Job<ServerGenerationJobPayload>, error: unknown): Promise<[boolean, number]> {
  return (job as unknown as { shouldRetryJob(error: unknown): Promise<[boolean, number]> }).shouldRetryJob(error);
}

describe('provider failures and BullMQ redelivery', () => {
  it('keeps an authentication failure failed in both storage and BullMQ', async () => {
    const { db, job, row } = await fixture();
    const providerError = new ServerClassifiedProviderError('Provider credentials were rejected', { kind: 'auth_invalid', cause: null });
    let providerCalls = 0;
    const generator = new ProviderObservationGenerator({ pool: db.pool, provider: {
      providerLabel: 'openrouter', generate: async () => { providerCalls++; throw providerError; },
    } });
    const rejection = await generator.process(job).then(() => null, (error: unknown) => error);
    expect(rejection).toBe(providerError);
    expect(row.status).toBe('failed');
    expect(db.rows('observation_generation_job_events').at(-1)).toMatchObject({ event_type: 'failed', status_after: 'failed' });
    expect(providerCalls).toBe(1);
    expect(await retryDecision(job, rejection)).toEqual([false, 0]);
  });

  it('stops redelivery after the paid-send budget is spent', async () => {
    const { db, job, row } = await fixture();
    row.attempts = 1;
    const providerError = new ServerClassifiedProviderError('Provider result is ambiguous', { kind: 'transient', paidSendOutcome: 'ambiguous', cause: null });
    const generator = new ProviderObservationGenerator({ pool: db.pool, provider: {
      providerLabel: 'openrouter', generate: async () => { throw providerError; },
    } });
    const rejection = await generator.process(job).then(() => null, (error: unknown) => error);
    expect(rejection).toBe(providerError);
    expect(row).toMatchObject({ status: 'failed', attempts: 2 });
    expect(await retryDecision(job, rejection)).toEqual([false, 0]);
  });

  it('keeps BullMQ backoff when a refusal leaves the row queued', async () => {
    const { db, job, row } = await fixture();
    const providerError = new ServerClassifiedProviderError('Provider rate limit', { kind: 'rate_limit', paidSendOutcome: 'refused_before_work', cause: null });
    const generator = new ProviderObservationGenerator({ pool: db.pool, provider: {
      providerLabel: 'openrouter', generate: async () => { throw providerError; },
    } });
    const rejection = await generator.process(job).then(() => null, (error: unknown) => error);
    expect(rejection).toBe(providerError);
    expect(row.status).toBe('queued');
    expect(db.rows('observation_generation_job_events').at(-1)).toMatchObject({ event_type: 'retry_scheduled', status_after: 'queued' });
    expect(await retryDecision(job, rejection)).toEqual([true, 5000]);
  });

  it('does not discard an old delivery after another attempt has taken ownership', async () => {
    const { db, job, row } = await fixture();
    const providerError = new ServerClassifiedProviderError('Old provider failure', { kind: 'auth_invalid', cause: null });
    const generator = new ProviderObservationGenerator({ pool: db.pool, workerId: 'old-worker', provider: {
      providerLabel: 'openrouter', generate: async () => {
        row.locked_by = 'replacement-worker';
        row.attempts++;
        throw providerError;
      },
    } });
    const rejection = await generator.process(job).then(() => null, (error: unknown) => error);
    expect(rejection).toBe(providerError);
    expect(row).toMatchObject({ status: 'processing', locked_by: 'replacement-worker', attempts: 2 });
    expect(db.rows('observation_generation_job_events').filter(event => event.event_type === 'failed')).toEqual([]);
    expect(await retryDecision(job, rejection)).toEqual([true, 5000]);
  });
});
