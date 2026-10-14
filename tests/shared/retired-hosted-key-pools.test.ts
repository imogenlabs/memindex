// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { keysForEndpoint, RETIRED_HOSTED_NOTICE } from '../../src/shared/retired-hosted-memory.js';
import { GeminiProvider, isGeminiAvailable } from '../../src/services/worker/GeminiProvider.js';
import {
  isOpenAICompatAvailable,
  resetOpenAICompatConfigWarningsForTests,
  resolveOpenAICompatConfig,
} from '../../src/services/worker/OpenAICompatProvider.js';
import { resolveOpenRouterConfig } from '../../src/services/worker/OpenRouterProvider.js';
import { logger } from '../../src/utils/logger.js';

// Upstream's retired hosted service issued account keys that must never be sent
// anywhere, and its host must never be called. Every provider's key pool goes
// through the same filter, so the rule holds for each of them.

const RETIRED_BASE = 'https://cmem.ai/api/inference/v1';
const CM_A = 'cm_pro_0123456789abcdef01234567';
const CM_B = 'cm_pro_89abcdef0123456789abcdef';

const ENV_KEYS = [
  'MEMINDEX_PROVIDER',
  'MEMINDEX_GEMINI_API_KEY', 'MEMINDEX_GEMINI_API_KEYS', 'MEMINDEX_GEMINI_RATE_LIMITING_ENABLED',
  'MEMINDEX_OPENROUTER_API_KEY', 'MEMINDEX_OPENROUTER_API_KEYS', 'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_OPENAI_COMPAT_PRESET', 'MEMINDEX_OPENAI_COMPAT_API_KEY', 'MEMINDEX_OPENAI_COMPAT_API_KEYS',
  'MEMINDEX_OPENAI_COMPAT_BASE_URL', 'MEMINDEX_OPENAI_COMPAT_MODEL',
  'OPENROUTER_BASE_URL',
];

describe('keysForEndpoint', () => {
  it('never returns a retired account key, for any endpoint', () => {
    for (const url of [
      'https://openrouter.ai/api/v1/chat/completions',
      'https://generativelanguage.googleapis.com/v1beta/models',
      'http://localhost:1234/v1/chat/completions',
      `${RETIRED_BASE}/chat/completions`,
    ]) {
      expect(keysForEndpoint(url, [CM_A, CM_B]).some(key => key.startsWith('cm_pro_'))).toBe(false);
    }
  });

  it('gives an ordinary host its own keys, in order', () => {
    expect(keysForEndpoint('https://generativelanguage.googleapis.com/v1beta/models', [CM_A, 'AIza-1', CM_B, 'AIza-2']))
      .toEqual(['AIza-1', 'AIza-2']);
  });

  it('gives the retired host no key at all', () => {
    expect(keysForEndpoint(`${RETIRED_BASE}/chat/completions`, ['sk-personal', CM_A])).toEqual([]);
  });
});

describe('every provider pool goes through the filter', () => {
  let saved: Record<string, string | undefined>;
  const realFetch = globalThis.fetch;
  let warn: ReturnType<typeof spyOn>;

  beforeEach(() => {
    saved = {};
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    resetOpenAICompatConfigWarningsForTests();
    warn = spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    globalThis.fetch = realFetch;
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function noticeCount(): number {
    return warn.mock.calls.filter((call: unknown[]) => call[1] === RETIRED_HOSTED_NOTICE).length;
  }

  it('openai-compatible refuses the retired host and reads as unconfigured, warning once', () => {
    process.env.MEMINDEX_OPENAI_COMPAT_BASE_URL = RETIRED_BASE;
    process.env.MEMINDEX_OPENAI_COMPAT_MODEL = 'cmem-observer';
    process.env.MEMINDEX_OPENAI_COMPAT_API_KEY = CM_A;
    process.env.MEMINDEX_OPENAI_COMPAT_API_KEYS = CM_B;

    const config = resolveOpenAICompatConfig();
    resolveOpenAICompatConfig();

    expect(config.apiUrl).toBe('');
    expect(config.apiKeys).toEqual([]);
    expect(isOpenAICompatAvailable()).toBe(false);
    expect(noticeCount()).toBe(1);
  });

  it('openai-compatible drops a retired key from an ordinary endpoint and keeps the rest', () => {
    process.env.MEMINDEX_OPENAI_COMPAT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
    process.env.MEMINDEX_OPENAI_COMPAT_MODEL = 'meta/llama-3.3-70b-instruct';
    process.env.MEMINDEX_OPENAI_COMPAT_API_KEY = CM_A;
    process.env.MEMINDEX_OPENAI_COMPAT_API_KEYS = 'nvapi-real';

    expect(resolveOpenAICompatConfig()).toMatchObject({
      apiUrl: 'https://integrate.api.nvidia.com/v1/chat/completions',
      apiKey: 'nvapi-real',
      apiKeys: ['nvapi-real'],
    });
    expect(noticeCount()).toBe(1);
  });

  it('openai-compatible keeps an ordinary endpoint exactly as configured', () => {
    process.env.MEMINDEX_OPENAI_COMPAT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
    process.env.MEMINDEX_OPENAI_COMPAT_MODEL = 'meta/llama-3.3-70b-instruct';
    process.env.MEMINDEX_OPENAI_COMPAT_API_KEY = 'nvapi-a';
    process.env.MEMINDEX_OPENAI_COMPAT_API_KEYS = 'nvapi-b';

    expect(resolveOpenAICompatConfig().apiKeys).toEqual(['nvapi-a', 'nvapi-b']);
    expect(noticeCount()).toBe(0);
  });

  it('never sends a retired key from the Gemini pool to Google', async () => {
    process.env.MEMINDEX_GEMINI_API_KEY = '';
    process.env.MEMINDEX_GEMINI_API_KEYS = `${CM_A}\nAIza-real-key`;
    process.env.MEMINDEX_GEMINI_RATE_LIMITING_ENABLED = 'false';
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), { status: 200 });
    }) as typeof fetch;

    const provider = new GeminiProvider(null as never, null as never) as unknown as {
      query(h: unknown[], c: unknown): Promise<unknown>;
      getConfig(): { apiKey: string; apiKeys: string[] };
    };
    const config = provider.getConfig();
    expect(config.apiKeys).toEqual(['AIza-real-key']);
    expect(config.apiKey).toBe('AIza-real-key');
    await provider.query([{ role: 'user', content: 'hi' }], config);

    expect(urls).toHaveLength(1);
    expect(urls[0]).not.toContain('cm_pro_');
  });

  it('treats a Gemini setup holding only retired keys as unconfigured', () => {
    process.env.MEMINDEX_GEMINI_API_KEY = CM_A;
    process.env.MEMINDEX_GEMINI_API_KEYS = CM_B;
    expect(isGeminiAvailable()).toBe(false);
  });

  it('keeps retired keys out of the OpenRouter pool and the retired host out of its endpoint', () => {
    process.env.MEMINDEX_OPENROUTER_BASE_URL = RETIRED_BASE;
    process.env.MEMINDEX_OPENROUTER_API_KEY = CM_A;
    process.env.MEMINDEX_OPENROUTER_API_KEYS = CM_B;
    expect(resolveOpenRouterConfig().apiKeys).toEqual([]);

    process.env.MEMINDEX_OPENROUTER_BASE_URL = '';
    process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-v1-personal';
    process.env.MEMINDEX_OPENROUTER_API_KEYS = `${CM_A},sk-or-v1-second`;
    expect(resolveOpenRouterConfig().apiKeys).toEqual(['sk-or-v1-personal', 'sk-or-v1-second']);
  });
});
