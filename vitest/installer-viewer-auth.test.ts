import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const terminal = vi.hoisted(() => ({ output: '' }));

vi.mock('@clack/prompts', async importOriginal => {
  const real = await importOriginal<typeof import('@clack/prompts')>();
  const { Writable } = await import('node:stream');
  const output = Object.assign(new Writable({
    write(chunk, _encoding, callback) { terminal.output += chunk.toString(); callback(); },
  }), { columns: 80, isTTY: true });
  return {
    ...real,
    tasks: vi.fn(async () => {}),
    intro: vi.fn(), outro: vi.fn(),
    note: vi.fn((message, title) => real.note(message, title, { output })),
    confirm: vi.fn(async () => false),
    select: vi.fn(async () => 'leave-enabled'),
  };
});
vi.mock('../src/npx-cli/banner', () => ({ playBanner: async () => {} }));
// The copy tasks are stubbed, so there is no installed hook-runner bundle to point hooks at.
vi.mock('../src/npx-cli/install/migrate-hook-commands', () => ({ migrateInstalledHookCommands: vi.fn(() => []) }));
vi.mock('../src/npx-cli/utils/paths', async importOriginal => ({
  ...await importOriginal<typeof import('../src/npx-cli/utils/paths')>(),
  readPluginVersion: () => '1.0.0',
}));

const priorTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
let dataDir: string;
beforeAll(() => {
  const root = path.resolve('.scratch/auth-tests');
  mkdirSync(root, { recursive: true });
  const fixture = mkdtempSync(path.join(root, 'installer-'));
  dataDir = path.join(fixture, 'data');
  mkdirSync(dataDir);
  vi.stubEnv('MEMINDEX_DATA_DIR', dataDir);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(fixture, 'claude'));
  vi.stubEnv('DO_NOT_TRACK', '1');
  writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
    MEMINDEX_WORKER_AUTOSTART: 'false',
    MEMINDEX_WORKER_HOST: '127.0.0.1',
    MEMINDEX_WORKER_PORT: '38777',
  }));
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
});
afterAll(() => {
  if (priorTTY) Object.defineProperty(process.stdin, 'isTTY', priorTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('prints the viewer address without the secret, creates the secret once and keeps it on reinstall', async () => {
  const { runInstallCommand } = await import('../src/npx-cli/commands/install');
  const { readWorkerSecret } = await import('../src/shared/worker-auth');
  const prompts = await import('@clack/prompts');
  vi.spyOn(console, 'log').mockImplementation((...args) => { terminal.output += args.join(' ') + '\n'; });
  const http = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No worker should be contacted'));
  expect(existsSync(path.join(dataDir, 'worker-secret'))).toBe(false);
  let firstSecret: string | undefined;
  for (let run = 0; run < 2; run++) {
    terminal.output = '';
    vi.mocked(prompts.note).mockClear();
    await runInstallCommand({ ide: 'claude-code', runtime: 'worker', provider: 'claude', model: 'claude-haiku-4-5-20251001', noAutoStart: true });
    const nextSteps = vi.mocked(prompts.note).mock.calls.find(([, title]) => title === 'Next Steps')?.[0];
    expect(nextSteps).toContain('autostart skipped');
    expect(terminal.output).toContain('http://127.0.0.1:38777');
    expect(terminal.output).toContain('npx memindex viewer');
    expect(terminal.output).not.toContain('worker-secret');
    const secret = readWorkerSecret(dataDir);
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    expect(terminal.output).not.toContain(secret);
    if (firstSecret) expect(secret).toBe(firstSecret);
    else firstSecret = secret!;
  }
  expect(http).not.toHaveBeenCalled();
});
