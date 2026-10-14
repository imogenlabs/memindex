import { readFileSync } from 'fs';
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { resolveOpenRouterConfig, isOpenRouterAvailable } from '../../src/services/worker/OpenRouterProvider.js';
import { isGeminiAvailable } from '../../src/services/worker/GeminiProvider.js';

const RETIRED_BASE = 'https://cmem.ai/api/inference/v1';

const ENV_KEYS = [
  'MEMINDEX_PROVIDER',
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_API_KEYS',
  'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_OPENROUTER_MODEL',
  'MEMINDEX_GEMINI_API_KEY',
  'MEMINDEX_GEMINI_API_KEYS',
  'OPENROUTER_BASE_URL',
] as const;

describe('key pool wiring', () => {
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.MEMINDEX_OPENROUTER_API_KEYS = '';
    process.env.MEMINDEX_GEMINI_API_KEYS = '';
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  describe('OpenRouter', () => {
    it('is a single-entry pool when only the legacy key is set', () => {
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-one';
      process.env.MEMINDEX_OPENROUTER_BASE_URL = '';

      const config = resolveOpenRouterConfig();
      expect(config.apiKey).toBe('sk-or-one');
      expect(config.apiKeys).toEqual(['sk-or-one']);
    });

    it('appends the list behind the legacy key', () => {
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-one';
      process.env.MEMINDEX_OPENROUTER_API_KEYS = 'sk-or-two\nsk-or-three';
      process.env.MEMINDEX_OPENROUTER_BASE_URL = '';

      expect(resolveOpenRouterConfig().apiKeys).toEqual(['sk-or-one', 'sk-or-two', 'sk-or-three']);
      expect(resolveOpenRouterConfig().apiKeys).toHaveLength(3);
    });

    it('stays available when keys come only from the list', () => {
      process.env.MEMINDEX_OPENROUTER_API_KEY = '';
      process.env.MEMINDEX_OPENROUTER_API_KEYS = 'sk-or-listed';
      process.env.MEMINDEX_OPENROUTER_BASE_URL = '';

      expect(resolveOpenRouterConfig().apiKey).toBe('sk-or-listed');
      expect(isOpenRouterAvailable()).toBe(true);
    });

    it('pools nothing at all when the base URL is the retired hosted service', () => {
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-or-personal-0';
      process.env.MEMINDEX_OPENROUTER_API_KEYS = 'sk-or-personal-1,cm_pro_delivered';
      process.env.MEMINDEX_OPENROUTER_BASE_URL = RETIRED_BASE;

      const config = resolveOpenRouterConfig();
      expect(config.apiKey).toBe('');
      expect(config.apiKeys).toEqual([]);
    });

    it('never rotates a retired account key to any host', () => {
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-own-1';
      process.env.MEMINDEX_OPENROUTER_API_KEYS = 'cm_pro_delivered,sk-own-2';
      process.env.MEMINDEX_OPENROUTER_BASE_URL = 'https://api.deepseek.com/v1';

      expect(resolveOpenRouterConfig().apiKeys).toEqual(['sk-own-1', 'sk-own-2']);
    });

    it('drops a retired account key as the primary and keeps the user\'s own list', () => {
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'cm_pro_delivered';
      process.env.MEMINDEX_OPENROUTER_API_KEYS = 'sk-own-2';
      process.env.MEMINDEX_OPENROUTER_BASE_URL = 'https://api.deepseek.com/v1';

      const config = resolveOpenRouterConfig();
      expect(config.apiKey).toBe('sk-own-2');
      expect(config.apiKeys).toEqual(['sk-own-2']);
    });

    it('pools normally against a user-owned custom base URL', () => {
      process.env.MEMINDEX_OPENROUTER_API_KEY = 'sk-own-1';
      process.env.MEMINDEX_OPENROUTER_API_KEYS = 'sk-own-2';
      process.env.MEMINDEX_OPENROUTER_BASE_URL = 'https://api.deepseek.com/v1';

      expect(resolveOpenRouterConfig().apiKeys).toEqual(['sk-own-1', 'sk-own-2']);
    });

    it('does not report availability with no keys anywhere', () => {
      process.env.MEMINDEX_OPENROUTER_API_KEY = '';
      process.env.MEMINDEX_OPENROUTER_API_KEYS = '';
      process.env.MEMINDEX_OPENROUTER_BASE_URL = '';

      expect(isOpenRouterAvailable()).toBe(false);
      expect(resolveOpenRouterConfig().apiKeys).toHaveLength(0);
    });
  });

  describe('Gemini', () => {
    it('is available from the legacy key alone', () => {
      process.env.MEMINDEX_GEMINI_API_KEY = 'AIza-one';
      expect(isGeminiAvailable()).toBe(true);
    });

    it('is available from a list-only configuration, so dispatch does not fall through', () => {
      process.env.MEMINDEX_GEMINI_API_KEY = '';
      process.env.MEMINDEX_GEMINI_API_KEYS = 'AIza-a,AIza-b';
      expect(isGeminiAvailable()).toBe(true);
    });

    it('is unavailable with neither', () => {
      process.env.MEMINDEX_GEMINI_API_KEY = '';
      process.env.MEMINDEX_GEMINI_API_KEYS = '';
      expect(isGeminiAvailable()).toBe(false);
    });
  });
});

/**
 * The pool settings carry credentials exactly like the singular keys. If they
 * are not registered as secrets, the unauthenticated `GET /api/settings` masks
 * the primary key and returns every rotation key in cleartext — the leak class
 * #3680 / #3861 exist to close.
 */
describe('pool settings are treated as credentials by the settings API', () => {
  const source = readFileSync(
    new URL('../../src/services/worker/http/routes/SettingsRoutes.ts', import.meta.url),
    'utf-8',
  );
  const secretBlock = source.slice(
    source.indexOf('const SECRET_SETTING_KEYS'),
    source.indexOf('function maskSecretValue'),
  );

  for (const key of ['MEMINDEX_GEMINI_API_KEYS', 'MEMINDEX_OPENROUTER_API_KEYS']) {
    it(`redacts ${key} on read, like its singular counterpart`, () => {
      expect(secretBlock).toContain(`'${key}'`);
    });
  }
});
