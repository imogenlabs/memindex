// SPDX-License-Identifier: Apache-2.0

import { beforeAll, describe, expect, it } from 'bun:test';
import { Job } from 'bullmq';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { ProviderObservationGenerator } from '../../../src/server/generation/ProviderObservationGenerator.js';
import { ServerClassifiedProviderError } from '../../../src/server/generation/providers/shared/error-classification.js';
import { IngestEventsService } from '../../../src/server/services/IngestEventsService.js';
import type { ServerGenerationJobPayload } from '../../../src/server/jobs/types.js';
import { TeamServerPoolFixture } from './team-server-pool-fixture.js';

beforeAll(() => { ModeManager.getInstance().loadMode('code'); });

describe('ProviderObservationGenerator Retry-After delay', () => {
  async function setup(providerError: Error) {
    const db = new TeamServerPoolFixture();
    const { outbox } = await new IngestEventsService({ pool: db.pool, resolveEventQueue: () => null }).ingestOne({
      id: 'rate-limit-event',
      teamId: 'team-a',
      projectId: 'project-a',
      serverSessionId: 'session-a',
      sourceAdapter: 'hooks',
      sourceEventId: 'rate-limit-source',
      eventType: 'tool_use',
      occurredAt: new Date(),
      payload: { tool: 'Read', result: 'A durable provider job' },
    });
    if (!outbox) throw new Error('Missing fixture outbox');

    const transitions: string[] = [];
    const queue = {
      name: 'generate-event',
      opts: {},
      keys: {},
      toKey: (type: string) => type,
      trace: async (_kind: unknown, _operation: unknown, _name: unknown, callback: () => Promise<unknown>) => callback(),
      backend: {
        moveToFailed: async () => {
          transitions.push('failed');
          return { result: undefined, finishedOn: Date.now() };
        },
        moveToDelayed: async () => { transitions.push('delayed'); },
        retryJob: async () => { transitions.push('waiting'); },
      },
    };
    const job = new Job<ServerGenerationJobPayload>(
      queue as never,
      queue.name,
      outbox.payload as unknown as ServerGenerationJobPayload,
      { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
      'rate-limit-job',
    );
    const delayedBy: Array<{ ms: number; token: string | undefined }> = [];
    job.moveToDelayed = async (timestamp: number, token?: string) => {
      delayedBy.push({ ms: timestamp - Date.now(), token });
    };
    let calls = 0;
    const generator = new ProviderObservationGenerator({
      pool: db.pool,
      provider: {
        providerLabel: 'gemini',
        generate: async () => {
          calls += 1;
          throw providerError;
        },
      },
    });
    return {
      db,
      job,
      generator,
      delayedBy,
      transitions,
      getCalls: () => calls,
      row: () => db.rows('observation_generation_jobs')[0]!,
    };
  }

  it('delays a rate-limited job by the wait the provider asked for', async () => {
    const rateLimit = new ServerClassifiedProviderError('Gemini rate limit (429)', {
      kind: 'rate_limit',
      cause: null,
      retryAfterMs: 34_000,
    });
    const ctx = await setup(rateLimit);
    const rejection = await ctx.generator.process(ctx.job, 'worker-token').then(() => null, (error: unknown) => error);

    expect(ctx.row().status).toBe('queued');
    expect(ctx.delayedBy.length).toBe(1);
    expect(ctx.delayedBy[0]!.token).toBe('worker-token');
    expect(ctx.delayedBy[0]!.ms).toBeGreaterThan(33_000);
    expect(ctx.delayedBy[0]!.ms).toBeLessThanOrEqual(34_000);
    expect((rejection as Error).name).toBe('DelayedError');
    expect((rejection as Error).message).toContain('Gemini rate limit (429)');
  });

  it('caps the wait it takes from a rate limit', async () => {
    const rateLimit = new ServerClassifiedProviderError('openrouter rate limit (429)', {
      kind: 'rate_limit',
      cause: null,
      retryAfterMs: 3_600_000,
    });
    const ctx = await setup(rateLimit);
    await ctx.generator.process(ctx.job, 'worker-token').then(() => null, (error: unknown) => error);

    expect(ctx.row().status).toBe('queued');
    expect(ctx.delayedBy.length).toBe(1);
    expect(ctx.delayedBy[0]!.ms).toBeGreaterThan(59_000);
    expect(ctx.delayedBy[0]!.ms).toBeLessThanOrEqual(60_000);
  });

  it('stops delaying a rate-limited job once the row has used its attempts', async () => {
    const rateLimit = new ServerClassifiedProviderError('Gemini rate limit (429)', {
      kind: 'rate_limit',
      cause: null,
      retryAfterMs: 34_000,
    });
    const ctx = await setup(rateLimit);
    const maxAttempts = Number(ctx.row().max_attempts);
    expect(maxAttempts).toBe(3);

    const deliveries: Array<{ error: string; status: unknown; attempts: unknown; delays: number }> = [];
    let lastRejection: unknown = null;
    for (let delivery = 1; delivery <= maxAttempts; delivery++) {
      lastRejection = await ctx.generator.process(ctx.job, 'worker-token').then(() => null, (error: unknown) => error);
      const row = ctx.row();
      deliveries.push({
        error: (lastRejection as Error).name,
        status: row.status,
        attempts: row.attempts,
        delays: ctx.delayedBy.length,
      });
    }

    expect(deliveries).toEqual([
      { error: 'DelayedError', status: 'queued', attempts: 1, delays: 1 },
      { error: 'DelayedError', status: 'queued', attempts: 2, delays: 2 },
      { error: 'UnrecoverableError', status: 'failed', attempts: 3, delays: 2 },
    ]);
    expect(lastRejection).toBe(rateLimit);
    expect(ctx.getCalls()).toBe(3);
    await ctx.job.moveToFailed(lastRejection as Error, 'worker-token');
    expect(ctx.transitions).toEqual(['failed']);
  });

  it('does not delay a job whose error is not retried', async () => {
    const quota = new ServerClassifiedProviderError('Gemini quota exhausted (status 429)', {
      kind: 'quota_exhausted',
      cause: null,
      retryAfterMs: 11_000,
    });
    const ctx = await setup(quota);
    const rejection = await ctx.generator.process(ctx.job, 'worker-token').then(() => null, (error: unknown) => error);

    expect(rejection).toBe(quota);
    expect(ctx.row().status).toBe('failed');
    expect(ctx.delayedBy).toEqual([]);
  });

  it('persists the capped provider retry deadline in Postgres next_attempt_at', async () => {
    const rateLimit = new ServerClassifiedProviderError('Gemini rate limit (429)', {
      kind: 'rate_limit',
      cause: null,
      retryAfterMs: 34_000,
    });
    const ctx = await setup(rateLimit);
    const before = Date.now();
    await ctx.generator.process(ctx.job, 'worker-token').then(() => null, (error: unknown) => error);

    const nextAttemptAt = ctx.row().next_attempt_at as Date | string | null;
    expect(nextAttemptAt).not.toBeNull();
    const delayMs = new Date(nextAttemptAt!).getTime() - before;
    expect(delayMs).toBeGreaterThan(33_000);
    expect(delayMs).toBeLessThanOrEqual(35_000);
  });
});
