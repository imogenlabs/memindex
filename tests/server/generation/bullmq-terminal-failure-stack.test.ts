// SPDX-License-Identifier: Apache-2.0

import { beforeAll, expect, test } from 'bun:test';
import { Job } from 'bullmq';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { ProviderObservationGenerator } from '../../../src/server/generation/ProviderObservationGenerator.js';
import { IngestEventsService } from '../../../src/server/services/IngestEventsService.js';
import type { ServerGenerationJobPayload } from '../../../src/server/jobs/types.js';
import { TeamServerPoolFixture } from './team-server-pool-fixture.js';

beforeAll(() => { ModeManager.getInstance().loadMode('code'); });

function readOnlyNameErrorWithStack(): Error {
  const error = new Error('Provider rejected the request');
  error.stack = 'ProviderError: Provider rejected the request\n    at providerFrame (provider.ts:1:1)';
  Object.defineProperty(error, 'name', { value: 'ProviderError', writable: false, configurable: false });
  return error;
}


{
  const providerFailure = readOnlyNameErrorWithStack();
  test('a wrapped terminal provider error keeps the provider stack for the failed job', async () => {
    const db = new TeamServerPoolFixture();
    const { outbox } = await new IngestEventsService({ pool: db.pool, resolveEventQueue: () => null }).ingestOne({
      id: 'terminal-event', teamId: 'team-a', projectId: 'project-a', serverSessionId: 'session-a',
      sourceAdapter: 'hooks', sourceEventId: 'terminal-source', eventType: 'tool_use',
      occurredAt: new Date(), payload: { tool: 'Read', result: 'A durable provider job' },
    });
    if (!outbox) throw new Error('Missing fixture outbox');

    // Keep BullMQ's real failure/retry logic; only replace the storage boundary.
    const transitions: string[] = [];
    const queue = {
      name: 'generate-event', opts: {}, keys: {}, toKey: (type: string) => type,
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
    const job = new Job<ServerGenerationJobPayload>(queue as never, queue.name,
      outbox.payload as unknown as ServerGenerationJobPayload,
      { attempts: 3, backoff: { type: 'exponential', delay: 5000 } }, 'terminal-job');
    const generator = new ProviderObservationGenerator({ pool: db.pool, provider: {
      providerLabel: 'openrouter', generate: async () => { throw providerFailure; },
    } });

    const rejection = await generator.process(job).then(() => null, (error: unknown) => error);
    expect(rejection).toBeInstanceOf(Error);
    const failure = rejection as Error;
    expect(failure.message).toBe('Provider rejected the request');
    expect((failure as Error & { cause?: unknown }).cause ?? failure).toBe(providerFailure);
    expect(db.rows('observation_generation_jobs')[0]!.status).toBe('failed');

    await job.moveToFailed(failure, 'worker-token');
    expect(job.failedReason).toBe('Provider rejected the request');
    expect(job.attemptsMade).toBe(1);
    expect(job.opts.attempts).toBe(3);
    expect(transitions).toEqual(['failed']);
    expect(failure.stack).toContain('providerFrame');
    expect(job.stacktrace.join('\n')).toContain('providerFrame');
  });
}
