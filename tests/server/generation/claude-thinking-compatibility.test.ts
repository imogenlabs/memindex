import { expect, test } from 'bun:test';
import type { ServerGenerationContext } from '../../../src/server/generation/providers/shared/types.js';
import { ClaudeObservationProvider } from '../../../src/server/generation/providers/ClaudeObservationProvider.js';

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

for (const thinking of ['omit', { type: 'disabled' }, { type: 'adaptive' }, { type: 'enabled', budgetTokens: 2048 }] as const) {
  test(`builds a supported Claude request with ${JSON.stringify(thinking)}`, async () => {
    let body: Record<string, unknown> = {};
    const provider = new ClaudeObservationProvider({
      apiKey: 'fixture', model: 'claude-haiku-5-5', maxOutputTokens: 4096, thinking,
      fetchImpl: (async (_url, options) => {
        body = JSON.parse(String(options?.body));
        return Response.json({ content: [{ type: 'text', text: '<skip_summary />' }] });
      }) as typeof fetch,
    });
    await provider.generate(makeContext());
    expect(body).not.toHaveProperty('temperature');
    expect(body.max_tokens).toBe(typeof thinking === 'object' && thinking.type === 'enabled' ? 6144 : 4096);
    expect(body.thinking).toEqual(thinking === 'omit' ? undefined
      : thinking.type === 'enabled' ? { type: 'enabled', budget_tokens: 2048 } : thinking);
  });
}
