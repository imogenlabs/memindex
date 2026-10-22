import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  isOpenRouterAvailable,
  resolveOpenRouterConfig,
} from '../../src/services/worker/OpenRouterProvider.js';
import { DEFAULT_OPENROUTER_API_URL } from '../../src/shared/openrouter-base-url.js';
import { logger } from '../../src/utils/logger.js';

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

    it('sends a key to any custom host as an ordinary endpoint', () => {
      writeSettings({
        MEMINDEX_OPENROUTER_API_KEY: 'custom-key',
        MEMINDEX_OPENROUTER_BASE_URL: 'https://gateway.example/v1',
      });

      expect(resolveOpenRouterConfig(settingsPath)).toMatchObject({
        apiKey: 'custom-key',
        apiUrl: 'https://gateway.example/v1/chat/completions',
      });
    });
  });
});
