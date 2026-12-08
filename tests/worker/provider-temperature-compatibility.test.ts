import { expect, spyOn, test } from 'bun:test';
import { sendChatCompletion } from '../../src/services/worker/streamed-chat-completion.js';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';

test('an explicit temperature refusal retries without temperature and remembers the endpoint and model', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body)); bodies.push(body);
    if ('temperature' in body) return new Response('temperature is not supported', { status: 400 });
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'accepted' } }] });
  });
  try {
    const request = { url: 'https://temperature-fixture.example/chat/completions', headers: {},
      body: { model: 'fixed-sampling-fixture', temperature: 0.3, messages: [] }, maxOutputTokens: 100,
      signal: new AbortController().signal, liveness: null, label: 'fixture',
      classify: ({ bodyText }: { bodyText?: string }) => new ClassifiedProviderError(bodyText ?? 'refused', { kind: 'unrecoverable', cause: null }),
    };
    expect((await sendChatCompletion(request)).body.choices).toEqual([{ message: { role: 'assistant', content: 'accepted' } }]);
    expect(bodies).toHaveLength(2);
    expect(bodies[0].temperature).toBe(0.3);
    expect(bodies[1].temperature).toBeUndefined();
    await sendChatCompletion(request);
    expect(bodies).toHaveLength(3);
    expect(bodies[2].temperature).toBeUndefined();
  } finally { fetchSpy.mockRestore(); }
});
