import { describe, it, expect } from 'bun:test';
import {
  ClassifiedProviderError,
  isClassified,
  describeProviderError,
} from '../../src/services/worker/provider-errors.js';
import { classifyClaudeError } from '../../src/services/worker/ClaudeProvider.js';
import {
  categorizeGeminiBadRequest,
  classifyGeminiError,
} from '../../src/services/worker/GeminiProvider.js';
import { classifyOpenRouterError } from '../../src/services/worker/OpenRouterProvider.js';

describe('classifyGeminiError', () => {
  for (const [category, bodyText] of [
    ['role_sequence', 'Please ensure that multiturn requests alternate between user and model.'],
    ['context_limit', 'Request contains 120000 tokens which exceeds the maximum token limit.'],
    ['model_unsupported', 'Model gemini-example is not supported for generateContent.'],
    ['api_key', 'API_KEY_INVALID: API key not valid.'],
    ['unknown_bad_request', 'Invalid JSON payload received. Unknown name "foo".'],
  ] as const) {
    it(`categorizes Gemini 400 bad request body as ${category}`, () => {
      expect(categorizeGeminiBadRequest(bodyText)).toBe(category);
    });
  }

  it('classifies 429 with no Retry-After as rate_limit with no retryAfterMs', () => {
    const headers = new Headers();
    const cause = new Error('Gemini API error: 429 - quota');
    const err = classifyGeminiError({
      status: 429,
      bodyText: 'Too Many Requests',
      headers,
      cause,
    });
    expect(isClassified(err)).toBe(true);
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBeUndefined();
    expect(err.cause).toBeInstanceOf(Error);
    expect((err.cause as Error).message).toContain('status 429');
    expect((err.cause as Error).message).not.toContain('quota');
  });

  it('classifies 429 with Retry-After: 5 as rate_limit with retryAfterMs=5000', () => {
    const headers = new Headers({ 'Retry-After': '5' });
    const err = classifyGeminiError({
      status: 429,
      bodyText: '',
      headers,
      cause: new Error('rate limited'),
    });
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBe(5000);
  });

  const quotaFailure = (...quotaIds: string[]) => JSON.stringify({
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: 'You exceeded your current quota, please check your plan and billing details.',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: quotaIds.map((quotaId) => ({ quotaId })),
        },
        {
          '@type': 'type.googleapis.com/google.rpc.RetryInfo',
          retryDelay: '6s',
        },
      ],
    },
  });

  it('classifies a 429 naming only a per-minute window as rate_limit', () => {
    const err = classifyGeminiError({
      status: 429,
      bodyText: quotaFailure('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'),
      cause: new Error('rate limited'),
    });
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBe(6000);
  });

  it('classifies a 429 naming a per-day window as quota_exhausted', () => {
    const err = classifyGeminiError({
      status: 429,
      bodyText: quotaFailure(
        'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
        'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
      ),
      cause: new Error('quota spent'),
    });
    expect(err.kind).toBe('quota_exhausted');
  });

  it('treats a 429 it cannot place as a throttle, not a spent allowance', () => {
    const err = classifyGeminiError({
      status: 429,
      bodyText: 'RESOURCE_EXHAUSTED',
      cause: new Error('resource exhausted'),
    });
    expect(err.kind).toBe('rate_limit');
  });

  it('keeps a non-JSON 429 a throttle even when its text says "quota exceeded"', () => {
    const err = classifyGeminiError({
      status: 429,
      bodyText: 'RESOURCE_EXHAUSTED: quota exceeded for metric',
      headers: new Headers(),
      cause: new Error('429'),
    });
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBeUndefined();
  });

  for (const window of ['PerWeek', 'PerMonth']) {
    it(`classifies a 429 naming a ${window} window as quota_exhausted`, () => {
      const err = classifyGeminiError({
        status: 429,
        bodyText: quotaFailure(`GenerateRequests${window}PerProjectPerModel`),
        cause: new Error('quota spent'),
      });
      expect(err.kind).toBe('quota_exhausted');
    });
  }

  it('lets a Retry-After header win over the body RetryInfo', () => {
    const err = classifyGeminiError({
      status: 429,
      bodyText: quotaFailure('GenerateRequestsPerMinutePerProjectPerModel'),
      headers: new Headers({ 'Retry-After': '60' }),
      cause: new Error('429'),
    });
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBe(60_000);
  });

  it('falls back to the Retry-After header when the body has no RetryInfo', () => {
    const err = classifyGeminiError({
      status: 429,
      bodyText: JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }] },
      ] } }),
      headers: new Headers({ 'Retry-After': '12' }),
      cause: new Error('429'),
    });
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBe(12_000);
  });

  it('classifies 500 with body containing "quota exceeded" as quota_exhausted', () => {
    const err = classifyGeminiError({
      status: 500,
      bodyText: 'Internal: quota exceeded for model',
      cause: new Error('500 - quota exceeded'),
    });
    expect(err.kind).toBe('quota_exhausted');
    expect(err.retryAfterMs).toBeUndefined();
  });

  it('classifies 401 with "API key not valid" body as auth_invalid', () => {
    const err = classifyGeminiError({
      status: 401,
      bodyText: 'API key not valid. Please pass a valid API key.',
      cause: new Error('401'),
    });
    expect(err.kind).toBe('auth_invalid');
  });

  it('classifies 403 PERMISSION_DENIED as auth_invalid', () => {
    const err = classifyGeminiError({
      status: 403,
      bodyText: 'PERMISSION_DENIED',
      cause: new Error('403'),
    });
    expect(err.kind).toBe('auth_invalid');
  });

  it('classifies 503 as transient', () => {
    const err = classifyGeminiError({
      status: 503,
      bodyText: 'service unavailable',
      cause: new Error('503'),
    });
    expect(err.kind).toBe('transient');
  });

  it('classifies network error (no status) as transient', () => {
    const cause = new Error('fetch failed: ECONNREFUSED');
    const err = classifyGeminiError({ cause });
    expect(err.kind).toBe('transient');
    expect(err.cause).toBe(cause);
  });

  it('classifies 400 as unrecoverable with a stable category message', () => {
    const rawBody = 'Please ensure that multiturn requests alternate between user and model. RAW_PROVIDER_BODY';
    const cause = new Error(`400 - ${rawBody}`);
    const err = classifyGeminiError({
      status: 400,
      bodyText: rawBody,
      cause,
    });
    expect(err.kind).toBe('unrecoverable');
    expect(err.message).toBe('Gemini bad request: role_sequence');
    expect(err.message).not.toContain('RAW_PROVIDER_BODY');
    expect(err.cause).toBeInstanceOf(Error);
    expect((err.cause as Error).message).toContain('status 400');
    expect((err.cause as Error).message).not.toContain('RAW_PROVIDER_BODY');
  });

  it('redacts non-400 fallback response bodies from message and cause', () => {
    const rawBody = 'RAW_PROVIDER_BODY with credential sk-secret';
    const err = classifyGeminiError({
      status: 418,
      bodyText: rawBody,
      cause: new Error(`Gemini API error: 418 - ${rawBody}`),
      requestId: 'gemini-request-1',
    });
    expect(err.kind).toBe('unrecoverable');
    expect(err.message).toBe('Gemini API error (status 418)');
    expect(err.message).not.toContain(rawBody);
    expect(err.cause).toBeInstanceOf(Error);
    expect((err.cause as Error).message).toContain('status 418');
    expect((err.cause as Error).message).toContain('gemini-request-1');
    expect((err.cause as Error).message).not.toContain(rawBody);
  });
});

describe('classifyOpenRouterError', () => {
  it('classifies 429 with no Retry-After as rate_limit with no retryAfterMs', () => {
    const headers = new Headers();
    const err = classifyOpenRouterError({
      status: 429,
      bodyText: 'rate limit exceeded',
      headers,
      cause: new Error('429'),
    });
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBeUndefined();
  });

  it('classifies 429 with Retry-After: 10 as rate_limit with retryAfterMs=10000', () => {
    const headers = new Headers({ 'retry-after': '10' });
    const err = classifyOpenRouterError({
      status: 429,
      bodyText: '',
      headers,
      cause: new Error('429'),
    });
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBe(10_000);
  });

  it('classifies the free-models-per-day 429 as quota_exhausted', () => {
    const err = classifyOpenRouterError({
      status: 429,
      bodyText: JSON.stringify({ error: {
        message: 'Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day',
        code: 429,
      } }),
      headers: new Headers(),
      cause: new Error('429'),
    });
    expect(err.kind).toBe('quota_exhausted');
  });

  it('keeps the free-models-per-min 429 a rate_limit', () => {
    const err = classifyOpenRouterError({
      status: 429,
      bodyText: JSON.stringify({ error: { message: 'Rate limit exceeded: free-models-per-min.', code: 429 } }),
      headers: new Headers(),
      cause: new Error('429'),
    });
    expect(err.kind).toBe('rate_limit');
  });

  it('classifies 500 with body containing "quota exceeded" as quota_exhausted', () => {
    const err = classifyOpenRouterError({
      status: 500,
      bodyText: 'something quota exceeded',
      cause: new Error('500'),
    });
    expect(err.kind).toBe('quota_exhausted');
  });

  it('classifies "insufficient credits" body as quota_exhausted regardless of status', () => {
    const err = classifyOpenRouterError({
      status: 402,
      bodyText: 'insufficient credits',
      cause: new Error('402'),
    });
    expect(err.kind).toBe('quota_exhausted');
  });

  it('classifies 401 as auth_invalid', () => {
    const err = classifyOpenRouterError({
      status: 401,
      bodyText: 'unauthorized',
      cause: new Error('401'),
    });
    expect(err.kind).toBe('auth_invalid');
  });

  it('classifies a moderation 403 (input flagged) as unrecoverable, not auth_invalid', () => {
    const err = classifyOpenRouterError({
      status: 403,
      bodyText: JSON.stringify({ error: {
        code: 403,
        message: 'openai/gpt-4o-mini requires moderation on OpenAI. Your input was flagged for "harassment".',
        metadata: { reasons: ['harassment'], flagged_input: 'the observed tool output', provider_name: 'OpenAI', model_slug: 'openai/gpt-4o-mini' },
      } }),
      cause: new Error('403'),
    });
    expect(err.kind).toBe('unrecoverable');
    expect(err.message).toContain('Your input was flagged');
  });

  it('keeps a 403 that refuses the key itself as auth_invalid', () => {
    const err = classifyOpenRouterError({
      status: 403,
      bodyText: JSON.stringify({ error: { code: 403, message: 'This API key has been disabled.' } }),
      cause: new Error('403'),
    });
    expect(err.kind).toBe('auth_invalid');
  });

  it('classifies 502 as transient', () => {
    const err = classifyOpenRouterError({
      status: 502,
      bodyText: 'bad gateway',
      cause: new Error('502'),
    });
    expect(err.kind).toBe('transient');
  });

  it('classifies network error (no status) as transient', () => {
    const cause = new Error('ECONNRESET');
    const err = classifyOpenRouterError({ cause });
    expect(err.kind).toBe('transient');
  });

  it('classifies a 200 body-level litellm parse error as an output failure (never retried)', () => {
    const err = classifyOpenRouterError({
      status: 200,
      bodyText: '200 Unable to get json response - Expecting value: line 45 column 1',
      cause: new Error('OpenRouter API error: 200 - Unable to get json response'),
    });
    expect(err.kind).toBe('unrecoverable');
    expect(err.paidSendOutcome).toBe('output_failure');
  });

  it('classifies the litellm error envelope the query path forwards (numeric code, 200) as an output failure', () => {
    const message = 'Unable to get json response - Expecting value: line 45 column 1 (char 44)';
    const err = classifyOpenRouterError({
      status: 200,
      bodyText: JSON.stringify({ error: { code: 200, message } }),
      cause: new Error(`OpenRouter API error: 200 - ${message}`),
      requestId: 'or-req-litellm',
    });
    expect(err.kind).toBe('unrecoverable');
    expect(err.paidSendOutcome).toBe('output_failure');
    expect(err.message).toBe(`OpenRouter upstream output failure (status 200): ${message}`);
    expect(err.requestId).toBe('or-req-litellm');
  });

  // OpenRouter sends a failure after the request was accepted as a 200 whose
  // envelope's numeric `error.code` is the real status.
  it.each([
    [429, 'openai/gpt-6-luna is temporarily rate-limited upstream.', 'rate_limit'],
    [503, 'The system is currently experiencing high demand and cannot process your request.', 'transient'],
    [502, 'Provider returned error', 'transient'],
  ])('classifies a 200 error envelope with code %i by that code', (code, message, kind) => {
    const err = classifyOpenRouterError({
      status: 200,
      bodyText: JSON.stringify({ error: { code, message } }),
      headers: new Headers({ 'retry-after': '7' }),
      cause: new Error(`OpenRouter API error: ${code} - ${message}`),
    });
    expect(err.kind).toBe(kind);
    expect(err.message).toContain(`(status ${code}): ${message}`);
    if (kind === 'rate_limit') expect(err.retryAfterMs).toBe(7_000);
  });

  // The model ran and was billed: a 5xx code must not turn it into a resend.
  it('keeps a litellm output failure in a 200 envelope with a 5xx code an output failure', () => {
    const err = classifyOpenRouterError({
      status: 200,
      bodyText: JSON.stringify({ error: { code: 502, message: 'Unable to get json response - Expecting value: line 1 column 1' } }),
      cause: new Error('x'),
    });
    expect(err.kind).toBe('unrecoverable');
    expect(err.paidSendOutcome).toBe('output_failure');
  });

  it('classifies litellm "expecting value" markers as an output failure regardless of a non-standard status', () => {
    const err = classifyOpenRouterError({
      status: 418,
      bodyText: 'Expecting value: line 1 column 1 (char 0)',
      cause: new Error('418'),
    });
    expect(err.paidSendOutcome).toBe('output_failure');
  });

  it('still classifies a plain 400 bad request as unrecoverable', () => {
    const err = classifyOpenRouterError({
      status: 400,
      bodyText: 'invalid model',
      cause: new Error('400'),
    });
    expect(err.kind).toBe('unrecoverable');
  });

  it.each([
    [404, 'This model has been deprecated. It is recommended to migrate to xiaomi/mimo-v2.5'],
    [400, 'xiaomi/mimo-v2-flash:free is not a valid model ID'],
    [404, 'No endpoints found for xiaomi/mimo-v2-flash:free.'],
  ])('classifies a %i "%s" as model_unavailable with a change-the-model remedy', (status, message) => {
    const err = classifyOpenRouterError({
      status,
      bodyText: JSON.stringify({ error: { message, code: status } }),
      cause: new Error(String(status)),
      requestId: 'req-1',
    });
    expect(err.kind).toBe('unrecoverable');
    expect(err.code).toBe('model_unavailable');
    expect(err.message).toBe(`OpenRouter model unavailable (status ${status}): ${message}`);
    expect(err.action).toContain('MEMINDEX_OPENROUTER_MODEL');
    expect(err.url).toBe('https://openrouter.ai/models');
    expect(err.requestId).toBe('req-1');
  });

  it('classifies a model deprecation inside a 200 error envelope as model_unavailable', () => {
    const err = classifyOpenRouterError({
      status: 200,
      bodyText: JSON.stringify({ error: { message: 'This model has been deprecated', code: 404 } }),
      cause: new Error('200 error envelope'),
    });
    expect(err.code).toBe('model_unavailable');
  });

  it('keeps an unrelated 400/404 a plain bad request', () => {
    const unrelated = classifyOpenRouterError({
      status: 400,
      bodyText: JSON.stringify({ error: { message: 'Input required: specify "prompt" or "messages"', code: 400 } }),
      cause: new Error('400'),
    });
    expect(unrelated.kind).toBe('unrecoverable');
    expect(unrelated.code).toBeUndefined();
    expect(unrelated.message).toContain('bad request');

    const dataPolicy = classifyOpenRouterError({
      status: 404,
      bodyText: JSON.stringify({ error: { message: 'No endpoints found matching your data policy (Free model publication). Configure: https://openrouter.ai/settings/privacy', code: 404 } }),
      cause: new Error('404'),
    });
    expect(dataPolicy.code).toBeUndefined();
    expect(dataPolicy.message).toContain('bad request');
  });

  it('only reads model-unavailable phrasing on a 400/404 or a 200 envelope', () => {
    const upstream = classifyOpenRouterError({
      status: 503,
      bodyText: 'No endpoints found for vendor/model.',
      cause: new Error('503'),
    });
    expect(upstream.kind).toBe('transient');
    expect(upstream.code).toBeUndefined();
  });

  it('classifies a coded envelope by its status, carrying the upstream message', () => {
    const quota = classifyOpenRouterError({
      status: 402,
      bodyText: JSON.stringify({ error: { code: 'allowance_exhausted', message: 'Used up.', request_id: 'abc' } }),
      cause: new Error('402'),
      requestId: 'from-header',
    });
    expect(quota.kind).toBe('quota_exhausted');
    expect(quota.message).toBe('OpenRouter quota exhausted (status 402): Used up.');
    expect(quota.code).toBeUndefined();
    expect(quota.requestId).toBe('from-header');

    const limited = classifyOpenRouterError({
      status: 429,
      bodyText: JSON.stringify({ error: { code: 'rate_limited', message: 'Too many.' } }),
      cause: new Error('429'),
    });
    expect(limited.kind).toBe('rate_limit');
    expect(limited.retryAfterMs).toBeUndefined();

    const auth = classifyOpenRouterError({
      status: 401,
      bodyText: JSON.stringify({ error: { code: 'key_invalid', message: 'No such key.' } }),
      cause: new Error('401'),
    });
    expect(auth.kind).toBe('auth_invalid');
    expect(auth.code).toBeUndefined();
  });

  it('ignores an unknown envelope code and falls through to legacy classification', () => {
    const err = classifyOpenRouterError({
      status: 500,
      bodyText: JSON.stringify({ error: { code: 'something_else', message: 'boom' } }),
      cause: new Error('500'),
    });
    expect(err.kind).toBe('transient');
    expect(err.code).toBeUndefined();
    expect(err.message).toBe('OpenRouter upstream error (status 500): boom');
  });

  it('classifies legacy 403 "Key limit exceeded" as quota_exhausted and keeps the manage-key URL', () => {
    const upstream = 'Key limit exceeded (total limit). Manage it using https://openrouter.ai/workspaces/default/keys/94121a';
    const err = classifyOpenRouterError({
      status: 403,
      bodyText: JSON.stringify({ error: { message: upstream, code: 403 } }),
      cause: new Error('403'),
      requestId: 'or-req-1',
    });
    expect(err.kind).toBe('quota_exhausted');
    expect(err.message).toBe(`OpenRouter quota exhausted (status 403): ${upstream}`);
    expect(err.message).toContain('Key limit exceeded');
    expect(err.message).toContain('https://openrouter.ai/');
    expect(err.requestId).toBe('or-req-1');
    expect(err.code).toBeUndefined();
  });

  it('classifies legacy 403 "Key limit exceeded (monthly limit)" as quota_exhausted', () => {
    const err = classifyOpenRouterError({
      status: 403,
      bodyText: JSON.stringify({ error: { message: 'Key limit exceeded (monthly limit). Manage it using https://openrouter.ai/keys/abc', code: 403 } }),
      cause: new Error('403'),
    });
    expect(err.kind).toBe('quota_exhausted');
    expect(err.message).toContain('Key limit exceeded (monthly limit)');
  });

  it('classifies legacy 402 (no marker) as quota_exhausted', () => {
    const err = classifyOpenRouterError({
      status: 402,
      bodyText: JSON.stringify({ error: { message: 'Payment required', code: 402 } }),
      cause: new Error('402'),
      requestId: 'or-req-402',
    });
    expect(err.kind).toBe('quota_exhausted');
    expect(err.message).toBe('OpenRouter quota exhausted (status 402): Payment required');
    expect(err.requestId).toBe('or-req-402');
  });

  it('classifies legacy 401 "User not found." as auth_invalid with the body in the message', () => {
    const err = classifyOpenRouterError({
      status: 401,
      bodyText: JSON.stringify({ error: { message: 'User not found.', code: 401 } }),
      cause: new Error('401'),
      requestId: 'or-req-401',
    });
    expect(err.kind).toBe('auth_invalid');
    expect(err.message).toBe('OpenRouter auth error (status 401): User not found.');
    expect(err.requestId).toBe('or-req-401');
  });

  it('classifies legacy 502 with a plain-text body as transient and keeps the body', () => {
    const err = classifyOpenRouterError({
      status: 502,
      bodyText: 'bad gateway from cloudflare',
      cause: new Error('502'),
      requestId: 'or-req-502',
    });
    expect(err.kind).toBe('transient');
    expect(err.message).toBe('OpenRouter upstream error (status 502): bad gateway from cloudflare');
    expect(err.requestId).toBe('or-req-502');
  });

  it('truncates a long non-JSON legacy body to 300 chars in the message', () => {
    const err = classifyOpenRouterError({
      status: 500,
      bodyText: 'x'.repeat(1000),
      cause: new Error('500'),
    });
    expect(err.kind).toBe('transient');
    expect(err.message).toBe(`OpenRouter upstream error (status 500): ${'x'.repeat(300)}`);
  });

  it('classifies legacy 429 with the body and Retry-After preserved', () => {
    const err = classifyOpenRouterError({
      status: 429,
      bodyText: JSON.stringify({ error: { message: 'Rate limit exceeded', code: 429 } }),
      headers: new Headers({ 'retry-after': '5' }),
      cause: new Error('429'),
      requestId: 'or-req-429',
    });
    expect(err.kind).toBe('rate_limit');
    expect(err.retryAfterMs).toBe(5_000);
    expect(err.message).toBe('OpenRouter rate limit (status 429): Rate limit exceeded');
    expect(err.requestId).toBe('or-req-429');
  });

  it('classifies legacy 400 with the body in the message as unrecoverable', () => {
    const err = classifyOpenRouterError({
      status: 400,
      bodyText: JSON.stringify({ error: { message: 'model is required', code: 400 } }),
      cause: new Error('400'),
    });
    expect(err.kind).toBe('unrecoverable');
    expect(err.message).toBe('OpenRouter bad request (status 400): model is required');
  });
});

describe('describeProviderError', () => {
  it('renders message — action url (req id) when all parts are present', () => {
    const err = new ClassifiedProviderError('You have used your allowance.', {
      kind: 'quota_exhausted',
      cause: null,
      code: 'allowance_exhausted',
      action: 'Email support.',
      url: 'https://example.com/dashboard',
      requestId: 'abc',
    });
    expect(describeProviderError(err)).toBe(
      'You have used your allowance. — Email support. https://example.com/dashboard (req abc)',
    );
  });

  it('omits missing parts', () => {
    expect(describeProviderError(new ClassifiedProviderError('Only message', { kind: 'transient', cause: null })))
      .toBe('Only message');
    expect(describeProviderError(new ClassifiedProviderError('Msg', { kind: 'transient', cause: null, requestId: 'r1' })))
      .toBe('Msg (req r1)');
    expect(describeProviderError(new ClassifiedProviderError('Msg', { kind: 'transient', cause: null, action: 'Do it.' })))
      .toBe('Msg — Do it.');
    expect(describeProviderError(new ClassifiedProviderError('Msg', { kind: 'transient', cause: null, url: 'https://example.com/dashboard' })))
      .toBe('Msg https://example.com/dashboard');
  });

  it('renders legacy classified errors (no structured fields) as message + request id', () => {
    const err = classifyOpenRouterError({
      status: 403,
      bodyText: JSON.stringify({ error: { message: 'Key limit exceeded (total limit). Manage it using https://openrouter.ai/keys/x', code: 403 } }),
      cause: new Error('403'),
      requestId: 'or-1',
    });
    expect(describeProviderError(err)).toBe(
      'OpenRouter quota exhausted (status 403): Key limit exceeded (total limit). Manage it using https://openrouter.ai/keys/x (req or-1)',
    );
  });
});

describe('classifyClaudeError', () => {
  it('classifies SDK-level OverloadedError as transient', () => {
    class OverloadedError extends Error {
      constructor() {
        super('Overloaded');
        this.name = 'OverloadedError';
      }
    }
    const err = classifyClaudeError(new OverloadedError());
    expect(isClassified(err)).toBe(true);
    expect(err.kind).toBe('transient');
  });

  it('classifies 529 status as transient', () => {
    const sdkErr = Object.assign(new Error('overloaded'), { status: 529 });
    const err = classifyClaudeError(sdkErr);
    expect(err.kind).toBe('transient');
  });

  it('classifies anthropic error.type=overloaded_error as transient', () => {
    const sdkErr = Object.assign(new Error('upstream'), {
      error: { type: 'overloaded_error' },
    });
    const err = classifyClaudeError(sdkErr);
    expect(err.kind).toBe('transient');
  });

  it('classifies "Invalid API key" message as auth_invalid', () => {
    const err = classifyClaudeError(new Error('Invalid API key: configure ~/.memindex/.env'));
    expect(err.kind).toBe('auth_invalid');
  });

  it('classifies status=401 as auth_invalid', () => {
    const sdkErr = Object.assign(new Error('unauthorized'), { status: 401 });
    const err = classifyClaudeError(sdkErr);
    expect(err.kind).toBe('auth_invalid');
  });

  it('classifies ENOENT spawn error as setup_required', () => {
    const spawnErr = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
    const err = classifyClaudeError(spawnErr);
    expect(err.kind).toBe('setup_required');
  });

  it('classifies a Windows .cmd shim EINVAL spawn error as setup_required', () => {
    const spawnErr = Object.assign(new Error('spawn C:\\Users\\x\\codex.cmd EINVAL'), { code: 'EINVAL' });
    const err = classifyClaudeError(spawnErr);
    expect(err.kind).toBe('setup_required');
  });

  it('classifies a bare EINVAL error (no "spawn " prefix) as setup_required', () => {
    const err = classifyClaudeError(new Error('posix_spawn failed with EINVAL'));
    expect(err.kind).toBe('setup_required');
  });

  it('classifies "Claude executable not found" as setup_required', () => {
    const err = classifyClaudeError(new Error('Claude executable not found at $CLAUDE_CODE_PATH'));
    expect(err.kind).toBe('setup_required');
  });

  it('classifies too-old Claude CLI finder errors as setup_required', () => {
    const err = classifyClaudeError(
      new Error(
        'Every Claude CLI found is too old for memindex (each rejects flags the memory agent passes on every spawn)'
      )
    );
    expect(err.kind).toBe('setup_required');
  });

  it('classifies desktop app headless-mode setup error as setup_required', () => {
    const err = classifyClaudeError(
      new Error(
        'Found desktop app at "/Applications/Claude.app" but it doesn\'t support headless mode. Install Claude Code CLI: npm install -g @anthropic-ai/claude-code'
      )
    );
    expect(err.kind).toBe('setup_required');
  });

  it('classifies prompt-too-long as unrecoverable', () => {
    const err = classifyClaudeError(new Error('Claude session context overflow: prompt is too long'));
    expect(err.kind).toBe('unrecoverable');
  });

  it('classifies structured context-window errors as unrecoverable', () => {
    const err = classifyClaudeError(new Error('Claude SDK error: context window exceeded'));
    expect(err.kind).toBe('unrecoverable');
  });

  it('classifies status=429 as rate_limit', () => {
    const sdkErr = Object.assign(new Error('rate limited'), { status: 429 });
    const err = classifyClaudeError(sdkErr);
    expect(err.kind).toBe('rate_limit');
  });

  it('classifies "quota exceeded" message as quota_exhausted', () => {
    const err = classifyClaudeError(new Error('upstream: quota exceeded'));
    expect(err.kind).toBe('quota_exhausted');
  });

  it('classifies status=503 as transient', () => {
    const sdkErr = Object.assign(new Error('service unavailable'), { status: 503 });
    const err = classifyClaudeError(sdkErr);
    expect(err.kind).toBe('transient');
  });

  it('classifies unknown error as transient (preserve old default)', () => {
    const err = classifyClaudeError(new Error('something weird happened'));
    expect(err.kind).toBe('transient');
  });
});
