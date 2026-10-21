// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OpenRouterProvider, resolveOpenRouterConfig } from '../../src/services/worker/OpenRouterProvider.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const keys = ['MEMINDEX_OPENROUTER_SITE_URL', 'MEMINDEX_OPENROUTER_APP_NAME',
  'MEMINDEX_OPENROUTER_API_KEY', 'MEMINDEX_OPENROUTER_API_KEYS',
  'MEMINDEX_OPENROUTER_BASE_URL', 'OPENROUTER_BASE_URL', 'MEMINDEX_ENV_FILE'] as const;
let saved: Array<string | undefined>;
let dir: string;
const realFetch = globalThis.fetch;
let requests: Headers[];

beforeEach(() => {
  saved = keys.map(key => process.env[key]);
  for (const key of keys) delete process.env[key];
  dir = mkdtempSync(join(process.cwd(), '.amem140-attribution-'));
  process.env.MEMINDEX_ENV_FILE = join(dir, '.env');
  requests = [];
  globalThis.fetch = (async (_url, init) => {
    requests.push(new Headers(init?.headers));
    return Response.json({ choices: [{ message: { content: 'remembered' } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 } });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  keys.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key];
    else process.env[key] = saved[index];
  });
  removeTree(dir, process.cwd());
});

async function request(overrides: Record<string, string> = {}) {
  const settingsPath = join(dir, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_OPENROUTER_API_KEY: 'test-key', ...overrides }));
  const config = resolveOpenRouterConfig(settingsPath);
  const provider = new OpenRouterProvider({} as never, {} as never);
  const result = await (provider as any).query([{ role: 'user', content: 'remember this' }], config);
  expect(result.content).toBe('remembered');
  expect(requests).toHaveLength(1);
  return requests[0];
}

describe('OpenRouter attribution settings reach outgoing requests', () => {
  it('MEMINDEX_OPENROUTER_SITE_URL defaults to the product URL and sends an override', async () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_OPENROUTER_SITE_URL).toBe('');
    expect((await request()).get('HTTP-Referer')).toBe('https://memindex.ai');
    requests = [];
    expect((await request({ MEMINDEX_OPENROUTER_SITE_URL: 'https://operator.example' })).get('HTTP-Referer'))
      .toBe('https://operator.example');
  });

  it('MEMINDEX_OPENROUTER_APP_NAME defaults to memindex and sends an override', async () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_OPENROUTER_APP_NAME).toBe('memindex');
    expect((await request()).get('X-OpenRouter-Title')).toBe('memindex');
    requests = [];
    expect((await request({ MEMINDEX_OPENROUTER_APP_NAME: 'Operator memory' })).get('X-OpenRouter-Title'))
      .toBe('Operator memory');
  });
});
