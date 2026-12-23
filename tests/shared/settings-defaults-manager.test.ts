
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, statSync, chmodSync, symlinkSync } from 'fs';
import { dirname, join } from 'path';
import { homedir, tmpdir } from 'os';
import { removeTree } from '../../src/shared/safe-remove.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { readFlatSettings } from '../../src/npx-cli/utils/settings.js';
import { DEFAULT_SETTINGS as VIEWER_DEFAULT_SETTINGS } from '../../src/ui/viewer/constants/settings.js';

function captureWarnings<T>(run: () => T): { value: T; warnings: string[] } {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  try {
    return { value: run(), warnings };
  } finally {
    console.warn = originalWarn;
  }
}

describe('SettingsDefaultsManager', () => {
  let tempDir: string;
  let settingsPath: string;
  let savedDefaultKeyEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tempDir = join(tmpdir(), `settings-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    settingsPath = join(tempDir, 'settings.json');

    savedDefaultKeyEnv = {};
    for (const key of [...Object.keys(SettingsDefaultsManager.getAllDefaults()), 'ANTHROPIC_BASE_URL']) {
      savedDefaultKeyEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(savedDefaultKeyEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
    }
  });

  describe('loadFromFile', () => {
    describe('pinned shipped Claude model migration', () => {
      function migrationWarnings(warnings: string[]): string[] {
        return warnings.filter((line) => line.includes('Migrated Claude model off the pinned'));
      }

      it('ships an alias, not a dated id', () => {
        expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_MODEL).toBe('haiku');
        expect(VIEWER_DEFAULT_SETTINGS.MEMINDEX_MODEL).toBe('haiku');
      });

      it.each(['claude-haiku-4-5-20251001', 'claude-haiku-4-5'])('moves a saved %s to haiku once', (pinned) => {
        writeFileSync(settingsPath, JSON.stringify({
          MEMINDEX_PROVIDER: 'claude',
          MEMINDEX_CLAUDE_AUTH_METHOD: 'subscription',
          MEMINDEX_MODEL: pinned,
        }));

        const first = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

        expect(first.value.MEMINDEX_MODEL).toBe('haiku');
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(parsed.MEMINDEX_MODEL).toBe('haiku');
        expect(parsed.MEMINDEX_CLAUDE_AUTH_METHOD).toBe('subscription');
        const [logLine, ...extra] = migrationWarnings(first.warnings);
        expect(extra).toEqual([]);
        expect(logLine).toContain(`${pinned} to haiku`);

        const second = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));
        expect(second.value.MEMINDEX_MODEL).toBe('haiku');
        expect(migrationWarnings(second.warnings)).toEqual([]);
      });

      it.each(['claude-sonnet-4-5', 'claude-sonnet-4-6'])('moves a saved shipped %s to sonnet once', (pinned) => {
        writeFileSync(settingsPath, JSON.stringify({
          MEMINDEX_PROVIDER: 'claude',
          MEMINDEX_CLAUDE_AUTH_METHOD: 'subscription',
          MEMINDEX_MODEL: pinned,
        }));

        const first = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

        expect(first.value.MEMINDEX_MODEL).toBe('sonnet');
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(parsed.MEMINDEX_MODEL).toBe('sonnet');
        expect(parsed.MEMINDEX_CLAUDE_AUTH_METHOD).toBe('subscription');
        const [logLine, ...extra] = migrationWarnings(first.warnings);
        expect(extra).toEqual([]);
        expect(logLine).toContain(`${pinned} to sonnet`);

        const second = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));
        expect(second.value.MEMINDEX_MODEL).toBe('sonnet');
        expect(migrationWarnings(second.warnings)).toEqual([]);
      });

      it('never moves a shipped Sonnet pin on a gateway install', () => {
        const raw = JSON.stringify({
          MEMINDEX_CLAUDE_AUTH_METHOD: 'gateway',
          MEMINDEX_MODEL: 'claude-sonnet-4-5',
        });
        writeFileSync(settingsPath, raw);

        const { value, warnings } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

        expect(value.MEMINDEX_MODEL).toBe('claude-sonnet-4-5');
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
        expect(migrationWarnings(warnings)).toEqual([]);
      });

      it('keeps a model the user chose', () => {
        for (const model of ['claude-sonnet-5', 'claude-opus-4-8', 'sonnet', 'claude-haiku-5-5']) {
          const raw = JSON.stringify({ MEMINDEX_MODEL: model });
          writeFileSync(settingsPath, raw);

          const { value, warnings } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

          expect(value.MEMINDEX_MODEL).toBe(model);
          expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
          expect(migrationWarnings(warnings)).toEqual([]);
        }
      });

      it('never touches a gateway install, which serves its own model names', () => {
        const raw = JSON.stringify({
          MEMINDEX_CLAUDE_AUTH_METHOD: 'gateway',
          MEMINDEX_MODEL: 'claude-haiku-4-5-20251001',
        });
        writeFileSync(settingsPath, raw);

        const { value, warnings } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

        expect(value.MEMINDEX_MODEL).toBe('claude-haiku-4-5-20251001');
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
        expect(migrationWarnings(warnings)).toEqual([]);
      });

      it('never touches an install whose memindex .env points at a gateway', () => {
        const raw = JSON.stringify({ MEMINDEX_MODEL: 'claude-haiku-4-5-20251001' });
        writeFileSync(settingsPath, raw);
        const envPath = join(dirname(settingsPath), '.env');
        writeFileSync(envPath, 'ANTHROPIC_BASE_URL=http://127.0.0.1:4000\nANTHROPIC_AUTH_TOKEN=sk-litellm\n');
        const saved = process.env.MEMINDEX_ENV_FILE;
        delete process.env.MEMINDEX_ENV_FILE;
        try {
          const { value, warnings } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

          expect(value.MEMINDEX_MODEL).toBe('claude-haiku-4-5-20251001');
          expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
          expect(migrationWarnings(warnings)).toEqual([]);
        } finally {
          if (saved !== undefined) process.env.MEMINDEX_ENV_FILE = saved;
          rmSync(envPath, { force: true });
        }
      });

      it('keeps the pinned model when the process environment points at a gateway', () => {
        const raw = JSON.stringify({ MEMINDEX_MODEL: 'claude-haiku-4-5-20251001' });
        writeFileSync(settingsPath, raw);
        const saved = process.env.ANTHROPIC_BASE_URL;
        process.env.ANTHROPIC_BASE_URL = 'https://gateway.example.test/anthropic';
        try {
          const { value, warnings } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

          expect(value.MEMINDEX_MODEL).toBe('claude-haiku-4-5-20251001');
          expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
          expect(migrationWarnings(warnings)).toEqual([]);
        } finally {
          if (saved === undefined) delete process.env.ANTHROPIC_BASE_URL;
          else process.env.ANTHROPIC_BASE_URL = saved;
        }
      });

      it('still migrates a pinned model with an empty process gateway URL', () => {
        writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_MODEL: 'claude-haiku-4-5-20251001' }));
        process.env.ANTHROPIC_BASE_URL = '';

        const { value } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

        expect(value.MEMINDEX_MODEL).toBe('haiku');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).MEMINDEX_MODEL).toBe('haiku');
      });

      it('still moves an install whose .env has an empty ANTHROPIC_BASE_URL', () => {
        writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_MODEL: 'claude-haiku-4-5-20251001' }));
        const envPath = join(dirname(settingsPath), '.env');
        writeFileSync(envPath, 'ANTHROPIC_BASE_URL=\nANTHROPIC_API_KEY=sk-ant-test\n');
        const saved = process.env.MEMINDEX_ENV_FILE;
        delete process.env.MEMINDEX_ENV_FILE;
        try {
          const { value } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

          expect(value.MEMINDEX_MODEL).toBe('haiku');
          expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).MEMINDEX_MODEL).toBe('haiku');
        } finally {
          if (saved !== undefined) process.env.MEMINDEX_ENV_FILE = saved;
          rmSync(envPath, { force: true });
        }
      });

      it('never touches a gateway .env saved with a BOM', () => {
        const raw = JSON.stringify({ MEMINDEX_MODEL: 'claude-haiku-4-5-20251001' });
        writeFileSync(settingsPath, raw);
        const envPath = join(dirname(settingsPath), '.env');
        writeFileSync(envPath, '\uFEFFANTHROPIC_BASE_URL=http://127.0.0.1:4000\n');
        const saved = process.env.MEMINDEX_ENV_FILE;
        delete process.env.MEMINDEX_ENV_FILE;
        try {
          const { value } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

          expect(value.MEMINDEX_MODEL).toBe('claude-haiku-4-5-20251001');
          expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
        } finally {
          if (saved !== undefined) process.env.MEMINDEX_ENV_FILE = saved;
          rmSync(envPath, { force: true });
        }
      });

      it('rewrites in memory only when read-only', () => {
        const raw = JSON.stringify({ MEMINDEX_MODEL: 'claude-haiku-4-5-20251001' });
        writeFileSync(settingsPath, raw);

        const value = SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true });

        expect(value.MEMINDEX_MODEL).toBe('haiku');
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
      });
    });

    describe('file does not exist', () => {
      it('persists the explicit worker port on a fresh install', () => {
        const previousPort = process.env.MEMINDEX_WORKER_PORT;
        process.env.MEMINDEX_WORKER_PORT = '43872';
        try {
          SettingsDefaultsManager.loadFromFile(settingsPath);

          const saved = JSON.parse(readFileSync(settingsPath, 'utf8'));
          expect(saved.MEMINDEX_WORKER_PORT).toBe('43872');
          expect(saved.MEMINDEX_QUEUE_REDIS_PREFIX).toBe('memindex_43872');
        } finally {
          if (previousPort === undefined) delete process.env.MEMINDEX_WORKER_PORT;
          else process.env.MEMINDEX_WORKER_PORT = previousPort;
        }
      });

      it('does not persist a launcher-injected worker port as user configuration', () => {
        const previousPort = process.env.MEMINDEX_WORKER_PORT;
        const previousInjected = process.env.MEMINDEX_WORKER_PORT_FROM_LAUNCHER;
        process.env.MEMINDEX_WORKER_PORT = '43872';
        process.env.MEMINDEX_WORKER_PORT_FROM_LAUNCHER = '1';
        try {
          const loaded = SettingsDefaultsManager.loadFromFile(settingsPath);

          expect(loaded.MEMINDEX_WORKER_PORT).toBe('43872');
          const saved = JSON.parse(readFileSync(settingsPath, 'utf8'));
          expect(saved.MEMINDEX_WORKER_PORT).not.toBe('43872');
          expect(saved.MEMINDEX_QUEUE_REDIS_PREFIX).not.toBe('memindex_43872');
        } finally {
          if (previousPort === undefined) delete process.env.MEMINDEX_WORKER_PORT;
          else process.env.MEMINDEX_WORKER_PORT = previousPort;
          if (previousInjected === undefined) delete process.env.MEMINDEX_WORKER_PORT_FROM_LAUNCHER;
          else process.env.MEMINDEX_WORKER_PORT_FROM_LAUNCHER = previousInjected;
        }
      });

      it('should create file with defaults when file does not exist', () => {
        expect(existsSync(settingsPath)).toBe(false);

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(existsSync(settingsPath)).toBe(true);
        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });

      it('should write valid JSON to the created file', () => {
        SettingsDefaultsManager.loadFromFile(settingsPath);

        const content = readFileSync(settingsPath, 'utf-8');
        expect(() => JSON.parse(content)).not.toThrow();
      });

      it('should create the settings file as owner-readable only', () => {
        if (process.platform === 'win32') return;
        SettingsDefaultsManager.loadFromFile(settingsPath);
        expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
      });

      it('should write pretty-printed JSON (2-space indent)', () => {
        SettingsDefaultsManager.loadFromFile(settingsPath);

        const content = readFileSync(settingsPath, 'utf-8');
        expect(content).toContain('\n');
        expect(content).toContain('  "MEMINDEX_MODEL"');
      });

      it('should write all default keys to the file', () => {
        SettingsDefaultsManager.loadFromFile(settingsPath);

        const content = readFileSync(settingsPath, 'utf-8');
        const parsed = JSON.parse(content);
        const defaults = SettingsDefaultsManager.getAllDefaults();

        for (const key of Object.keys(defaults)) {
          expect(parsed).toHaveProperty(key);
        }
      });
    });

    describe('directory does not exist', () => {
      it('should create directory and file when parent directory does not exist', () => {
        const nestedPath = join(tempDir, 'nested', 'deep', 'settings.json');
        expect(existsSync(join(tempDir, 'nested'))).toBe(false);

        const result = SettingsDefaultsManager.loadFromFile(nestedPath);

        expect(existsSync(join(tempDir, 'nested', 'deep'))).toBe(true);
        expect(existsSync(nestedPath)).toBe(true);
        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });

      it('should create deeply nested directories recursively', () => {
        const deepPath = join(tempDir, 'a', 'b', 'c', 'd', 'e', 'settings.json');

        SettingsDefaultsManager.loadFromFile(deepPath);

        expect(existsSync(join(tempDir, 'a', 'b', 'c', 'd', 'e'))).toBe(true);
        expect(existsSync(deepPath)).toBe(true);
      });
    });

    describe('file exists with valid content', () => {
      it('should return parsed content when file has valid JSON', () => {
        const customSettings = {
          MEMINDEX_MODEL: 'custom-model',
          MEMINDEX_WORKER_PORT: '12345',
        };
        writeFileSync(settingsPath, JSON.stringify(customSettings));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result.MEMINDEX_MODEL).toBe('custom-model');
        expect(result.MEMINDEX_WORKER_PORT).toBe('12345');
      });

      it('should merge file settings with defaults for missing keys', () => {
        const partialSettings = {
          MEMINDEX_MODEL: 'partial-model',
        };
        writeFileSync(settingsPath, JSON.stringify(partialSettings));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);
        const defaults = SettingsDefaultsManager.getAllDefaults();

        expect(result.MEMINDEX_MODEL).toBe('partial-model');
        expect(result.MEMINDEX_WORKER_PORT).toBe(defaults.MEMINDEX_WORKER_PORT);
        expect(result.MEMINDEX_WORKER_HOST).toBe(defaults.MEMINDEX_WORKER_HOST);
        expect(result.MEMINDEX_LOG_LEVEL).toBe(defaults.MEMINDEX_LOG_LEVEL);
      });

      it('should not modify existing file when loading', () => {
        const customSettings = {
          MEMINDEX_MODEL: 'do-not-change',
          CUSTOM_KEY: 'should-persist',
        };
        writeFileSync(settingsPath, JSON.stringify(customSettings, null, 2));
        const originalContent = readFileSync(settingsPath, 'utf-8');

        SettingsDefaultsManager.loadFromFile(settingsPath);

        const afterContent = readFileSync(settingsPath, 'utf-8');
        expect(afterContent).toBe(originalContent);
      });

      it('should handle all settings keys correctly', () => {
        const fullSettings = SettingsDefaultsManager.getAllDefaults();
        fullSettings.MEMINDEX_MODEL = 'all-keys-model';
        fullSettings.MEMINDEX_PROVIDER = 'gemini';
        writeFileSync(settingsPath, JSON.stringify(fullSettings));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result.MEMINDEX_MODEL).toBe('all-keys-model');
        expect(result.MEMINDEX_PROVIDER).toBe('gemini');
      });

      describe('JSON primitives in settings.json', () => {
        it('should read an unquoted boolean false as "false"', () => {
          writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CHROMA_ENABLED: false }));

          const result = SettingsDefaultsManager.loadFromFile(settingsPath);

          expect(result.MEMINDEX_CHROMA_ENABLED).toBe('false');
        });

        it('should read an unquoted boolean true as "true"', () => {
          writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CHROMA_ENABLED: true }));

          const result = SettingsDefaultsManager.loadFromFile(settingsPath);

          expect(result.MEMINDEX_CHROMA_ENABLED).toBe('true');
        });

        it('should leave the file untouched so the user keeps their own spelling', () => {
          writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CHROMA_ENABLED: false }, null, 2));
          const originalContent = readFileSync(settingsPath, 'utf-8');

          SettingsDefaultsManager.loadFromFile(settingsPath);

          expect(readFileSync(settingsPath, 'utf-8')).toBe(originalContent);
        });

        it('should leave a JSON number alone, as the deadline migrations expect', () => {
          writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_LLM_TIMEOUT_MS: 90000 }));

          const result = SettingsDefaultsManager.loadFromFile(settingsPath);

          expect(result.MEMINDEX_LLM_TIMEOUT_MS).toEqual(90000);
        });

        it('should pass string values through unchanged', () => {
          writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'false' }));

          const result = SettingsDefaultsManager.loadFromFile(settingsPath);

          expect(result.MEMINDEX_CHROMA_ENABLED).toBe('false');
        });

        it('should coerce a boolean nested under the legacy env wrapper', () => {
          writeFileSync(settingsPath, JSON.stringify({ env: { MEMINDEX_CHROMA_ENABLED: false } }));

          const result = SettingsDefaultsManager.loadFromFile(settingsPath);

          expect(result.MEMINDEX_CHROMA_ENABLED).toBe('false');
        });
      });
    });

    describe('file exists but is empty or corrupt', () => {
      it('should return defaults when file is empty', () => {
        writeFileSync(settingsPath, '');

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });

      it('should return defaults when file contains invalid JSON', () => {
        writeFileSync(settingsPath, 'not valid json {{{{');

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });

      it('should return defaults when file contains only whitespace', () => {
        writeFileSync(settingsPath, '   \n\t  ');

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });

      it('should return defaults when file contains null', () => {
        writeFileSync(settingsPath, 'null');

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });

      it('should return defaults when file contains array instead of object', () => {
        writeFileSync(settingsPath, '["array", "not", "object"]');

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });

      it('should return defaults when file contains primitive value', () => {
        writeFileSync(settingsPath, '"just a string"');

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });
    });

    describe('nested schema migration', () => {
      it('should migrate old nested { env: {...} } schema to flat schema', () => {
        const nestedSettings = {
          env: {
            MEMINDEX_MODEL: 'nested-model',
            MEMINDEX_WORKER_PORT: '54321',
          },
        };
        writeFileSync(settingsPath, JSON.stringify(nestedSettings));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result.MEMINDEX_MODEL).toBe('nested-model');
      expect(result.MEMINDEX_WORKER_PORT).toBe('54321');
    });

      it('should auto-migrate file from nested to flat schema', () => {
        const nestedSettings = {
          env: {
            MEMINDEX_MODEL: 'migrated-model',
          },
        };
        writeFileSync(settingsPath, JSON.stringify(nestedSettings));

        SettingsDefaultsManager.loadFromFile(settingsPath);

        const content = readFileSync(settingsPath, 'utf-8');
        const parsed = JSON.parse(content);
        expect(parsed.env).toBeUndefined();
        expect(parsed.MEMINDEX_MODEL).toBe('migrated-model');
      });

      it('retains the env wrapper when it has root peers, and reads settings from it', () => {
        const wrapped = {
          theme: 'dark',
          permissions: { defaultMode: 'auto' },
          env: {
            MEMINDEX_MODEL: 'wrapped-model',
          },
        };
        writeFileSync(settingsPath, JSON.stringify(wrapped));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result.MEMINDEX_MODEL).toBe('wrapped-model');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))).toEqual(wrapped);
      });

      it('reads the real env values when an old viewer left masked root copies beside a wrapped document', () => {
        const wrapped = {
          theme: 'dark',
          MEMINDEX_OPENROUTER_API_KEY: '****',
          MEMINDEX_CLOUD_SYNC_TOKEN: '',
          MEMINDEX_CLOUD_SYNC_USER_ID: '',
          MEMINDEX_CLOUD_SYNC_HUB_URL: '',
          env: {
            MEMINDEX_OPENROUTER_API_KEY: 'sk-or-v1-real',
            MEMINDEX_CLOUD_SYNC_TOKEN: 'sync-token',
            MEMINDEX_CLOUD_SYNC_USER_ID: 'user-1',
            MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://sync.example',
          },
        };
        writeFileSync(settingsPath, JSON.stringify(wrapped));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath, false);

        expect(result.MEMINDEX_OPENROUTER_API_KEY).toBe('sk-or-v1-real');
        expect(result.MEMINDEX_CLOUD_SYNC_TOKEN).toBe('sync-token');
        expect(result.MEMINDEX_CLOUD_SYNC_USER_ID).toBe('user-1');
        expect(result.MEMINDEX_CLOUD_SYNC_HUB_URL).toBe('https://sync.example');
      });

      it('flattens an old viewer\'s wrapped document with no real peers, keeping the env values and dropping the stale copies', () => {
        writeFileSync(settingsPath, JSON.stringify({
          MEMINDEX_OPENROUTER_API_KEY: '****',
          env: { MEMINDEX_OPENROUTER_API_KEY: 'sk-or-v1-real', MEMINDEX_MODEL: 'env-model' },
        }));

        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false).MEMINDEX_OPENROUTER_API_KEY).toBe('sk-or-v1-real');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))).toEqual({
          MEMINDEX_OPENROUTER_API_KEY: 'sk-or-v1-real',
          MEMINDEX_MODEL: 'env-model',
        });
      });

      it('reads root memindex keys when the env block beside them only holds Claude Code settings', () => {
        writeFileSync(settingsPath, JSON.stringify({
          MEMINDEX_MODEL: 'root-model',
          env: { CLAUDE_CODE_PATH: '~/bin/claude' },
        }));

        expect(SettingsDefaultsManager.loadFromFile(settingsPath).MEMINDEX_MODEL).toBe('root-model');
      });

      it('should not overwrite the settings file when env is an array containing ["sentinel"]', () => {
        const original = JSON.stringify({ env: ['sentinel'], MEMINDEX_MODEL: 'keep-me' });
        writeFileSync(settingsPath, original);

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        const after = readFileSync(settingsPath, 'utf-8');
        const parsed = JSON.parse(after);
        expect(Array.isArray(parsed)).toBe(false);
        expect(parsed.env).toEqual(['sentinel']);
        expect(parsed.MEMINDEX_MODEL).toBe('keep-me');
        expect(result.MEMINDEX_MODEL).toBe('keep-me');
      });

      it('should preserve an object-valued env setting across repeated loads', () => {
        const nestedValue = { enabled: true, sources: ['local'] };
        writeFileSync(settingsPath, JSON.stringify({
          env: {
            env: nestedValue,
            MEMINDEX_MODEL: 'nested-model',
          },
        }));

        SettingsDefaultsManager.loadFromFile(settingsPath);
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).env).toEqual(nestedValue);

        SettingsDefaultsManager.loadFromFile(settingsPath);
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).env).toEqual(nestedValue);
      });

      it('should preserve peer root keys instead of flattening a mixed nested document', () => {
        const nestedSettings = {
          theme: 'dark',
          permissions: { defaultMode: 'auto' },
          env: {
            MEMINDEX_MODEL: 'nested-model',
          },
        };
        writeFileSync(settingsPath, JSON.stringify(nestedSettings));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result.MEMINDEX_MODEL).toBe('nested-model');
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(parsed.theme).toBe('dark');
        expect(parsed.permissions).toEqual({ defaultMode: 'auto' });
        expect(parsed.env.MEMINDEX_MODEL).toBe('nested-model');
      });
    });

    describe('cloud sync hub URL', () => {
      it.each([
        'https://sync.example.test',
        'https://sync-hub.black-pond-afbb.workers.dev',
      ])('leaves the stored hub URL %s as written', (hubUrl) => {
        const raw = JSON.stringify({ MEMINDEX_CLOUD_SYNC_HUB_URL: hubUrl, MEMINDEX_CLOUD_SYNC_TOKEN: 'tok' });
        writeFileSync(settingsPath, raw);

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);
        expect(result.MEMINDEX_CLOUD_SYNC_HUB_URL).toBe(hubUrl);
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
      });
    });

    describe('retired OpenRouter default model migration', () => {
      const RETIRED = 'xiaomi/mimo-v2-flash:free';
      const CURRENT = SettingsDefaultsManager.getAllDefaults().MEMINDEX_OPENROUTER_MODEL;

      function migrationWarnings(warnings: string[]): string[] {
        return warnings.filter((line) => line.includes('retired default'));
      }

      it('ships a default that is not itself retired', () => {
        expect(CURRENT).toBe('meta/muse-ember-1.1:free');
        expect(CURRENT).not.toBe(RETIRED);
      });

      it('keeps the viewer and openclaw installer copies of the default in sync', () => {
        expect(VIEWER_DEFAULT_SETTINGS.MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);

        const installer = readFileSync(new URL('../../integrations/openclaw/install.sh', import.meta.url), 'utf-8');
        const installerModels = [
          ...installer.matchAll(/MEMINDEX_OPENROUTER_MODEL(?::| =) '([^']+)'/g),
          ...installer.matchAll(/provider_display="OpenRouter \(([^)]+)\)"/g),
        ].map((match) => match[1]);
        expect(installerModels).toEqual([CURRENT, CURRENT, CURRENT]);
      });

      it.each([
        ['blank', { MEMINDEX_OPENROUTER_BASE_URL: '' }],
        ['missing', {}],
        ['openrouter.ai', { MEMINDEX_OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1' }],
      ])('moves the retired default to the current one once when the base URL is %s', (_label, baseUrl) => {
        writeFileSync(settingsPath, JSON.stringify({
          MEMINDEX_PROVIDER: 'openrouter',
          MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal',
          MEMINDEX_OPENROUTER_MODEL: RETIRED,
          ...baseUrl,
        }));

        const first = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

        expect(first.value.MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(parsed.MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);
        expect(parsed.MEMINDEX_OPENROUTER_API_KEY).toBe('sk-or-personal');
        expect(parsed.MEMINDEX_PROVIDER).toBe('openrouter');
        const [logLine, ...extra] = migrationWarnings(first.warnings);
        expect(extra).toEqual([]);
        expect(logLine).toContain(`${RETIRED} to ${CURRENT}`);
        expect(logLine).toContain(settingsPath);

        const second = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));
        expect(second.value.MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);
        expect(migrationWarnings(second.warnings)).toEqual([]);
      });

      it('moves a saved cohere/north-mini-code:free default once and keeps the key (#7179)', () => {
        writeFileSync(settingsPath, JSON.stringify({
          MEMINDEX_PROVIDER: 'openrouter',
          MEMINDEX_OPENROUTER_API_KEY: 'sk-or-personal',
          MEMINDEX_OPENROUTER_MODEL: 'cohere/north-mini-code:free',
        }));

        const first = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));

        expect(first.value.MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);
        const [logLine, ...extra] = migrationWarnings(first.warnings);
        expect(extra).toEqual([]);
        expect(logLine).toContain('cohere/north-mini-code:free to meta/muse-ember-1.1:free');
        expect(logLine).toContain(settingsPath);

        expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).MEMINDEX_OPENROUTER_API_KEY).toBe('sk-or-personal');
        const second = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath));
        expect(second.value.MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);
        expect(migrationWarnings(second.warnings)).toEqual([]);
      });

      it.each([
        'https://api.deepseek.com',
        'http://localhost:1234/v1',
        'https://openrouter.ai.evil.example/v1',
        'https://gateway.example.com/proxy/openrouter.ai/v1',
      ])('leaves the model alone on the custom endpoint %s', (baseUrl) => {
        const raw = JSON.stringify({
          MEMINDEX_OPENROUTER_BASE_URL: baseUrl,
          MEMINDEX_OPENROUTER_MODEL: RETIRED,
        });
        writeFileSync(settingsPath, raw);

        const result = SettingsDefaultsManager.loadFromFile(settingsPath, false);

        expect(result.MEMINDEX_OPENROUTER_MODEL).toBe(RETIRED);
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
      });

      it.each([
        ['a different model', 'anthropic/claude-haiku-4.5'],
        ['a fallback list led by the retired id', [RETIRED, 'vendor/backup-model:free']],
        ['a comma list led by the retired id', `${RETIRED},vendor/backup-model:free`],
      ])('leaves %s chosen by the user untouched', (_label, model) => {
        const raw = JSON.stringify({
          MEMINDEX_OPENROUTER_BASE_URL: '',
          MEMINDEX_OPENROUTER_MODEL: model,
        });
        writeFileSync(settingsPath, raw);

        const result = SettingsDefaultsManager.loadFromFile(settingsPath, false);

        expect(result.MEMINDEX_OPENROUTER_MODEL).toEqual(model as string);
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
      });

      it('keeps the peer root keys of a nested settings file', () => {
        writeFileSync(settingsPath, JSON.stringify({
          env: { MEMINDEX_OPENROUTER_MODEL: RETIRED },
          hooks: { SessionStart: [] },
        }));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath, false);

        expect(result.MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(parsed.env.MEMINDEX_OPENROUTER_MODEL).toBe(CURRENT);
        expect(parsed.hooks).toEqual({ SessionStart: [] });
      });
    });

    describe('note-writer conversation budget migration', () => {
      const KEY = 'MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS';

      it('seeds a fresh settings file with a 100000-character conversation budget', () => {
        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false)[KEY]).toBe('100000');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe('100000');
      });

      it('moves the old 400000-character default and persists the move', () => {
        writeFileSync(settingsPath, JSON.stringify({ [KEY]: '400000', MEMINDEX_PROVIDER: 'openrouter' }));

        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false)[KEY]).toBe('100000');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))).toEqual({
          [KEY]: '100000', MEMINDEX_PROVIDER: 'openrouter',
        });
        expect(existsSync(join(tempDir, '.settings.json.observer-conversation-budget-migrated-v1'))).toBe(true);
      });

      it.each(['50000', '250000', '800000', 400000])('preserves a customised budget of %s', (value) => {
        const raw = JSON.stringify({ [KEY]: value });
        writeFileSync(settingsPath, raw);

        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false)[KEY]).toEqual(value as string);
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
      });

      it.each([
        ['after migrating the old default', { [KEY]: '400000' }],
        ['after seeing a customised value', { [KEY]: '250000' }],
        ['after seeing an unset value', {}],
        ['after creating fresh settings', null],
      ])('does not repeat the move %s', (_label, initial) => {
        if (initial !== null) writeFileSync(settingsPath, JSON.stringify(initial));
        SettingsDefaultsManager.loadFromFile(settingsPath, false);

        writeFileSync(settingsPath, JSON.stringify({ [KEY]: '400000' }));

        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false)[KEY]).toBe('400000');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe('400000');
      });

      it('does not consume the move or write settings during a read-only load', () => {
        const raw = JSON.stringify({ [KEY]: '400000' });
        writeFileSync(settingsPath, raw);

        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true })[KEY]).toBe('100000');
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
        expect(readdirSync(tempDir)).toEqual(['settings.json']);

        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false)[KEY]).toBe('100000');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe('100000');
      });

      it('keeps the move separate for each settings file', () => {
        SettingsDefaultsManager.loadFromFile(settingsPath, false);
        const otherPath = join(tempDir, 'other-settings.json');
        writeFileSync(otherPath, JSON.stringify({ [KEY]: '400000' }));

        expect(SettingsDefaultsManager.loadFromFile(otherPath, false)[KEY]).toBe('100000');
        expect(JSON.parse(readFileSync(otherPath, 'utf-8'))[KEY]).toBe('100000');
      });

      it('preserves nested settings and peer keys while moving the old default', () => {
        writeFileSync(settingsPath, JSON.stringify({ env: { [KEY]: '400000' }, hooks: { SessionStart: [] } }));

        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false)[KEY]).toBe('100000');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))).toEqual({
          env: { [KEY]: '100000' }, hooks: { SessionStart: [] },
        });
      });

      it('honors an environment override without persisting it over the migrated default', () => {
        writeFileSync(settingsPath, JSON.stringify({ [KEY]: '400000' }));
        process.env[KEY] = '200000';

        expect(SettingsDefaultsManager.loadFromFile(settingsPath)[KEY]).toBe('200000');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe('100000');
      });
    });

    describe('redaction default migration', () => {
      const KEY = 'MEMINDEX_REDACT_ENABLED';

      it('enables redaction in a fresh settings file', () => {
        expect(SettingsDefaultsManager.loadFromFile(settingsPath)[KEY]).toBe('true');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe('true');
      });

      it('enables redaction once in a file written with the old defaults', () => {
        writeFileSync(settingsPath, JSON.stringify({ [KEY]: 'false', MEMINDEX_PROVIDER: 'openrouter' }));
        expect(SettingsDefaultsManager.loadFromFile(settingsPath)[KEY]).toBe('true');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))).toEqual({
          [KEY]: 'true', MEMINDEX_PROVIDER: 'openrouter',
        });
      });

      it.each(['false', false])('preserves a later opt-out written as %s', (value) => {
        writeFileSync(settingsPath, JSON.stringify({ [KEY]: 'false' }));
        SettingsDefaultsManager.loadFromFile(settingsPath);
        writeFileSync(settingsPath, JSON.stringify({ [KEY]: value }));
        expect(SettingsDefaultsManager.loadFromFile(settingsPath)[KEY]).toBe('false');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe(value);
      });

      it('preserves an opt-out after creating a fresh settings file', () => {
        SettingsDefaultsManager.loadFromFile(settingsPath);
        writeFileSync(settingsPath, JSON.stringify({ [KEY]: 'false' }));
        expect(SettingsDefaultsManager.loadFromFile(settingsPath)[KEY]).toBe('false');
      });

      it('keeps the migration separate for each settings file', () => {
        SettingsDefaultsManager.loadFromFile(settingsPath);
        const otherPath = join(tempDir, 'other-settings.json');
        writeFileSync(otherPath, JSON.stringify({ [KEY]: 'false' }));
        expect(SettingsDefaultsManager.loadFromFile(otherPath)[KEY]).toBe('true');
      });

      it('preserves nested settings and peer keys during the migration', () => {
        writeFileSync(settingsPath, JSON.stringify({ env: { [KEY]: 'false' }, hooks: {} }));
        expect(SettingsDefaultsManager.loadFromFile(settingsPath)[KEY]).toBe('true');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))).toEqual({ env: { [KEY]: 'true' }, hooks: {} });
      });

      it('does not consume the one-time migration during a read-only load', () => {
        const raw = JSON.stringify({ [KEY]: 'false' });
        writeFileSync(settingsPath, raw);
        expect(SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true })[KEY]).toBe('true');
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
        expect(SettingsDefaultsManager.loadFromFile(settingsPath)[KEY]).toBe('true');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe('true');
      });

      it.each([null, 'false'])('honors the environment opt-out with initial setting %s', (initial) => {
        if (initial !== null) writeFileSync(settingsPath, JSON.stringify({ [KEY]: initial }));
        process.env[KEY] = 'false';
        expect(SettingsDefaultsManager.loadFromFile(settingsPath)[KEY]).toBe('false');
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe('true');
      });
    });

    describe.each([
      ['MEMINDEX_LLM_TIMEOUT_MS'],
      ['MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS'],
    ] as const)('raised deadline default migration: %s', (KEY) => {
      const LEGACY = '30000';
      const CURRENT = SettingsDefaultsManager.getAllDefaults()[KEY];

      function migrationWarnings(warnings: string[]): string[] {
        return warnings.filter((line) => line.includes(KEY));
      }

      it('ships the raised 180s default', () => {
        expect(CURRENT).toBe('180000');
      });

      it('moves the seeded 30000 to the current default once, with one log line', () => {
        writeFileSync(settingsPath, JSON.stringify({
          MEMINDEX_PROVIDER: 'openrouter',
          [KEY]: LEGACY,
        }));

        const first = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath, false));

        expect(first.value[KEY]).toBe(CURRENT);
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(parsed[KEY]).toBe(CURRENT);
        expect(parsed.MEMINDEX_PROVIDER).toBe('openrouter');
        const [logLine, ...extra] = migrationWarnings(first.warnings);
        expect(extra).toEqual([]);
        expect(logLine).toContain(`30000ms default to ${CURRENT}ms`);
        expect(logLine).toContain(settingsPath);

        const second = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath, false));
        expect(second.value[KEY]).toBe(CURRENT);
        expect(migrationWarnings(second.warnings)).toEqual([]);
      });

      it.each([
        ['a raised deadline', '120000'],
        ['a lowered deadline', '15000'],
        ['a deadline written as a JSON number', 90000],
        ['the legacy value hand-written as a JSON number', 30000],
      ])('leaves %s chosen by the user untouched', (_label, value) => {
        const raw = JSON.stringify({ [KEY]: value });
        writeFileSync(settingsPath, raw);

        const { value: result, warnings } = captureWarnings(
          () => SettingsDefaultsManager.loadFromFile(settingsPath, false),
        );

        expect(result[KEY]).toEqual(value as string);
        expect(readFileSync(settingsPath, 'utf-8')).toBe(raw);
        expect(migrationWarnings(warnings)).toEqual([]);
      });

      it('rewrites the file owner-only', () => {
        if (process.platform === 'win32') return;
        writeFileSync(settingsPath, JSON.stringify({ [KEY]: LEGACY }));
        chmodSync(settingsPath, 0o644);

        SettingsDefaultsManager.loadFromFile(settingsPath, false);

        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe(CURRENT);
        expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
      });

      it('keeps the peer root keys of a nested settings file', () => {
        writeFileSync(settingsPath, JSON.stringify({
          env: { [KEY]: LEGACY },
          hooks: { SessionStart: [] },
        }));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath, false);

        expect(result[KEY]).toBe(CURRENT);
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(parsed.env[KEY]).toBe(CURRENT);
        expect(parsed.hooks).toEqual({ SessionStart: [] });
      });

      it.each([
        ['after the seeded value was moved', JSON.stringify({ [KEY]: LEGACY })],
        ['on an install that never held the old default', JSON.stringify({ [KEY]: '120000' })],
        ['on a settings file created fresh', null],
      ])('keeps a 30000 the user sets %s', (_label, initial) => {
        if (initial !== null) writeFileSync(settingsPath, initial);
        SettingsDefaultsManager.loadFromFile(settingsPath, false);

        writeFileSync(settingsPath, JSON.stringify({ [KEY]: LEGACY }));
        const { value, warnings } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath, false));

        expect(value[KEY]).toBe(LEGACY);
        expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))[KEY]).toBe(LEGACY);
        expect(migrationWarnings(warnings)).toEqual([]);
      });

      it('warns once per process when the move cannot be saved, and still uses the new default', () => {
        if (process.platform === 'win32' || process.getuid?.() === 0) return;
        const storeDir = join(tempDir, 'read-only-store');
        mkdirSync(storeDir);
        const storedSettings = join(storeDir, 'settings.json');
        const raw = JSON.stringify({ [KEY]: LEGACY });
        writeFileSync(storedSettings, raw);
        symlinkSync(storedSettings, settingsPath);
        chmodSync(storeDir, 0o555);
        try {
          const loads = [1, 2, 3].map(() => captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath, false)));

          for (const { value } of loads) expect(value[KEY]).toBe(CURRENT);
          const failures = loads.flatMap(({ warnings }) => migrationWarnings(warnings));
          expect(failures).toHaveLength(1);
          expect(failures[0]).toContain('Failed to migrate');
          expect(readFileSync(storedSettings, 'utf-8')).toBe(raw);
        } finally {
          chmodSync(storeDir, 0o755);
        }
      });
    });

    it('moves both seeded deadlines in one load', () => {
      writeFileSync(settingsPath, JSON.stringify({
        MEMINDEX_PROVIDER: 'openrouter',
        MEMINDEX_LLM_TIMEOUT_MS: '30000',
        MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: '30000',
      }));

      const { value, warnings } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath, false));

      expect(value.MEMINDEX_LLM_TIMEOUT_MS).toBe('180000');
      expect(value.MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS).toBe('180000');
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(parsed).toEqual({
        MEMINDEX_PROVIDER: 'openrouter',
        MEMINDEX_LLM_TIMEOUT_MS: '180000',
        MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: '180000',
      });
      expect(warnings.filter((line) => line.includes('Migrated MEMINDEX_'))).toHaveLength(2);
    });

    describe('edge cases', () => {
      it('should handle empty object in file', () => {
        writeFileSync(settingsPath, '{}');

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result).toEqual(SettingsDefaultsManager.getAllDefaults());
      });

      it('should ignore unknown keys in file', () => {
        const settingsWithUnknown = {
          MEMINDEX_MODEL: 'known-model',
          UNKNOWN_KEY: 'should-be-ignored',
          ANOTHER_UNKNOWN: 12345,
        };
        writeFileSync(settingsPath, JSON.stringify(settingsWithUnknown));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result.MEMINDEX_MODEL).toBe('known-model');
        expect((result as Record<string, unknown>).UNKNOWN_KEY).toBeUndefined();
      });

      it('loads an old settings file that still holds the removed Grok Bot and CCS Align keys', () => {
        const removed = {
          MEMINDEX_GROK_BOT_AWARENESS_ENABLED: 'true',
          MEMINDEX_GROK_BOT_AWARENESS_AGENT_IDS: '11111111-2222-4333-8444-555555555555',
          MEMINDEX_GROK_BOT_AWARENESS_TRIGGER_TYPES: 'decision,bugfix',
          MEMINDEX_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS: '',
          MEMINDEX_GROK_BOT_INJECT_ENABLED: true,
          MEMINDEX_GROK_BOT_INJECT_AGENT_IDS: '*',
          MEMINDEX_GROK_BOT_INJECT_TIER: 'episode',
          MEMINDEX_GROK_BOT_INJECT_WINDOW: 80,
          MEMINDEX_GROK_BOT_INJECT_FALLBACK: 'house',
          MEMINDEX_GROK_BOT_INJECT_PLATFORM_SOURCE: '',
          MEMINDEX_GROK_BOT_INJECT_PROJECTS_BY_AGENT: '',
          MEMINDEX_GROK_BOT_INJECT_MAX_LINE_CHARS: '160',
          MEMINDEX_GROK_BOT_INJECT_DEBOUNCE_MS: '1500',
          MEMINDEX_GROK_BOT_INJECT_STANDING_LINE: '',
          MEMINDEX_CCS_ALIGN_ENABLED: 'true',
          MEMINDEX_CCS_ALIGN_VIEWER_IDS: 'ccs-align',
          MEMINDEX_CCS_ALIGN_TRIGGER_TYPES: 'decision',
          MEMINDEX_CCS_ALIGN_PATCH_SHADOWS: 'false',
        };
        const content = JSON.stringify({ ...removed, MEMINDEX_MODEL: 'kept-model', MEMINDEX_WORKER_PORT: '41234' }, null, 2);
        writeFileSync(settingsPath, content);

        const { value: result, warnings } = captureWarnings(() => SettingsDefaultsManager.loadFromFile(settingsPath, false));

        expect(warnings).toEqual([]);
        expect(result).toEqual({ ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_MODEL: 'kept-model', MEMINDEX_WORKER_PORT: '41234' });
        for (const key of Object.keys(removed)) expect(result).not.toHaveProperty(key);
        expect(readFileSync(settingsPath, 'utf-8')).toBe(content);
      });

      it('should handle file with BOM', () => {
        const bom = '\uFEFF';
        const settings = { MEMINDEX_MODEL: 'bom-model' };
        writeFileSync(settingsPath, bom + JSON.stringify(settings));

        const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result).toBeDefined();
      });

      it('should read BOM-prefixed flat settings through install helpers', () => {
        writeFileSync(settingsPath, '\uFEFF' + JSON.stringify({
          env: {
            MEMINDEX_PROVIDER: 'gemini',
          },
        }));

        const result = readFlatSettings(settingsPath);

        expect(result?.MEMINDEX_PROVIDER).toBe('gemini');
      });

      it('should create defaults without leaving atomic temp files behind', () => {
        expect(existsSync(settingsPath)).toBe(false);

        SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(existsSync(settingsPath)).toBe(true);
        expect(readdirSync(tempDir).filter(name => name.endsWith('.tmp'))).toEqual([]);
      });
    });
  });

  describe('stdout discipline', () => {
    it('should not write to stdout when creating the settings file', () => {
      const stdoutCalls: unknown[][] = [];
      const originalLog = console.log;
      console.log = (...args: unknown[]) => { stdoutCalls.push(args); };
      try {
        expect(existsSync(settingsPath)).toBe(false);
        SettingsDefaultsManager.loadFromFile(settingsPath);
        expect(existsSync(settingsPath)).toBe(true);
        expect(stdoutCalls).toEqual([]);
      } finally {
        console.log = originalLog;
      }
    });

    it('should not write to stdout when migrating a nested-schema file', () => {
      writeFileSync(settingsPath, JSON.stringify({ env: { MEMINDEX_MODEL: 'nested-model' } }));
      const stdoutCalls: unknown[][] = [];
      const originalLog = console.log;
      console.log = (...args: unknown[]) => { stdoutCalls.push(args); };
      try {
        SettingsDefaultsManager.loadFromFile(settingsPath);
        expect(stdoutCalls).toEqual([]);
      } finally {
        console.log = originalLog;
      }
    });
  });

  describe('getAllDefaults', () => {
    it('should return a copy of defaults', () => {
      const defaults1 = SettingsDefaultsManager.getAllDefaults();
      const defaults2 = SettingsDefaultsManager.getAllDefaults();

      expect(defaults1).toEqual(defaults2);
      expect(defaults1).not.toBe(defaults2); 
    });

    it('should include all expected keys', () => {
      const defaults = SettingsDefaultsManager.getAllDefaults();

      expect(defaults.MEMINDEX_MODEL).toBeDefined();
      expect(defaults.MEMINDEX_WORKER_PORT).toBeDefined();
      expect(defaults.MEMINDEX_WORKER_HOST).toBeDefined();

      expect(defaults.MEMINDEX_PROVIDER).toBeDefined();
      expect(defaults.MEMINDEX_GEMINI_API_KEY).toBeDefined();
      expect(defaults.MEMINDEX_OPENROUTER_API_KEY).toBeDefined();

      expect(defaults.MEMINDEX_DATA_DIR).toBeDefined();
      expect(defaults.MEMINDEX_LOG_LEVEL).toBeDefined();
      expect(Object.keys(defaults).some(key => /TELEGRAM|GROK_BOT_|CCS_ALIGN_/.test(key))).toBe(false);
    });

    it('MEMINDEX_CLAUDE_CONFIG_DIR defaults to empty string', () => {
      expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_CLAUDE_CONFIG_DIR).toBe('');
    });

    it('cloud sync content flush knobs default to 40 ops / 90s', () => {
      const defaults = SettingsDefaultsManager.getAllDefaults();
      expect(defaults.MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE).toBe('40');
      expect(defaults.MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS).toBe('90000');
    });

    it('a fresh install has cloud sync off and nothing pointing at a hosted service', () => {
      const defaults = SettingsDefaultsManager.getAllDefaults();
      expect(defaults.MEMINDEX_CLOUD_SYNC_HUB_URL).toBe('');
      expect(defaults.MEMINDEX_CLOUD_SYNC_TOKEN).toBe('');
      expect(defaults.MEMINDEX_CLOUD_SYNC_USER_ID).toBe('');
    });

    it('a settings file written on first load has cloud sync off too', () => {
      const result = SettingsDefaultsManager.loadFromFile(settingsPath);
      expect(result.MEMINDEX_CLOUD_SYNC_HUB_URL).toBe('');
    });
  });

  describe('get', () => {
    it('should return default value for key', () => {
      expect(SettingsDefaultsManager.get('MEMINDEX_MODEL')).toBe('haiku');
      const expectedPort = SettingsDefaultsManager.getAllDefaults().MEMINDEX_WORKER_PORT;
      expect(SettingsDefaultsManager.get('MEMINDEX_WORKER_PORT')).toBe(expectedPort);
    });

    it('expands a leading ~ in MEMINDEX_DATA_DIR from the environment', () => {
      process.env.MEMINDEX_DATA_DIR = '~/x';
      expect(SettingsDefaultsManager.get('MEMINDEX_DATA_DIR')).toBe(join(homedir(), 'x'));
    });
  });

  describe('getInt', () => {
    it('should return integer value for numeric string', () => {
      const expectedPort = Number(SettingsDefaultsManager.getAllDefaults().MEMINDEX_WORKER_PORT);
      expect(SettingsDefaultsManager.getInt('MEMINDEX_WORKER_PORT')).toBe(expectedPort);
      expect(SettingsDefaultsManager.getInt('MEMINDEX_CONTEXT_OBSERVATIONS')).toBe(50);
    });
  });

  describe('environment variable overrides', () => {
    const originalEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
      originalEnv.MEMINDEX_WORKER_PORT = process.env.MEMINDEX_WORKER_PORT;
      originalEnv.MEMINDEX_MODEL = process.env.MEMINDEX_MODEL;
      originalEnv.MEMINDEX_LOG_LEVEL = process.env.MEMINDEX_LOG_LEVEL;
    });

    afterEach(() => {
      if (originalEnv.MEMINDEX_WORKER_PORT === undefined) {
        delete process.env.MEMINDEX_WORKER_PORT;
      } else {
        process.env.MEMINDEX_WORKER_PORT = originalEnv.MEMINDEX_WORKER_PORT;
      }
      if (originalEnv.MEMINDEX_MODEL === undefined) {
        delete process.env.MEMINDEX_MODEL;
      } else {
        process.env.MEMINDEX_MODEL = originalEnv.MEMINDEX_MODEL;
      }
      if (originalEnv.MEMINDEX_LOG_LEVEL === undefined) {
        delete process.env.MEMINDEX_LOG_LEVEL;
      } else {
        process.env.MEMINDEX_LOG_LEVEL = originalEnv.MEMINDEX_LOG_LEVEL;
      }
    });

    it('should prioritize env var over file setting', () => {
      const fileSettings = {
        MEMINDEX_WORKER_PORT: '12345',
      };
      writeFileSync(settingsPath, JSON.stringify(fileSettings));
      process.env.MEMINDEX_WORKER_PORT = '54321';

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

        expect(result.MEMINDEX_WORKER_PORT).toBe('54321');
      });

    it('keeps a wrapped document with a root peer intact, including a nested setting named env', () => {
      const wrapped = {
        theme: 'dark',
        env: { env: 'keep-me', MEMINDEX_MODEL: 'nested-model' },
      };
      writeFileSync(settingsPath, JSON.stringify(wrapped));

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(result.MEMINDEX_MODEL).toBe('nested-model');
      expect(JSON.parse(readFileSync(settingsPath, 'utf-8'))).toEqual(wrapped);
    });

    it('should prioritize env var over default', () => {
      process.env.MEMINDEX_WORKER_PORT = '99999';

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(result.MEMINDEX_WORKER_PORT).toBe('99999');
    });

    it('MEMINDEX_CLAUDE_CONFIG_DIR: file value is honored, and env overrides the file', () => {
      const originalConfigDirEnv = process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
      try {
        delete process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
        writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CLAUDE_CONFIG_DIR: '/from/file' }));

        expect(SettingsDefaultsManager.loadFromFile(settingsPath).MEMINDEX_CLAUDE_CONFIG_DIR).toBe('/from/file');

        process.env.MEMINDEX_CLAUDE_CONFIG_DIR = '/from/env';
        expect(SettingsDefaultsManager.loadFromFile(settingsPath).MEMINDEX_CLAUDE_CONFIG_DIR).toBe('/from/env');
      } finally {
        if (originalConfigDirEnv === undefined) {
          delete process.env.MEMINDEX_CLAUDE_CONFIG_DIR;
        } else {
          process.env.MEMINDEX_CLAUDE_CONFIG_DIR = originalConfigDirEnv;
        }
      }
    });

    it('should use file setting when env var is not set', () => {
      const fileSettings = {
        MEMINDEX_WORKER_PORT: '11111',
      };
      writeFileSync(settingsPath, JSON.stringify(fileSettings));
      delete process.env.MEMINDEX_WORKER_PORT;

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(result.MEMINDEX_WORKER_PORT).toBe('11111');
    });

    it('should apply env var override even on file parse error', () => {
      writeFileSync(settingsPath, 'invalid json {{{');
      process.env.MEMINDEX_WORKER_PORT = '88888';

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(result.MEMINDEX_WORKER_PORT).toBe('88888');
    });

    it('should apply multiple env var overrides', () => {
      const fileSettings = {
        MEMINDEX_WORKER_PORT: '12345',
        MEMINDEX_MODEL: 'file-model',
        MEMINDEX_LOG_LEVEL: 'DEBUG',
      };
      writeFileSync(settingsPath, JSON.stringify(fileSettings));

      process.env.MEMINDEX_WORKER_PORT = '54321';
      process.env.MEMINDEX_MODEL = 'env-model';

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(result.MEMINDEX_WORKER_PORT).toBe('54321');
      expect(result.MEMINDEX_MODEL).toBe('env-model');
      expect(result.MEMINDEX_LOG_LEVEL).toBe('DEBUG'); 
    });

    it('should document priority: env > file > defaults', () => {
      const defaults = SettingsDefaultsManager.getAllDefaults();

      const fileSettings = {
        MEMINDEX_WORKER_PORT: '22222',
      };
      writeFileSync(settingsPath, JSON.stringify(fileSettings));

      process.env.MEMINDEX_WORKER_PORT = '33333';

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      const expectedDefault = SettingsDefaultsManager.getAllDefaults().MEMINDEX_WORKER_PORT;
      expect(defaults.MEMINDEX_WORKER_PORT).toBe(expectedDefault); 
      expect(result.MEMINDEX_WORKER_PORT).toBe('33333'); 
    });
  });

  describe('MEMINDEX_WORKER_HOST localhost normalization (#2992)', () => {
    let originalHostEnv: string | undefined;

    beforeEach(() => {
      originalHostEnv = process.env.MEMINDEX_WORKER_HOST;
      delete process.env.MEMINDEX_WORKER_HOST;
    });

    afterEach(() => {
      if (originalHostEnv === undefined) {
        delete process.env.MEMINDEX_WORKER_HOST;
      } else {
        process.env.MEMINDEX_WORKER_HOST = originalHostEnv;
      }
    });

    it('should normalize a file value of localhost to 127.0.0.1', () => {
      writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_WORKER_HOST: 'localhost' }));

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(result.MEMINDEX_WORKER_HOST).toBe('127.0.0.1');
    });

    it('should normalize an env override of localhost to 127.0.0.1', () => {
      process.env.MEMINDEX_WORKER_HOST = 'localhost';

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(result.MEMINDEX_WORKER_HOST).toBe('127.0.0.1');
    });

    it('should normalize localhost through get() when set via env', () => {
      process.env.MEMINDEX_WORKER_HOST = 'localhost';

      expect(SettingsDefaultsManager.get('MEMINDEX_WORKER_HOST')).toBe('127.0.0.1');
    });

    it('should normalize when env overrides are skipped', () => {
      writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_WORKER_HOST: 'localhost' }));

      const result = SettingsDefaultsManager.loadFromFile(settingsPath, false);

      expect(result.MEMINDEX_WORKER_HOST).toBe('127.0.0.1');
    });

    it('should pass through non-localhost hosts unchanged', () => {
      writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_WORKER_HOST: '0.0.0.0' }));

      const result = SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(result.MEMINDEX_WORKER_HOST).toBe('0.0.0.0');
    });

    it('should not rewrite the settings file when normalizing', () => {
      const content = JSON.stringify({ MEMINDEX_WORKER_HOST: 'localhost' }, null, 2);
      writeFileSync(settingsPath, content);

      SettingsDefaultsManager.loadFromFile(settingsPath);

      expect(readFileSync(settingsPath, 'utf-8')).toBe(content);
    });
  });

  describe('MEMINDEX_CHROMA_UVX_PATH (#4195)', () => {
    const fileUvx = 'C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\Python\\Python313\\Scripts\\uvx.exe';
    const envUvx = 'D:\\Tools\\uv\\uvx.exe';
    let originalUvxEnv: string | undefined;

    beforeEach(() => {
      originalUvxEnv = process.env.MEMINDEX_CHROMA_UVX_PATH;
      delete process.env.MEMINDEX_CHROMA_UVX_PATH;
    });

    afterEach(() => {
      if (originalUvxEnv === undefined) {
        delete process.env.MEMINDEX_CHROMA_UVX_PATH;
      } else {
        process.env.MEMINDEX_CHROMA_UVX_PATH = originalUvxEnv;
      }
    });

    it('defaults to empty, so uv\'s usual install folders are searched', () => {
      expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_CHROMA_UVX_PATH).toBe('');
    });

    it('reads the path from settings.json, spaces included', () => {
      writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CHROMA_UVX_PATH: fileUvx }));

      expect(SettingsDefaultsManager.loadFromFile(settingsPath).MEMINDEX_CHROMA_UVX_PATH).toBe(fileUvx);
    });

    it('lets the environment variable override settings.json', () => {
      writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_CHROMA_UVX_PATH: fileUvx }));
      process.env.MEMINDEX_CHROMA_UVX_PATH = envUvx;

      expect(SettingsDefaultsManager.loadFromFile(settingsPath).MEMINDEX_CHROMA_UVX_PATH).toBe(envUvx);
    });
  });
});

describe('Chroma resource-pacing defaults', () => {
  it('paces bulk backfill at a 1:1 duty cycle by default', () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO).toBe('1');
  });

  it('starts chroma-mcp at niceness 10 by default', () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_CHROMA_PROCESS_NICE).toBe('10');
  });
});

describe('Chroma embedding function default', () => {
  it('keeps chroma-mcp\'s own default so existing installs are unchanged', () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_CHROMA_EMBEDDING_FUNCTION).toBe('default');
  });
});

describe('Chroma observation fact mode default', () => {
  it('keeps one document per fact so existing installs are unchanged', () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_CHROMA_FACT_MODE).toBe('separate');
  });
});

describe('cloud sync live-updates setting', () => {
  it('MEMINDEX_CLOUD_SYNC_WS is on by default, and the client falls back to polling when the hub has no live updates', () => {
    expect(SettingsDefaultsManager.get('MEMINDEX_CLOUD_SYNC_WS')).toBe('true');
  });
});

describe('transcript-watch config path follows the data dir', () => {
  const keys = ['MEMINDEX_DATA_DIR', 'MEMINDEX_TRANSCRIPTS_CONFIG_PATH'] as const;
  let saved: Record<string, string | undefined>;
  let tempDir: string;
  let settingsPath: string;
  const legacyDefault = SettingsDefaultsManager.getAllDefaults().MEMINDEX_TRANSCRIPTS_CONFIG_PATH;

  beforeEach(() => {
    saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    for (const key of keys) delete process.env[key];
    tempDir = join(tmpdir(), `transcripts-path-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    settingsPath = join(tempDir, 'settings.json');
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    removeTree(tempDir, tmpdir());
  });

  it('resolves under MEMINDEX_DATA_DIR from the environment', () => {
    process.env.MEMINDEX_DATA_DIR = join(tempDir, 'env-data');
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    expect(settings.MEMINDEX_TRANSCRIPTS_CONFIG_PATH).toBe(join(tempDir, 'env-data', 'transcript-watch.json'));
  });

  it('resolves under MEMINDEX_DATA_DIR from settings.json, also when the file persisted the old default', () => {
    const dataDir = join(tempDir, 'file-data');
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_DATA_DIR: dataDir, MEMINDEX_TRANSCRIPTS_CONFIG_PATH: legacyDefault }));
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    expect(settings.MEMINDEX_TRANSCRIPTS_CONFIG_PATH).toBe(join(dataDir, 'transcript-watch.json'));
  });

  it('expands a ~ data dir from the environment to an absolute path under home', () => {
    process.env.MEMINDEX_DATA_DIR = '~/x';
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    expect(settings.MEMINDEX_TRANSCRIPTS_CONFIG_PATH).toBe(join(homedir(), 'x', 'transcript-watch.json'));
  });

  it('expands a ~ data dir from settings.json to an absolute path under home', () => {
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_DATA_DIR: '~/x', MEMINDEX_TRANSCRIPTS_CONFIG_PATH: legacyDefault }));
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    expect(settings.MEMINDEX_TRANSCRIPTS_CONFIG_PATH).toBe(join(homedir(), 'x', 'transcript-watch.json'));
  });

  it('keeps an explicitly configured path', () => {
    const custom = join(tempDir, 'custom', 'watch.json');
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_DATA_DIR: join(tempDir, 'file-data'), MEMINDEX_TRANSCRIPTS_CONFIG_PATH: custom }));
    expect(SettingsDefaultsManager.loadFromFile(settingsPath).MEMINDEX_TRANSCRIPTS_CONFIG_PATH).toBe(custom);
  });

  it('is unchanged for the default data dir', () => {
    expect(SettingsDefaultsManager.loadFromFile(settingsPath).MEMINDEX_TRANSCRIPTS_CONFIG_PATH).toBe(legacyDefault);
  });
});

describe('Chroma --exclude-newer default', () => {
  it('seeds the --exclude-newer sentinel, not a date, so the release cutoff keeps moving (#3610)', () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_CHROMA_EXCLUDE_NEWER).toBe('default');
  });
});
