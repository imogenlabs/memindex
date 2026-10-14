// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  isOpenRouterAvailable,
  OpenRouterProvider,
  resetOpenRouterConfigWarningsForTests,
  resolveOpenRouterConfig,
} from '../../src/services/worker/OpenRouterProvider.js';
import { DEFAULT_OPENROUTER_API_URL } from '../../src/shared/openrouter-base-url.js';
import { RETIRED_HOSTED_NOTICE } from '../../src/shared/retired-hosted-memory.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { logger } from '../../src/utils/logger.js';

const DEFAULT_MODEL = SettingsDefaultsManager.getAllDefaults().MEMINDEX_OPENROUTER_MODEL;
const RETIRED_BASE = 'https://cmem.ai/api/inference/v1';
const RETIRED_KEY = 'cm_pro_0123456789abcdef01234567';
const ENV_KEYS = [
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_API_KEYS',
  'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_OPENROUTER_MODEL',
  'OPENROUTER_BASE_URL',
  'MEMINDEX_ENV_FILE',
] as const;

describe('OpenRouter config', () => {
  let tempDir: string;
  let settingsPath: string;
  let savedEnv: Record<string, string | undefined>;
  let warn: ReturnType<typeof spyOn>;

  beforeEach(() => {
    tempDir = join(tmpdir(), `openrouter-config-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    settingsPath = join(tempDir, 'settings.json');
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.MEMINDEX_ENV_FILE = join(tempDir, '.env');
    resetOpenRouterConfigWarningsForTests();
    warn = spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeSettings(settings: Record<string, unknown>): void {
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_PROVIDER: 'openrouter', ...settings }));
  }

  function noticeCount(): number {
    return warn.mock.calls.filter((call: unknown[]) => call[1] === RETIRED_HOSTED_NOTICE).length;
  }

  describe('ordinary openrouter.ai and custom endpoints', () => {
    it('resolves a settings key to openrouter.ai with the configured model', () => {
      writeSettings({ MEMINDEX_OPENROUTER_API_KEY: 'sk-or-v1-personal', MEMINDEX_OPENROUTER_MODEL: 'openai/gpt-5-mini' });

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({
        apiKey: 'sk-or-v1-personal',
        apiKeys: ['sk-or-v1-personal'],
        apiUrl: DEFAULT_OPENROUTER_API_URL,
        model: 'openai/gpt-5-mini',
      });
      expect(isOpenRouterAvailable(settingsPath)).toBe(true);
      expect(noticeCount()).toBe(0);
    });

    it('lets an environment key override the settings key', () => {
      writeSettings({ MEMINDEX_OPENROUTER_API_KEY: 'sk-or-settings' });
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-env';

      expect(resolveOpenRouterConfig(settingsPath).apiKey).toBe('sk-or-env');
    });

    it('falls back to the .env key when settings hold none', () => {
      writeSettings({});
      writeFileSync(process.env.MEMINDEX_ENV_FILE!, 'OPENROUTER_API_KEY=sk-or-env-file\n');

      expect(resolveOpenRouterConfig(settingsPath).apiKey).toBe('sk-or-env-file');
    });

    it('joins the rotation list behind the primary key', () => {
      writeSettings({ MEMINDEX_OPENROUTER_API_KEY: 'sk-or-a', MEMINDEX_OPENROUTER_API_KEYS: 'sk-or-b,sk-or-c' });

      expect(resolveOpenRouterConfig(settingsPath).apiKeys).toEqual(['sk-or-a', 'sk-or-b', 'sk-or-c']);
    });

    it('sends a key to the custom base URL it is configured with', () => {
      writeSettings({
        MEMINDEX_OPENROUTER_API_KEY: 'sk-deepseek-personal',
        MEMINDEX_OPENROUTER_BASE_URL: 'https://api.deepseek.com',
        MEMINDEX_OPENROUTER_MODEL: 'deepseek-chat',
      });

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({
        apiKey: 'sk-deepseek-personal',
        apiUrl: 'https://api.deepseek.com/chat/completions',
        model: 'deepseek-chat',
      });
    });

    it('treats a lookalike host as an ordinary custom endpoint', () => {
      writeSettings({
        MEMINDEX_OPENROUTER_API_KEY: 'custom-key',
        MEMINDEX_OPENROUTER_BASE_URL: 'https://cmem.ai.evil.example/v1',
      });

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({
        apiKey: 'custom-key',
        apiUrl: 'https://cmem.ai.evil.example/v1/chat/completions',
      });
      expect(noticeCount()).toBe(0);
    });
  });

  describe('a setup left pointing at the retired hosted service', () => {
    it('reads as unconfigured, keeps the default endpoint and logs the notice once', () => {
      writeSettings({
        MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY,
        MEMINDEX_OPENROUTER_BASE_URL: RETIRED_BASE,
        MEMINDEX_OPENROUTER_MODEL: 'cmem-observer',
      });

      const config = resolveOpenRouterConfig(settingsPath);
      resolveOpenRouterConfig(settingsPath);
      isOpenRouterAvailable(settingsPath);

      expect(config).toMatchObject({ apiKey: '', apiKeys: [], apiUrl: DEFAULT_OPENROUTER_API_URL, model: DEFAULT_MODEL });
      expect(isOpenRouterAvailable(settingsPath)).toBe(false);
      expect(noticeCount()).toBe(1);
    });

    it('does not send a personal key to openrouter.ai in its place', () => {
      writeSettings({ MEMINDEX_OPENROUTER_BASE_URL: RETIRED_BASE });
      writeFileSync(process.env.MEMINDEX_ENV_FILE!, 'OPENROUTER_API_KEY=sk-or-env-file\n');

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({ apiKey: '', apiKeys: [] });
    });

    it('refuses the retired host given through the environment too', () => {
      writeSettings({ MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal' });
      process.env.OPENROUTER_BASE_URL = RETIRED_BASE;

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({ apiKey: '', apiUrl: DEFAULT_OPENROUTER_API_URL });
      expect(noticeCount()).toBe(1);
    });

    it('works again once the base URL is overridden to an ordinary endpoint', () => {
      writeSettings({ MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY, MEMINDEX_OPENROUTER_BASE_URL: RETIRED_BASE });
      process.env.MEMINDEX_OPENROUTER_BASE_URL = '';
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-personal';

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({
        apiKey: 'sk-or-personal',
        apiKeys: ['sk-or-personal'],
        apiUrl: DEFAULT_OPENROUTER_API_URL,
      });
    });

    it('lets a personal key kept in .env stand in for a saved key from the retired service', () => {
      writeSettings({ MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY, MEMINDEX_OPENROUTER_BASE_URL: RETIRED_BASE });
      process.env.MEMINDEX_OPENROUTER_BASE_URL = '';
      writeFileSync(process.env.MEMINDEX_ENV_FILE!, 'OPENROUTER_API_KEY=sk-or-from-env-file\n');

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({
        apiKey: 'sk-or-from-env-file',
        apiUrl: DEFAULT_OPENROUTER_API_URL,
      });
      expect(noticeCount()).toBe(1);
    });

    it('drops the model only that service served when the base URL moves to an ordinary endpoint', () => {
      writeSettings({
        MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY,
        MEMINDEX_OPENROUTER_BASE_URL: RETIRED_BASE,
        MEMINDEX_OPENROUTER_MODEL: 'cmem-observer',
      });
      process.env.MEMINDEX_OPENROUTER_BASE_URL = '';
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-personal';

      const config = resolveOpenRouterConfig(settingsPath);
      writeSettings({ MEMINDEX_OPENROUTER_BASE_URL: '' });
      const defaultModel = resolveOpenRouterConfig(settingsPath).model;
      expect(config.model).not.toBe('cmem-observer');
      expect(config.model).toBe(defaultModel);
      writeSettings({ MEMINDEX_OPENROUTER_BASE_URL: '', MEMINDEX_OPENROUTER_MODEL: 'deepseek/deepseek-chat' });
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-personal';
      expect(resolveOpenRouterConfig(settingsPath).model).toBe('deepseek/deepseek-chat');
    });

    it('never returns its key for openrouter.ai, a custom host or the rotation list', () => {
      for (const baseUrl of ['', 'https://api.deepseek.com', 'http://localhost:1234/v1']) {
        writeSettings({
          MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY,
          MEMINDEX_OPENROUTER_API_KEYS: `${RETIRED_KEY}2,sk-or-pool`,
          MEMINDEX_OPENROUTER_BASE_URL: baseUrl,
        });

        const config = resolveOpenRouterConfig(settingsPath);

        expect(config.apiKey).toBe('sk-or-pool');
        expect(config.apiKeys).toEqual(['sk-or-pool']);
      }
      expect(noticeCount()).toBe(1);
    });

    it('treats a setup holding only its key as unconfigured', () => {
      writeSettings({ MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY });

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({ apiKey: '', apiKeys: [] });
      expect(isOpenRouterAvailable(settingsPath)).toBe(false);
    });

    it('makes no request when the provider runs on such a setup', async () => {
      writeSettings({ MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY, MEMINDEX_OPENROUTER_BASE_URL: RETIRED_BASE });
      const originalFetch = globalThis.fetch;
      const requested: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        requested.push(String(input));
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      class ProviderOnThisSetup extends OpenRouterProvider {
        protected override getConfig() {
          return resolveOpenRouterConfig(settingsPath);
        }
      }

      try {
        const provider = new ProviderOnThisSetup({} as never, {} as never);
        await expect(provider.startSession({} as never)).rejects.toThrow('OpenRouter API key not configured');
        await expect(provider.formatTelegramWrapup({} as never)).rejects.toThrow('OpenRouter API key not configured');
        expect(requested).toEqual([]);
        expect(noticeCount()).toBe(1);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });
});
