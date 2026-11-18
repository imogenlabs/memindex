import { removeTree } from '../../src/shared/safe-remove.js';
import { dirname as removalParent } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { USER_SETTINGS_PATH } from '../../src/shared/paths.js';
import { prepareUpdateOptions, promptProvider, promptRuntime, validateNonInteractiveProvider, type InstallOptions } from '../../src/npx-cli/commands/install.js';
import { createInstallSummary, InstallAbortError } from '../../src/npx-cli/install/error-reporter.js';

const ENV_KEYS = [
  'MEMINDEX_ENV_FILE',
  'MEMINDEX_GEMINI_API_KEY', 'MEMINDEX_GEMINI_API_KEYS',
  'MEMINDEX_OPENROUTER_API_KEY', 'MEMINDEX_OPENROUTER_API_KEYS', 'MEMINDEX_OPENROUTER_BASE_URL',
];

async function runUpdateProviderStep(): Promise<{ provider: string; options: InstallOptions }> {
  const options: InstallOptions = { update: true };
  prepareUpdateOptions(options, false);
  validateNonInteractiveProvider(options, createInstallSummary());
  const provider = await promptProvider(options);
  return { provider, options };
}

function writeSettings(settings: Record<string, unknown>): string {
  mkdirSync(dirname(USER_SETTINGS_PATH), { recursive: true });
  const text = JSON.stringify(settings, null, 2);
  writeFileSync(USER_SETTINGS_PATH, text);
  return text;
}

describe('npx memindex update keeps the configured provider', () => {
  let priorSettings: string | undefined;
  let savedEnv: Record<string, string | undefined>;
  let envDir: string;

  beforeEach(() => {
    priorSettings = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf-8') : undefined;
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    envDir = mkdtempSync(join(tmpdir(), 'memindex-update-env-'));
    process.env.MEMINDEX_ENV_FILE = join(envDir, '.env');
  });

  afterEach(() => {
    if (priorSettings === undefined) rmSync(USER_SETTINGS_PATH, { force: true });
    else writeFileSync(USER_SETTINGS_PATH, priorSettings, 'utf-8');
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    removeTree(envDir, removalParent(envDir));
  });

  it('keeps openai-compatible and leaves the gateway and sync settings untouched', async () => {
    const before = writeSettings({
      MEMINDEX_PROVIDER: 'openai-compatible',
      MEMINDEX_OPENAI_COMPAT_PRESET: 'nvidia-nim',
      MEMINDEX_OPENAI_COMPAT_API_KEY: 'nvapi-test',
      MEMINDEX_CLOUD_SYNC_TOKEN: 'sync-token',
      MEMINDEX_CLOUD_SYNC_USER_ID: 'user-1',
      MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://hub.example.test',
      MEMINDEX_CLOUD_SYNC_DEVICE_ID: 'device-1',
    });

    const { provider, options } = await runUpdateProviderStep();

    expect(provider).toBe('openai-compatible');
    expect(options.providerSource).toBe('persisted');
    expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).toBe(before);
    expect(existsSync(process.env.MEMINDEX_ENV_FILE!)).toBe(false);
  });

  it('keeps openai-compatible without a key: a local server may take none', async () => {
    const before = writeSettings({
      MEMINDEX_PROVIDER: 'openai-compatible',
      MEMINDEX_OPENAI_COMPAT_PRESET: 'ollama',
    });

    const { provider } = await runUpdateProviderStep();

    expect(provider).toBe('openai-compatible');
    expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).toBe(before);
  });

  it('keeps codex, which signs in with its own login', async () => {
    writeSettings({ MEMINDEX_PROVIDER: 'codex' });
    expect((await runUpdateProviderStep()).provider).toBe('codex');
  });

  for (const [provider, poolKey] of [
    ['gemini', 'MEMINDEX_GEMINI_API_KEYS'],
    ['openrouter', 'MEMINDEX_OPENROUTER_API_KEYS'],
  ] as const) {
    it(`keeps ${provider} whose keys are all in the rotation pool`, async () => {
      const before = writeSettings({ MEMINDEX_PROVIDER: provider, [poolKey]: 'key-one\nkey-two' });

      const { provider: kept } = await runUpdateProviderStep();

      expect(kept).toBe(provider);
      expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).toBe(before);
    });
  }

  it('counts a pool kept in ~/.memindex/.env, as the worker does', async () => {
    writeFileSync(process.env.MEMINDEX_ENV_FILE!, 'GEMINI_API_KEYS=key-one,key-two\n');
    writeSettings({ MEMINDEX_PROVIDER: 'gemini' });

    expect((await runUpdateProviderStep()).provider).toBe('gemini');
  });

  it('counts a single key exported in the environment', async () => {
    process.env.MEMINDEX_GEMINI_API_KEY = 'AIza-exported';
    writeSettings({ MEMINDEX_PROVIDER: 'gemini' });

    expect((await runUpdateProviderStep()).provider).toBe('gemini');
  });

  it('still refuses a personal provider with no key anywhere', async () => {
    const before = writeSettings({ MEMINDEX_PROVIDER: 'gemini' });

    await expect(runUpdateProviderStep()).rejects.toBeInstanceOf(InstallAbortError);
    expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).toBe(before);
  });

  it('keeps the saved server runtime and its custom hosting settings on an unattended update', async () => {
    const before = writeSettings({
      MEMINDEX_RUNTIME: 'server',
      MEMINDEX_SERVER_URL: 'https://memory.example.test',
      MEMINDEX_SERVER_API_KEY: 'account-test-key',
      MEMINDEX_SERVER_PROJECT_ID: 'project-test',
    });

    expect(await promptRuntime({}, ['claude-code'])).toBe('server');
    expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).toBe(before);
  });

  it('keeps an explicitly saved worker runtime', async () => {
    const before = writeSettings({ MEMINDEX_RUNTIME: 'worker' });
    expect(await promptRuntime({}, ['claude-code'])).toBe('worker');
    expect(JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8'))).toEqual(JSON.parse(before));
  });

  it('uses the worker default when no valid runtime was saved', async () => {
    for (const value of [undefined, 'invalid-runtime']) {
      writeSettings(value === undefined ? {} : { MEMINDEX_RUNTIME: value });
      expect(await promptRuntime({}, ['claude-code'])).toBe('worker');
      expect(JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8')).MEMINDEX_RUNTIME).toBe('worker');
    }
  });

  it('honors an explicit worker override of the saved server runtime', async () => {
    writeSettings({ MEMINDEX_RUNTIME: 'server' });
    expect(await promptRuntime({ runtime: 'worker' }, ['claude-code'])).toBe('worker');
    expect(JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8')).MEMINDEX_RUNTIME).toBe('worker');
  });

  it('honors an explicit server override of the saved worker runtime', async () => {
    writeSettings({ MEMINDEX_RUNTIME: 'worker' });
    expect(await promptRuntime({ runtime: 'server', serverUrl: 'https://memory.example.test' }, ['claude-code'])).toBe('server');
    expect(JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8'))).toMatchObject({
      MEMINDEX_RUNTIME: 'server', MEMINDEX_SERVER_URL: 'https://memory.example.test',
    });
  });
  it('keeps a legacy default provider without inventing saved setup state', () => {
    const before = writeSettings({ MEMINDEX_CLOUD_SYNC_TOKEN: 'keep-sync' });
    const options: InstallOptions = { update: true };
    prepareUpdateOptions(options, true);
    expect(options).toMatchObject({ provider: 'claude', providerSource: 'persisted' });
    expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).toBe(before);
  });

  it('does not select a provider for a fresh unconfigured update', () => {
    writeSettings({});
    const options: InstallOptions = { update: true };
    prepareUpdateOptions(options, false);
    expect(options.provider).toBeUndefined();
  });

  it('honors an explicit update provider over the configured provider', () => {
    writeSettings({ MEMINDEX_PROVIDER: 'gemini' });
    const options: InstallOptions = { update: true, provider: 'codex', providerSource: 'flag' };
    prepareUpdateOptions(options, true);
    expect(options).toMatchObject({ provider: 'codex', providerSource: 'flag' });
  });

  for (const runtime of ['worker', 'server', 'server-beta']) {
    it(`updates the saved ${runtime} runtime without resetting its endpoint or credentials`, async () => {
      const before = writeSettings({ MEMINDEX_RUNTIME: runtime,
        MEMINDEX_SERVER_URL: 'https://memory.example.test', MEMINDEX_SERVER_API_KEY: 'keep-key' });
      expect(await promptRuntime({ update: true }, ['claude-code'])).toBe(runtime === 'worker' ? 'worker' : 'server');
      expect(readFileSync(USER_SETTINGS_PATH, 'utf-8')).toBe(before);
    });
  }

});
