import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const state = vi.hoisted(() => ({ marketplace: '' }));
vi.mock('../src/npx-cli/utils/paths', async importOriginal => ({
  ...await importOriginal<typeof import('../src/npx-cli/utils/paths')>(),
  marketplaceDirectory: () => state.marketplace, readPluginVersion: () => '1.8.0',
}));
vi.mock('../src/shared/worker-utils', async importOriginal => ({
  ...await importOriginal<typeof import('../src/shared/worker-utils')>(),
  resolvePluginRoot: () => ({ root: path.join(state.marketplace, 'plugin'), source: 'marketplace', version: '1.8.0', missingDependencies: [] }),
}));
beforeAll(() => {
  const root = path.resolve('.scratch/auth-tests');
  mkdirSync(root, { recursive: true });
  const home = mkdtempSync(path.join(root, 'doctor-deps-'));
  state.marketplace = path.join(home, 'marketplace');
  const plugin = path.join(state.marketplace, 'plugin');
  mkdirSync(path.join(plugin, 'node_modules'), { recursive: true });
  writeFileSync(path.join(plugin, '.install-version'), JSON.stringify({ version: '1.8.0', bun: '1.4.4' }));
  vi.stubEnv('HOME', home);
  vi.stubEnv('MEMINDEX_DATA_DIR', path.join(home, 'data'));
  vi.stubEnv('DO_NOT_TRACK', '1');
});
afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('doctor accepts dependencies and the marker at the executable marketplace plugin', async () => {
  const { runDoctorCommand } = await import('../src/npx-cli/commands/doctor');
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => { lines.push(args.join(' ')); });
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No fixture worker'));
  await runDoctorCommand();
  const row = lines.find(line => line.includes('Marketplace runtime'));
  expect(row).toContain('node_modules and install marker present');
  expect(row).not.toContain('missing');
});
