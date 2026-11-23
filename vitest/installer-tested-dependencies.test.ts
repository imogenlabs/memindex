import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const state = vi.hoisted(() => ({ output: '', marketplace: '', installs: [] as string[], fail: false, includeRuntime: false }));
vi.mock('@clack/prompts', async importOriginal => {
  const real = await importOriginal<typeof import('@clack/prompts')>();
  return { ...real,
    tasks: async (tasks: { title: string; task: (message: (text: string) => void) => Promise<string> }[]) => {
      for (const task of tasks.filter(task => task.title === 'Installing marketplace dependencies'
        || (state.includeRuntime && task.title.startsWith('Setting up runtime')))) {
        const result = await task.task(text => { state.output += text + '\n'; });
        state.output += result + '\n';
      }
    },
    intro: () => {}, outro: (text: string) => { state.output += text + '\n'; }, note: () => {},
    confirm: async () => false, select: async () => 'leave-enabled',
    log: { ...real.log, error: (text: string) => { state.output += text + '\n'; } },
  };
});
vi.mock('../src/npx-cli/utils/paths', async importOriginal => ({
  ...await importOriginal<typeof import('../src/npx-cli/utils/paths')>(),
  readPluginVersion: () => '1.8.0', marketplaceDirectory: () => state.marketplace,
}));
vi.mock('../src/npx-cli/banner', () => ({ playBanner: async () => {} }));
vi.mock('../src/npx-cli/install/migrate-hook-commands', () => ({ migrateInstalledHookCommands: () => [] }));
vi.mock('../src/services/install/shutdown-helper', () => ({
  shutdownWorkerAndWait: async () => ({ stopped: true, workerWasRunning: false }),
}));
vi.mock('../src/npx-cli/install/setup-runtime', async importOriginal => ({
  ...await importOriginal<typeof import('../src/npx-cli/install/setup-runtime')>(),
  ensureBun: async () => ({ bunPath: '/fixture/bun', version: '1.4.4' }),
  ensureUv: async () => ({ version: 'not needed' }),
  isInstallCurrent: () => true,
  provisionTreeSitterCli: async () => true,
  installPluginDependencies: async (target: string) => {
    state.installs.push(target);
    if (state.fail && target === path.join(state.marketplace, 'plugin')) throw new Error('locked dependency download failed');
  },
}));
vi.mock('../src/npx-cli/install/npm-install-helper', async importOriginal => ({
  ...await importOriginal<typeof import('../src/npx-cli/install/npm-install-helper')>(),
  runNpmStrict: async () => { throw new Error('Floating npm install must not run'); },
}));

const priorTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
beforeAll(() => {
  const root = path.resolve('.scratch/auth-tests');
  mkdirSync(root, { recursive: true });
  const fixture = mkdtempSync(path.join(root, 'tested-deps-'));
  state.marketplace = path.join(fixture, 'marketplace');
  mkdirSync(path.join(state.marketplace, 'plugin'), { recursive: true });
  writeFileSync(path.join(state.marketplace, 'package.json'), '{}');
  writeFileSync(path.join(state.marketplace, 'plugin/package.json'), '{}');
  const data = path.join(fixture, 'data');
  mkdirSync(data);
  writeFileSync(path.join(data, 'settings.json'), '{}');
  vi.stubEnv('HOME', fixture);
  vi.stubEnv('MEMINDEX_DATA_DIR', data);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(fixture, 'claude'));
  vi.stubEnv('DO_NOT_TRACK', '1');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
});
afterAll(() => {
  if (priorTTY) Object.defineProperty(process.stdin, 'isTTY', priorTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  vi.unstubAllEnvs(); vi.restoreAllMocks();
});

it('installs the marketplace executable plugin using its shipped lockfile path', async () => {
  const { runInstallCommand } = await import('../src/npx-cli/commands/install');
  vi.spyOn(console, 'log').mockImplementation((...args) => { state.output += args.join(' ') + '\n'; });
  state.installs = []; state.fail = false; state.includeRuntime = true;
  await runInstallCommand({ ide: 'claude-code', runtime: 'worker', provider: 'claude', model: 'haiku', noAutoStart: true });
  expect(state.installs).toEqual([path.join(state.marketplace, 'plugin')]);
  expect(state.output).toContain('Dependencies installed');
});

it('a failed dependency install names the failure and cannot print installation success or write markers', async () => {
  const { runInstallCommand } = await import('../src/npx-cli/commands/install');
  for (const folder of [state.marketplace, path.join(state.marketplace, 'plugin')]) {
    const marker = path.join(folder, '.install-version');
    writeFileSync(marker, 'previous-marker');
  }
  state.output = ''; state.fail = true; state.includeRuntime = true;
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('EXIT_1'); });
  await expect(runInstallCommand({ ide: 'claude-code', runtime: 'worker', provider: 'claude', model: 'haiku', noAutoStart: true })).rejects.toThrow('EXIT_1');
  expect(state.output).toContain('Could not install the plugin dependencies');
  expect(state.output).toContain('locked dependency download failed');
  expect(state.output).not.toContain('Dependencies installed');
  expect(state.output).not.toContain('installed successfully');
  for (const folder of [state.marketplace, path.join(state.marketplace, 'plugin')]) {
    const marker = path.join(folder, '.install-version');
    if (existsSync(marker)) expect(readFileSync(marker, 'utf8')).toBe('previous-marker');
  }
});
