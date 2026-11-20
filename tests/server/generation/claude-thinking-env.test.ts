import { expect, test } from 'bun:test';
import type { ServerGenerationContext } from '../../../src/server/generation/providers/shared/types.js';
import { instantiateServerGenerationProvider } from '../../../src/server/runtime/create-server-service.js';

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

for (const [setting, expected] of [[undefined, { type: 'disabled' }], ['adaptive', { type: 'adaptive' }], ['enabled:2048', { type: 'enabled', budget_tokens: 2048 }], ['enabled:2', { type: 'enabled', budget_tokens: 1024 }], ['omit', undefined], ['invalid', { type: 'disabled' }]] as const) {
  test(`applies the configured server thinking policy ${setting}`, async () => {
    const keys = ['ANTHROPIC_API_KEY', 'MEMINDEX_OBSERVER_THINKING', 'MEMINDEX_SERVER_MODEL', 'MEMINDEX_SERVER_MAX_OUTPUT_TOKENS'] as const;
    const saved = keys.map(key => process.env[key]);
    const originalFetch = globalThis.fetch;
    let body: Record<string, unknown> = {};
    try {
      process.env.ANTHROPIC_API_KEY = 'fixture';
      process.env.MEMINDEX_SERVER_MODEL = 'fixture-model';
      process.env.MEMINDEX_SERVER_MAX_OUTPUT_TOKENS = '4096';
      if (setting === undefined) delete process.env.MEMINDEX_OBSERVER_THINKING;
      else process.env.MEMINDEX_OBSERVER_THINKING = setting;
      globalThis.fetch = (async (_url, options) => {
        body = JSON.parse(String(options?.body));
        return Response.json({ content: [{ type: 'text', text: '<skip_summary />' }] });
      }) as typeof fetch;
      const provider = await instantiateServerGenerationProvider('claude');
      await provider!.generate(makeContext());
      expect(body.thinking).toEqual(expected);
      expect(body.max_tokens).toBe(setting === 'enabled:2048' ? 6144 : setting === 'enabled:2' ? 5120 : 4096);
    } finally {
      globalThis.fetch = originalFetch;
      keys.forEach((key, i) => {
        if (saved[i] === undefined) delete process.env[key];
        else process.env[key] = saved[i];
      });
    }
  });
}
