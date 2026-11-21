import { expect, test } from 'bun:test';
import type { ServerGenerationContext } from '../../../src/server/generation/providers/shared/types.js';
import { OpenRouterObservationProvider } from '../../../src/server/generation/providers/OpenRouterObservationProvider.js';

function makeContext(overrides: Partial<{ payload: unknown; serverSessionId: string | null; sourceType: 'agent_event' | 'session_summary' }> = {}): ServerGenerationContext {
  return {
    job: {
      id: 'job-1',
      projectId: 'proj-1',
      teamId: 'team-1',
      agentEventId: 'evt-1',
      sourceType: overrides.sourceType ?? 'agent_event',
      sourceId: 'evt-1',
      serverSessionId: overrides.serverSessionId ?? null,
      jobType: 'observation_generate_for_event',
      status: 'processing',
      idempotencyKey: 'k',
      bullmqJobId: null,
      attempts: 1,
      maxAttempts: 3,
      nextAttemptAtEpoch: null,
      lockedAtEpoch: null,
      lockedBy: null,
      completedAtEpoch: null,
      failedAtEpoch: null,
      cancelledAtEpoch: null,
      lastError: null,
      payload: {},
      createdAtEpoch: 0,
      updatedAtEpoch: 0,
    },
    events: [
      {
        id: 'evt-1',
        projectId: 'proj-1',
        teamId: 'team-1',
        serverSessionId: overrides.serverSessionId ?? null,
        sourceAdapter: 'api',
        sourceEventId: null,
        idempotencyKey: 'k',
        eventType: 'tool_use',
        payload: overrides.payload ?? { tool: 'bash', input: 'ls' },
        metadata: {},
        occurredAtEpoch: 0,
        receivedAtEpoch: 0,
        createdAtEpoch: 0,
      },
    ],
    project: {
      projectId: 'proj-1',
      teamId: 'team-1',
      serverSessionId: overrides.serverSessionId ?? null,
      projectName: 'demo',
    },
  };
}

test('does not buy a third request after an ambiguous earlier attempt', async () => {
  let requests = 0;
  const provider = new OpenRouterObservationProvider({
    apiKey: 'fixture', model: 'fixture-model', baseUrl: 'https://gateway.example/v1',
    fetchImpl: (async () => {
      requests++;
      if (requests === 1) return new Response('upstream unavailable', { status: 503 });
      return Response.json({ choices: [{ message: { content: requests === 2 ? '' : '<skip_summary />' }, finish_reason: requests === 2 ? 'length' : 'stop' }], usage: { total_tokens: 40 } });
    }) as typeof fetch,
  });
  await expect(provider.generate(makeContext())).rejects.toMatchObject({ kind: 'transient' });
  const context = makeContext();
  context.job.attempts = 2;
  const result = await provider.generate(context);
  expect(requests).toBe(2);
  expect(result.rawText).toBe('');
  expect(result.tokensUsed).toBe(40);
});
