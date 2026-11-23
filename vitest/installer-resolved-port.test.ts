import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const state = vi.hoisted(() => ({ output: '', settingsFile: '', result: 'ready' as 'ready' | 'warming' }));
vi.mock('@clack/prompts', async importOriginal => ({
  ...await importOriginal<typeof import('@clack/prompts')>(),
  tasks: async (tasks: { title: string; task: (message: (text: string) => void) => Promise<string> }[]) => {
    for (const task of tasks.filter(task => task.title === 'Starting worker daemon')) {
      const result = await task.task(text => { state.output += text + '\n'; });
      state.output += result + '\n';
    }
  },
  intro: () => {}, outro: () => {}, note: () => {},
  confirm: async () => false, select: async () => 'leave-enabled',
}));
vi.mock('../src/npx-cli/banner', () => ({ playBanner: async () => {} }));
vi.mock('../src/npx-cli/utils/paths', async importOriginal => ({
  ...await importOriginal<typeof import('../src/npx-cli/utils/paths')>(),
  readPluginVersion: () => '1.8.0',
}));
vi.mock('../src/npx-cli/install/migrate-hook-commands', () => ({ migrateInstalledHookCommands: () => [] }));
vi.mock('../src/services/install/shutdown-helper', () => ({
  shutdownWorkerAndWait: async () => ({ stopped: true, workerWasRunning: false }),
}));
vi.mock('../src/shared/worker-utils', async importOriginal => ({
  ...await importOriginal<typeof import('../src/shared/worker-utils')>(),
  resolveWorkerScript: () => ({ scriptPath: '/fixture/worker.cjs', version: '1.8.0' }),
}));
vi.mock('../src/services/worker-spawner', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/worker-spawner')>(),
  ensureWorkerStarted: async (_port: number, _script: string, options?: { onProgress?: (message: string) => void }) => {
    // Emulate the port setting seen by a fresh read after the real spawner
    // persists its fallback. The service regression exercises that real path.
    writeFileSync(state.settingsFile, JSON.stringify({ MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: '59346' }));
    options?.onProgress?.('Spawning worker on port 59346...');
    return state.result;
  },
}));

const priorTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
beforeAll(() => {
  const root = path.resolve('.scratch/auth-tests');
  mkdirSync(root, { recursive: true });
  const fixture = mkdtempSync(path.join(root, 'installer-port-'));
  const dataDir = path.join(fixture, 'data');
  mkdirSync(dataDir);
  state.settingsFile = path.join(dataDir, 'settings.json');
  vi.stubEnv('HOME', fixture);
  vi.stubEnv('MEMINDEX_DATA_DIR', dataDir);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(fixture, 'claude'));
  vi.stubEnv('DO_NOT_TRACK', '1');
  writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
    MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: '39038',
  }));
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
});
afterAll(() => {
  if (priorTTY) Object.defineProperty(process.stdin, 'isTTY', priorTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each([false, true])('install/update reports the resolved listener in every address (update: %s)', async update => {
  const { runInstallCommand } = await import('../src/npx-cli/commands/install');
  vi.spyOn(console, 'log').mockImplementation((...args) => { state.output += args.join(' ') + '\n'; });
  vi.spyOn(console, 'error').mockImplementation((...args) => { state.output += args.join(' ') + '\n'; });
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No real worker'));
  for (const result of ['ready', 'warming'] as const) {
    state.result = result;
    state.output = '';
    writeFileSync(state.settingsFile, JSON.stringify({ MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: '39038' }));
    await runInstallCommand({ ide: 'claude-code', runtime: 'worker', provider: 'claude', model: 'haiku', update });
    expect(state.output).toContain('Spawning worker on port 59346');
    expect(state.output).toContain(result === 'ready' ? 'Worker ready at http://localhost:59346' : 'Worker starting on port 59346');
    expect(state.output).toContain('http://127.0.0.1:59346');
    expect(state.output).not.toContain('39038');
  }
});
