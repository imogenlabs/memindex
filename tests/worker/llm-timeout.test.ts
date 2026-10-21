import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolveLlmTimeoutMs, resolveFieldOptimizeTimeoutMs, withRetry } from '../../src/services/worker/retry.js';
import { DEADLINE_EXCEEDED_CODE, isClassified } from '../../src/services/worker/provider-errors.js';
import { DEFAULT_LLM_TIMEOUT_MS, SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { FIELD_OPTIMIZE_TIMEOUT_MS } from '../../src/services/worker/field-optimizer.js';

let settingsDir: string;
let settingsPath: string;

beforeEach(() => {
  settingsDir = mkdtempSync(join(tmpdir(), 'llm-timeout-'));
  settingsPath = join(settingsDir, 'settings.json');
  writeFileSync(settingsPath, '{}');
});

afterEach(() => {
  rmSync(settingsDir, { recursive: true, force: true });
});

function writeSettings(settings: Record<string, unknown>): void {
  writeFileSync(settingsPath, JSON.stringify(settings));
}

describe('resolveLlmTimeoutMs', () => {
  it('defaults to 180s when nothing is configured', () => {
    expect(DEFAULT_LLM_TIMEOUT_MS).toBe(180_000);
    expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(180_000);
  });

  it('moves an install seeded with the old 30s default onto the new deadline', () => {
    writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: '30000' });
    expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(DEFAULT_LLM_TIMEOUT_MS);
    expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).MEMINDEX_LLM_TIMEOUT_MS)
      .toBe(String(DEFAULT_LLM_TIMEOUT_MS));
  });

  it('keeps an explicitly chosen shorter deadline', () => {
    writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: '15000' });
    expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(15_000);
  });

  it('reads settings.json when the env var is unset', () => {
    writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: '120000' });
    expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(120_000);
  });

  it('lets the env var override settings.json', () => {
    writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: '120000' });
    expect(resolveLlmTimeoutMs({ MEMINDEX_LLM_TIMEOUT_MS: '45000' }, settingsPath)).toBe(45_000);
  });

  it('validates a settings.json value like an env value', () => {
    writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: '90000ms' });
    expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(DEFAULT_LLM_TIMEOUT_MS);
  });

  it('honors a numeric settings.json value like its string form', () => {
    writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: 90000 });
    expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(90_000);
  });

  it('falls back without throwing on an out-of-range number or a non-string, non-number value', () => {
    for (const value of [300001, 499, true]) {
      writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: value });
      expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(DEFAULT_LLM_TIMEOUT_MS);
    }
  });

  it('falls back on an array or an object value', () => {
    for (const value of [[90000], { ms: 90000 }]) {
      writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: value });
      expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(DEFAULT_LLM_TIMEOUT_MS);
    }
  });

  it('takes a value inside the shared 500..300000 bounds', () => {
    expect(resolveLlmTimeoutMs({ MEMINDEX_LLM_TIMEOUT_MS: '90000' }, settingsPath)).toBe(90_000);
    expect(resolveLlmTimeoutMs({ MEMINDEX_LLM_TIMEOUT_MS: '500' }, settingsPath)).toBe(500);
    expect(resolveLlmTimeoutMs({ MEMINDEX_LLM_TIMEOUT_MS: '300000' }, settingsPath)).toBe(300_000);
  });

  it('falls back to the default rather than trusting a value out of range', () => {
    for (const value of ['0', '-1', '499', '300001', 'abc', '', '90000ms']) {
      expect(resolveLlmTimeoutMs({ MEMINDEX_LLM_TIMEOUT_MS: value }, settingsPath)).toBe(DEFAULT_LLM_TIMEOUT_MS);
    }
  });
});

describe('resolveFieldOptimizeTimeoutMs', () => {
  it('defaults to 180s, the same per-request deadline as the observer request', () => {
    expect(resolveFieldOptimizeTimeoutMs({}, settingsPath)).toBe(180_000);
    expect(FIELD_OPTIMIZE_TIMEOUT_MS).toBe(DEFAULT_LLM_TIMEOUT_MS);
  });

  it('falls back to the same value the settings default ships', () => {
    expect(String(FIELD_OPTIMIZE_TIMEOUT_MS)).toBe(
      SettingsDefaultsManager.getAllDefaults().MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS,
    );
  });

  it('moves an install seeded with the old 30s budget onto the new default', () => {
    writeSettings({ MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: '30000' });
    expect(resolveFieldOptimizeTimeoutMs({}, settingsPath)).toBe(180_000);
    expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS).toBe('180000');
  });

  it('keeps an explicitly chosen shorter budget', () => {
    writeSettings({ MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: '15000' });
    expect(resolveFieldOptimizeTimeoutMs({}, settingsPath)).toBe(15_000);
  });

  it('reads settings.json when the env var is unset', () => {
    writeSettings({ MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: '120000' });
    expect(resolveFieldOptimizeTimeoutMs({}, settingsPath)).toBe(120_000);
  });

  it('lets the env var override settings.json', () => {
    writeSettings({ MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: '120000' });
    expect(resolveFieldOptimizeTimeoutMs({ MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: '45000' }, settingsPath)).toBe(45_000);
  });

  it('honors a numeric settings.json value and rejects a typo', () => {
    writeSettings({ MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: 90000 });
    expect(resolveFieldOptimizeTimeoutMs({}, settingsPath)).toBe(90_000);
    writeSettings({ MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: '90000ms' });
    expect(resolveFieldOptimizeTimeoutMs({}, settingsPath)).toBe(180_000);
  });

  it('falls back to the default rather than trusting a value out of range', () => {
    for (const value of ['0', '-1', '499', '300001', 'abc', '', '90000ms']) {
      expect(resolveFieldOptimizeTimeoutMs({ MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: value }, settingsPath)).toBe(180_000);
    }
  });

  it('resolves independently of MEMINDEX_LLM_TIMEOUT_MS', () => {
    writeSettings({ MEMINDEX_LLM_TIMEOUT_MS: '120000' });
    expect(resolveFieldOptimizeTimeoutMs({}, settingsPath)).toBe(180_000);
    expect(resolveLlmTimeoutMs({}, settingsPath)).toBe(120_000);
  });
});

describe('per-attempt deadline', () => {
  it('does not retry a request that blew the deadline', async () => {
    let attempts = 0;
    const started = Date.now();
    await expect(
      withRetry(
        async signal => {
          attempts += 1;
          await new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('The operation was aborted.')), { once: true });
          });
          return 'unreachable';
        },
        { label: 'probe', perAttemptTimeoutMs: 20, maxRetries: 2 },
      ),
    ).rejects.toThrow(/per-attempt deadline/);
    expect(attempts).toBe(1);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('classifies an expired deadline as transient', async () => {
    const error = await withRetry(
      signal => new Promise<string>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('The operation was aborted.')), { once: true });
      }),
      { label: 'probe', perAttemptTimeoutMs: 20, maxRetries: 0 },
    ).catch((err: unknown) => err);

    expect(isClassified(error)).toBe(true);
    expect(isClassified(error) && error.kind).toBe('transient');
    expect((error as Error).message).toMatch(/exceeded the 20ms per-attempt deadline/);
  });

  it('marks an expired deadline with its own code and remedy', async () => {
    const error = await withRetry(
      signal => new Promise<string>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('The operation was aborted.')), { once: true });
      }),
      { label: 'probe', perAttemptTimeoutMs: 20, maxRetries: 0 },
    ).catch((err: unknown) => err);

    expect(isClassified(error) && error.code).toBe(DEADLINE_EXCEEDED_CODE);
    expect(isClassified(error) && error.action).toContain('Raise MEMINDEX_LLM_TIMEOUT_MS');
    expect((error as Error).message).not.toContain('Raise MEMINDEX_LLM_TIMEOUT_MS');
  });

  it('points the remedy at the environment when the env var overrides settings.json', async () => {
    const expire = () => withRetry(
      signal => new Promise<string>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('The operation was aborted.')), { once: true });
      }),
      { label: 'probe', perAttemptTimeoutMs: 20, maxRetries: 0 },
    ).catch((err: unknown) => err);
    const prior = process.env.MEMINDEX_LLM_TIMEOUT_MS;
    try {
      delete process.env.MEMINDEX_LLM_TIMEOUT_MS;
      const fromSettings = await expire();
      expect(isClassified(fromSettings) && fromSettings.action).toContain('in ~/.memindex/settings.json');
      expect(isClassified(fromSettings) && fromSettings.action).not.toContain('environment');

      process.env.MEMINDEX_LLM_TIMEOUT_MS = '120000';
      const fromEnv = await expire();
      expect(isClassified(fromEnv) && fromEnv.action).toContain('Raise MEMINDEX_LLM_TIMEOUT_MS');
      expect(isClassified(fromEnv) && fromEnv.action).toContain('set in your environment, which overrides ~/.memindex/settings.json');
      expect(isClassified(fromEnv) && fromEnv.action).not.toContain('in ~/.memindex/settings.json');
    } finally {
      if (prior === undefined) delete process.env.MEMINDEX_LLM_TIMEOUT_MS;
      else process.env.MEMINDEX_LLM_TIMEOUT_MS = prior;
    }
  });

  it('does not retry an ambiguous network failure in place', async () => {
    let attempts = 0;
    await expect(withRetry(
      async () => {
        attempts += 1;
        if (attempts < 2) throw new Error('socket hang up');
        return 'ok';
      },
      { label: 'probe', perAttemptTimeoutMs: 5_000, maxRetries: 2, baseDelayMs: 1 },
    )).rejects.toThrow('socket hang up');
    expect(attempts).toBe(1);
  });
});
