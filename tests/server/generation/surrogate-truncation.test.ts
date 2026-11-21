import { expect, test } from 'bun:test';
import type { ServerGenerationContext } from '../../../src/server/generation/providers/shared/types.js';
import { buildServerGenerationPrompt } from '../../../src/server/generation/providers/shared/prompt-builder.js';
import { ServerClient } from '../../../src/services/hooks/server-client.js';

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

const unpaired = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

for (const objectPayload of [false, true]) {
  test(`preserves Unicode when truncating ${objectPayload ? 'object' : 'string'} event evidence`, () => {
    const prefixLength = objectPayload ? '{"text":"'.length : 0;
    const text = 'a'.repeat(16 * 1024 - prefixLength - 1) + '😀tail';
    const payload = objectPayload ? { text } : text;
    const { prompt } = buildServerGenerationPrompt(makeContext({ payload }));
    expect(prompt).toContain('[...truncated]');
    expect(unpaired.test(prompt)).toBe(false);
    expect(prompt).not.toContain('tail');
  });
}

test('preserves Unicode when shortening server error details', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('a'.repeat(199) + '😀tail', { status: 500 })) as typeof fetch;
  try {
    const client = new ServerClient({ serverBaseUrl: 'https://memory.example', apiKey: 'fixture' });
    const error = await client.searchObservations({ projectId: 'project', query: 'deployment' }).catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('…');
    expect(unpaired.test(error.message)).toBe(false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
