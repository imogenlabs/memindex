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

const answer = '<observation><type>discovery</type><title>Kept answer</title></observation>';

test('retries an empty length-limited gateway answer once and keeps both calls usage', async () => {
  const bodies: Record<string, unknown>[] = [];
  const provider = new OpenRouterObservationProvider({
    apiKey: 'fixture', model: 'fixture-model', baseUrl: 'https://gateway.example/v1',
    extraBody: { reasoning: { effort: 'low' } },
    fetchImpl: (async (_url, options) => {
      bodies.push(JSON.parse(String(options?.body)));
      return Response.json({
        id: `generation-${bodies.length}`,
        choices: [{ message: { content: bodies.length === 1 ? '' : answer }, finish_reason: bodies.length === 1 ? 'length' : 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 20, cost: 0.02 },
      });
    }) as typeof fetch,
  });
  const result = await provider.generate(makeContext());
  expect(bodies).toHaveLength(2);
  expect(bodies[0]!.reasoning).toEqual({ effort: 'low' });
  expect(bodies[1]!.reasoning).toEqual({ enabled: false });
  expect(result.rawText).toBe(answer);
  expect(result.tokensUsed).toBe(60);
  expect(result.usage).toMatchObject({ costUsd: 0.04, promptTokens: 20, completionTokens: 40 });
});

test('disables default reasoning only for official OpenRouter requests', async () => {
  let body: Record<string, unknown> = {};
  const provider = new OpenRouterObservationProvider({
    apiKey: 'fixture', model: 'fixture-model',
    fetchImpl: (async (_url, options) => {
      body = JSON.parse(String(options?.body));
      return Response.json({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] });
    }) as typeof fetch,
  });
  await provider.generate(makeContext());
  expect(body.reasoning).toEqual({ enabled: false });
});

for (const [finishReason, extraBody] of [['stop', {}], ['length', { reasoning: { enabled: false } }]] as const) {
  test(`does not repeat empty ${finishReason} replies when no correction is possible`, async () => {
    let requests = 0;
    const provider = new OpenRouterObservationProvider({
      apiKey: 'fixture', model: 'fixture-model', baseUrl: 'https://gateway.example/v1', extraBody,
      fetchImpl: (async () => {
        requests++;
        return Response.json({ choices: [{ message: { content: '' }, finish_reason: finishReason }] });
      }) as typeof fetch,
    });
    const result = await provider.generate(makeContext());
    expect(requests).toBe(1);
    expect(result.rawText).toBe('');
  });
}
