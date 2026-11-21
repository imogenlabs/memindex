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

for (const usage of [{ prompt_tokens: 17, completion_tokens: 23 }, { prompt_tokens: 17 }, { completion_tokens: 23 }]) {
  test(`counts compatible split usage ${JSON.stringify(usage)}`, async () => {
    const provider = new OpenRouterObservationProvider({
      apiKey: 'fixture', model: 'fixture-model',
      fetchImpl: (async () => Response.json({
        choices: [{ message: { content: '<skip_summary />' } }], usage,
      })) as typeof fetch,
    });
    const result = await provider.generate(makeContext());
    expect(result.tokensUsed).toBe((usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0));
    expect(result.usage?.promptTokens).toBe(usage.prompt_tokens);
    expect(result.usage?.completionTokens).toBe(usage.completion_tokens);
  });
}
