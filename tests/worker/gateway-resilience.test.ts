import { readFileSync } from 'fs';
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { OpenAICompatProvider } from '../../src/services/worker/OpenAICompatProvider.js';
import { OpenRouterProvider } from '../../src/services/worker/OpenRouterProvider.js';
import { isReasoningFieldRefusal, resetReasoningEndpointMemoryForTests } from '../../src/services/worker/gateway-compat.js';
import { readObserverHealth, recordObserverSuccess } from '../../src/shared/observer-health.js';
import { resolveOpenAICompatPreset } from '../../src/shared/openai-compat-presets.js';
import { logger } from '../../src/utils/logger.js';
import type { ConversationMessage } from '../../src/services/worker-types.js';

const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`../fixtures/gateway-replies/${name}`, import.meta.url), 'utf-8'));

const reply = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const sentBodies = (fetchSpy: { mock: { calls: unknown[][] } }): Array<Record<string, any>> =>
  fetchSpy.mock.calls.map(call => JSON.parse(String((call[1] as RequestInit).body)));

const HISTORY: ConversationMessage[] = [{ role: 'user', content: 'observe this' }];

const OPENROUTER_CONFIG = {
  apiKey: 'fixture-not-a-secret',
  model: 'vendor/reasoner',
  fallbackModels: [],
  apiUrl: 'https://openrouter.ai/api/v1/chat/completions',
};

const COMPAT_CONFIG = {
  apiKey: 'fixture-not-a-secret',
  apiKeys: ['fixture-not-a-secret'],
  model: 'fixture/model',
  apiUrl: 'https://compat.example.test/v1/chat/completions',
  preset: resolveOpenAICompatPreset('custom'),
  requiresApiKey: true,
};

type QueryOf = { query(h: ConversationMessage[], c: unknown): Promise<{ content: string; finishReason?: string }> };
const openRouter = (config: Record<string, unknown> = {}) =>
  (new OpenRouterProvider({} as never, {} as never) as unknown as QueryOf).query(HISTORY, { ...OPENROUTER_CONFIG, ...config });
const compat = () =>
  (new OpenAICompatProvider({} as never, {} as never) as unknown as QueryOf).query(HISTORY, COMPAT_CONFIG);

let spies: Array<{ mockRestore(): void }> = [];

beforeEach(() => {
  resetReasoningEndpointMemoryForTests();
  spies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  resetReasoningEndpointMemoryForTests();
  recordObserverSuccess();
});

describe('reasoning is off by default', () => {
  it('OpenRouter is told not to reason', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);
    await openRouter();
    expect(sentBodies(fetchSpy)[0].reasoning).toEqual({ enabled: false });
  });

  it('an OpenAI-compatible gateway gets reasoning_effort none', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);
    await compat();
    expect(sentBodies(fetchSpy)[0].reasoning_effort).toBe('none');
  });
});

describe('a gateway that rejects the reasoning setting', () => {
  it('recognizes a reasoning field that cannot be represented', () => {
    expect(isReasoningFieldRefusal(400, 'reasoning: cannot be represented by openai-responses; use scoped provider_options when the destination has an equivalent option')).toBe(true);
  });

  it('retries without reasoning when the gateway cannot represent the field', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ error: { message: 'reasoning: cannot be represented by openai-responses; use scoped provider_options when the destination has an equivalent option' } }, 400))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);

    const result = await openRouter();
    expect(result.content).toContain('<observation>');
    const [first, second] = sentBodies(fetchSpy);
    expect(first.reasoning).toEqual({ enabled: false });
    expect('reasoning' in second).toBe(false);
    expect(second.messages).toEqual(first.messages);

    await openRouter();
    expect('reasoning' in sentBodies(fetchSpy)[2]).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['openai-unsupported-reasoning-effort.json'],
    ['gateway-unknown-thinking-field.json'],
  ])('is asked again without it (%s), and remembered', async name => {
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(fixture(name), 400))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);

    const result = await compat();
    expect(result.content).toContain('<observation>');
    const [first, second] = sentBodies(fetchSpy);
    expect(first.reasoning_effort).toBe('none');
    expect(second.reasoning_effort).toBeUndefined();
    expect(second.messages).toEqual(first.messages);

    await compat();
    expect(sentBodies(fetchSpy)[2].reasoning_effort).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('OpenRouter drops reasoning when an endpoint says it is mandatory', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(fixture('openrouter-mandatory-reasoning.json'), 400))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);

    const result = await openRouter();
    expect(result.content).toContain('<observation>');
    const [first, second] = sentBodies(fetchSpy);
    expect(first.reasoning).toEqual({ enabled: false });
    expect('reasoning' in second).toBe(false);
  });

  it('does not treat an unrelated bad request as a reasoning problem', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply({ error: { message: 'model not found' } }, 400));
    spies.push(fetchSpy);
    await expect(compat()).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('a reply cut off at the output limit', () => {
  it('is asked for once more, with reasoning forced off, and the finished reply is used', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(fixture('cut-off-while-reasoning.json')))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);

    const result = await openRouter({ reasoningEffort: 'high' });
    expect(result.content).toContain('<observation>');
    expect(result.finishReason).toBe('stop');
    const [first, second] = sentBodies(fetchSpy);
    expect(first.reasoning).toEqual({ max_tokens: 16384 });
    expect(second.reasoning).toEqual({ enabled: false });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps reasoning off on a custom gateway too, even past an extra body that turned it on', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(fixture('cut-off-while-reasoning.json')))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);

    await openRouter({ apiUrl: 'https://gw.example.test/v1/chat/completions', extraBody: { reasoning_effort: 'high', provider: { sort: 'price' } } });
    const [first, second] = sentBodies(fetchSpy);
    expect(first.reasoning_effort).toBe('high');
    expect(second.reasoning_effort).toBe('none');
    expect(second.provider).toEqual({ sort: 'price' });
  });

  it('does not throw away a usable first reply for an empty second one', async () => {
    const partial = { choices: [{ message: { content: '<observation>half' }, finish_reason: 'length' }] };
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(partial))
      .mockResolvedValueOnce(reply({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] }));
    spies.push(fetchSpy);

    expect((await compat()).content).toBe('<observation>half');
  });

  it('is asked only once, even if the second reply is cut off too', async () => {
    const cut = fixture('cut-off-while-reasoning.json');
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(cut))
      .mockResolvedValueOnce(reply(cut))
      .mockResolvedValueOnce(reply(cut));
    spies.push(fetchSpy);

    const result = await compat();
    expect(result.finishReason).toBe('length');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps the first reply when the second attempt fails', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ ...fixture('cut-off-while-reasoning.json'), choices: [{ message: { content: '<observation>half' }, finish_reason: 'length' }] }))
      .mockResolvedValueOnce(reply({ error: { message: 'bad gateway' } }, 502));
    spies.push(fetchSpy);

    const result = await compat();
    expect(result.content).toBe('<observation>half');
  });

  it('does not ask again when the model finished on its own', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);
    await openRouter();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('a model that refuses', () => {
  it.each([
    ['model-refusal.json', "I'm sorry, but I can't help with that request."],
    ['content-filter.json', 'content filter'],
  ])('is reported as a refusal, not as an empty reply (%s)', async (name, words) => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply(fixture(name)));
    spies.push(fetchSpy);

    const result = await openRouter();
    expect(result.content).toBe('');
    const health = readObserverHealth();
    expect(health?.lastErrorCode).toBe('model_refusal');
    expect(health?.lastErrorMessage).toContain('refused');
    expect(health?.lastErrorMessage).toContain(words);
  });

  it('an OpenAI-compatible gateway reports it the same way', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply(fixture('model-refusal.json')));
    spies.push(fetchSpy);
    expect((await compat()).content).toBe('');
    expect(readObserverHealth()?.lastErrorCode).toBe('model_refusal');
  });
});

describe('presets that expect a plain body', () => {
  it.each(['minimax', 'minimax-cn', 'iflytek'])('%s is sent no reasoning field', async id => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);
    await (new OpenAICompatProvider({} as never, {} as never) as unknown as QueryOf)
      .query(HISTORY, { ...COMPAT_CONFIG, preset: resolveOpenAICompatPreset(id) });
    expect('reasoning_effort' in sentBodies(fetchSpy)[0]).toBe(false);
  });
});

describe('reasoning refusal boundaries', () => {
  it('recognizes a refusal phrased as effort not supporting none', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ error: { message: 'Reasoning effort does not support none.', code: 400 } }, 400))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);
    const result = await openRouter();
    expect(result.content).toContain('<observation>');
    expect('reasoning' in sentBodies(fetchSpy)[1]).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('does not resend a mandatory-reasoning refusal when reasoning was already enabled', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply(fixture('openrouter-mandatory-reasoning.json'), 400));
    spies.push(fetchSpy);
    await expect(openRouter({ reasoningEffort: 'low' })).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('does not resend a reasoning refusal after streamed output starts', async () => {
    const frames = [
      { choices: [{ delta: { reasoning: 'billed reasoning' } }] },
      { error: { code: 400, message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' } },
    ];
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''),
      { headers: { 'Content-Type': 'text/event-stream' } },
    ));
    spies.push(fetchSpy);
    const error = await openRouter().catch((caught: unknown) => caught);
    expect((error as { paidSendOutcome?: string }).paidSendOutcome).toBe('output_failure');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('reasoning endpoint memory', () => {
  it('does not remember a mandatory-reasoning refusal as an unknown field', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(fixture('openrouter-mandatory-reasoning.json'), 400))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')))
      .mockResolvedValueOnce(reply(fixture('finished-after-retry.json')));
    spies.push(fetchSpy);
    await openRouter();
    await openRouter({ reasoningEffort: 'low' });
    expect(sentBodies(fetchSpy)[2].reasoning).toEqual({ max_tokens: 1024 });
  });

  it('leaves an invalid reasoning effort refusal in place', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(reply({ error: {
      message: 'Invalid reasoning effort: low. Supported values are medium and high.', code: 400,
    } }, 400));
    spies.push(fetchSpy);
    await expect(openRouter({ reasoningEffort: 'low' })).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
