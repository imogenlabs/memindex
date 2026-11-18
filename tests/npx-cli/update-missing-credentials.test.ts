import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

if (process.env.MEMINDEX_UPDATE_KEYS_FIXTURE !== import.meta.path) {
  it('runs interactive update credential cases in an isolated process', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'memindex-update-keys-'));
    try {
      const child = Bun.spawnSync({
        cmd: [process.execPath, 'test', import.meta.path], cwd: join(import.meta.dir, '..', '..'),
        env: { ...process.env, MEMINDEX_UPDATE_KEYS_FIXTURE: import.meta.path,
          MEMINDEX_UPDATE_KEYS_ROOT: fixture, MEMINDEX_DATA_DIR: fixture },
        stdout: 'pipe', stderr: 'pipe', timeout: 30_000,
      });
      if (child.exitCode !== 0) throw new Error(child.stdout.toString() + child.stderr.toString());
      expect(child.exitCode).toBe(0);
    } finally { removeTree(fixture, tmpdir()); }
  });
} else {
  const fixture = process.env.MEMINDEX_UPDATE_KEYS_ROOT!;
  const keys = ['MEMINDEX_DATA_DIR', 'MEMINDEX_ENV_FILE', 'MEMINDEX_GEMINI_API_KEY',
    'MEMINDEX_GEMINI_API_KEYS', 'MEMINDEX_OPENROUTER_API_KEY', 'MEMINDEX_OPENROUTER_API_KEYS'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  process.env.MEMINDEX_DATA_DIR = fixture;
  process.env.MEMINDEX_ENV_FILE = join(fixture, '.env');
  const priorTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  const prompts = { ...await import('@clack/prompts') };
  let answer: string | symbol = 'new-provider-key';
  const questions: string[] = [];
  mock.module('@clack/prompts', () => ({ ...prompts, isCancel: (value: unknown) => typeof value === 'symbol', password: async (input: { message: string }) => {
    questions.push(input.message); return answer;
  } }));
  const { completeUpdateProviderSetup } = await import('../../src/npx-cli/commands/install.js');
  const { USER_SETTINGS_PATH } = await import('../../src/shared/paths.js');
  const read = () => JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf8'));
  beforeEach(() => { questions.length = 0; answer = 'new-provider-key'; });
  afterAll(() => {
    mock.module('@clack/prompts', () => prompts);
    if (priorTTY) Object.defineProperty(process.stdin, 'isTTY', priorTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  });

  describe('update repairs only the missing provider credential', () => {
    for (const provider of ['gemini', 'openrouter'] as const) {
      it(`keeps ${provider} model, endpoint and sync account while repairing its key`, async () => {
        const settings = { MEMINDEX_PROVIDER: provider, MEMINDEX_MODEL: 'keep-model',
          MEMINDEX_OPENROUTER_BASE_URL: 'https://personal.example.test/v1',
          MEMINDEX_CLOUD_SYNC_TOKEN: 'keep-sync', MEMINDEX_CLOUD_SYNC_USER_ID: 'keep-user' };
        writeFileSync(USER_SETTINGS_PATH, JSON.stringify(settings));
        await completeUpdateProviderSetup({ update: true, provider, providerSource: 'persisted' });
        const keyName = provider === 'gemini' ? 'MEMINDEX_GEMINI_API_KEY' : 'MEMINDEX_OPENROUTER_API_KEY';
        expect(read()).toMatchObject({ ...settings, [keyName]: 'new-provider-key' });
        expect(questions).toEqual([`Paste your ${provider === 'gemini' ? 'Gemini' : 'OpenRouter'} API key:`]);
        questions.length = 0;
        await completeUpdateProviderSetup({ update: true, provider, providerSource: 'persisted' });
        expect(questions).toEqual([]);
      });
    }

    it('keeps the provider and all saved fields on cancellation', async () => {
      const original = JSON.stringify({ MEMINDEX_PROVIDER: 'gemini', MEMINDEX_CLOUD_SYNC_TOKEN: 'keep-sync' });
      writeFileSync(USER_SETTINGS_PATH, original);
      answer = Symbol('cancel');
      await expect(completeUpdateProviderSetup({ update: true, provider: 'gemini', providerSource: 'persisted' }))
        .rejects.toThrow('Provider setup cancelled');
      expect(readFileSync(USER_SETTINGS_PATH, 'utf8')).toBe(original);
    });

    it('does not ask for a key already saved in the rotation pool', async () => {
      writeFileSync(USER_SETTINGS_PATH, JSON.stringify({ MEMINDEX_PROVIDER: 'gemini', MEMINDEX_GEMINI_API_KEYS: 'one,two' }));
      await completeUpdateProviderSetup({ update: true, provider: 'gemini', providerSource: 'persisted' });
      expect(questions).toEqual([]);
    });
  });
}
