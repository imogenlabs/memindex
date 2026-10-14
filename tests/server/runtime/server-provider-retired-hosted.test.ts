// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { instantiateServerGenerationProvider } from '../../../src/server/runtime/create-server-service.js';
import { GeminiObservationProvider } from '../../../src/server/generation/providers/GeminiObservationProvider.js';
import { OpenRouterObservationProvider } from '../../../src/server/generation/providers/OpenRouterObservationProvider.js';
import { RETIRED_HOSTED_NOTICE } from '../../../src/shared/retired-hosted-memory.js';
import { logger } from '../../../src/utils/logger.js';

// The server runtime builds its providers straight from the environment. A key
// from upstream's retired hosted service is never sent anywhere, and that
// service's host is never called: either leaves the provider unconfigured.

const CM_KEY = 'cm_pro_0123456789abcdef01234567';
const RETIRED_BASE = 'https://cmem.ai/api/inference/v1';
const ENV_KEYS = [
  'GEMINI_API_KEY', 'MEMINDEX_GEMINI_API_KEY',
  'OPENROUTER_API_KEY', 'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_BASE_URL', 'OPENROUTER_BASE_URL',
];

function keyOf(provider: unknown): string {
  return (provider as { apiKey: string }).apiKey;
}

describe('server runtime providers and the retired hosted service', () => {
  let saved: Record<string, string | undefined>;
  let warn: ReturnType<typeof spyOn>;

  beforeEach(() => {
    saved = {};
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    warn = spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function noticeCount(): number {
    return warn.mock.calls.filter((call: unknown[]) => String(call[1]).includes(RETIRED_HOSTED_NOTICE)).length;
  }

  it('never builds a Gemini provider around a retired key', async () => {
    process.env.GEMINI_API_KEY = CM_KEY;
    expect(await instantiateServerGenerationProvider('gemini')).toBeNull();
    expect(noticeCount()).toBe(1);
  });

  it('still builds Gemini with a Google key', async () => {
    process.env.GEMINI_API_KEY = 'AIza-server-key';
    const provider = await instantiateServerGenerationProvider('gemini');
    expect(provider).toBeInstanceOf(GeminiObservationProvider);
    expect(keyOf(provider)).toBe('AIza-server-key');
  });

  it('never sends a retired key to openrouter.ai', async () => {
    process.env.OPENROUTER_API_KEY = CM_KEY;
    expect(await instantiateServerGenerationProvider('openrouter')).toBeNull();
    expect(noticeCount()).toBe(1);
  });

  it('refuses the retired host whatever key comes with it', async () => {
    for (const key of [CM_KEY, 'sk-or-v1-personal']) {
      process.env.OPENROUTER_API_KEY = key;
      process.env.MEMINDEX_OPENROUTER_BASE_URL = RETIRED_BASE;
      expect(await instantiateServerGenerationProvider('openrouter')).toBeNull();
    }
    expect(noticeCount()).toBe(2);
  });

  it('refuses the retired host when the provider is built directly', () => {
    expect(() => new OpenRouterObservationProvider({ apiKey: 'sk-or-v1-personal', baseUrl: RETIRED_BASE }))
      .toThrow(RETIRED_HOSTED_NOTICE);
    expect(() => new OpenRouterObservationProvider({ apiKey: CM_KEY }))
      .toThrow(RETIRED_HOSTED_NOTICE);
  });

  it('still builds OpenRouter with a personal key on openrouter.ai', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-personal';
    const provider = await instantiateServerGenerationProvider('openrouter');
    expect(provider).toBeInstanceOf(OpenRouterObservationProvider);
    expect(keyOf(provider)).toBe('sk-or-v1-personal');
    expect(noticeCount()).toBe(0);
  });
});
