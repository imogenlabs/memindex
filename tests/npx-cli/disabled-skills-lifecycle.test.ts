import { afterAll, describe, expect, it, mock } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

// Installer mocks stay in a child process so other CLI suites use their real dependencies.
if (process.env.MEMINDEX_SKILL_FIXTURE_CHILD !== import.meta.path) {
  it('keeps the saved skill choice through installer and repair paths in isolation', () => {
    const child = Bun.spawnSync({
      cmd: [process.execPath, 'test', import.meta.path],
      cwd: join(import.meta.dir, '../..'),
      env: { ...process.env, MEMINDEX_SKILL_FIXTURE_CHILD: import.meta.path },
      stdout: 'pipe', stderr: 'pipe', timeout: 30_000,
    });
    if (child.exitCode !== 0) process.stderr.write(child.stderr);
    expect(child.exitCode).toBe(0);
  });
} else {
  const fixture = mkdtempSync(join(tmpdir(), 'memindex-skill-lifecycle-'));
  const source = join(fixture, 'package');
  const marketplace = join(fixture, 'marketplace');
  const cache = join(fixture, 'cache', '1.0.0');
  const data = join(fixture, 'data');
  process.env.HOME = fixture;
  process.env.USERPROFILE = fixture;
  process.env.MEMINDEX_DATA_DIR = data;
  // Repair registers the plugin with Claude Code; keep that write inside the fixture.
  process.env.CLAUDE_CONFIG_DIR = join(fixture, 'claude');
  delete process.env.MEMINDEX_SKILLS_DISABLED;
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
  const settingsPath = join(data, 'settings.json');
  function file(path: string, text: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  function settings(disabled: string): void {
    file(settingsPath, JSON.stringify({ MEMINDEX_SKILLS_DISABLED: disabled }));
  }
  for (const name of ['mem-search', 'weekly-digests']) {
    file(join(source, 'plugin/skills', name, 'SKILL.md'), name);
  }
  // Repair refreshes the package-owned hook files, so the fixture package ships them like a real one.
  for (const hookFile of ['hooks.json', 'hooks/hooks.json', 'hooks/codex-hooks.json', 'scripts/hook-runner.cjs',
    'scripts/windows-hook-launcher.cjs', 'scripts/qoder-hook-launcher.cjs']) {
    file(join(source, 'plugin', hookFile), hookFile.endsWith('.json') ? '{}' : '');
  }
  file(join(source, 'package.json'), '{"name":"memindex","version":"1.0.0"}');
  file(join(source, 'plugin/package.json'), '{}');
  file(join(source, 'LICENSE'), 'fixture license');
  file(join(source, 'NOTICE'), 'fixture notice');
  const cliPaths = await import('../../src/npx-cli/utils/paths.js');
  mock.module('../../src/npx-cli/utils/paths.js', () => ({
    ...cliPaths,
    readPluginVersion: () => '1.0.0',
    npmPackageRootDirectory: () => source,
    npmPackagePluginDirectory: () => join(source, 'plugin'),
    marketplaceDirectory: () => marketplace,
    pluginCacheDirectory: () => cache,
  }));
  const runtime = await import('../../src/npx-cli/install/setup-runtime.js');
  mock.module('../../src/npx-cli/install/setup-runtime.js', () => ({
    ...runtime,
    ensureBun: async () => ({ version: '1.4.4', bunPath: process.execPath }),
    ensureUv: async () => ({ version: '0.9.0' }),
    installPluginDependencies: async () => {},
    provisionTreeSitterCli: async () => {},
    writeInstallMarker: () => {},
  }));
  const npm = await import('../../src/npx-cli/install/npm-install-helper.js');
  mock.module('../../src/npx-cli/install/npm-install-helper.js', () => ({
    ...npm, runNpmStrict: async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }),
  }));
  mock.module('../../src/npx-cli/utils/prune-cache.js', () => ({
    describePrunedVersion: (version: string) => version,
    prunePluginCacheSafely: async () => ({ removed: [], failed: [], retainedForLiveWorker: false }),
  }));
  const migration = await import('../../src/npx-cli/install/migrate-hook-commands.js');
  const migrateHooks = migration.migrateInstalledHookCommands;
  mock.module('../../src/npx-cli/install/migrate-hook-commands.js', () => ({
    ...migration,
    migrateInstalledHookCommands: (options: Parameters<typeof migrateHooks>[0]) => migrateHooks({
      ...options, home: fixture, env: {}, cwd: fixture, enterpriseDir: join(fixture, 'enterprise'),
    }),
  }));
  const { copyPluginToMarketplace, copyPluginToCache, runRepairCommand } = await import('../../src/npx-cli/commands/install.js');
  afterAll(() => rmSync(fixture, { recursive: true, force: true }));
  function checkDisabled(): void {
    for (const root of [join(marketplace, 'plugin'), cache]) {
      expect(existsSync(join(root, 'skills/mem-search'))).toBe(false);
      expect(existsSync(join(root, 'skills/weekly-digests/SKILL.md'))).toBe(true);
    }
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).MEMINDEX_SKILLS_DISABLED).toBe('mem-search');
  }
  describe('saved skill exclusions', () => {
    it('install copies exclude skills using the settings file', async () => {
      settings('mem-search');
      copyPluginToMarketplace();
      await copyPluginToCache('1.0.0');
      checkDisabled();
    });
    it('repair filters an existing cache and marketplace and preserves a user skill', async () => {
      settings('');
      copyPluginToMarketplace();
      await copyPluginToCache('1.0.0');
      file(join(cache, 'skills/custom/SKILL.md'), 'keep me');
      settings('mem-search');
      await runRepairCommand();
      checkDisabled();
      expect(readFileSync(join(cache, 'skills/custom/SKILL.md'), 'utf8')).toBe('keep me');
    });
    it('update copy paths keep the exclusion when the next package ships the skill again', async () => {
      file(join(source, 'plugin/skills/mem-search/SKILL.md'), 'next release');
      copyPluginToMarketplace();
      await copyPluginToCache('1.0.0');
      checkDisabled();
      expect(readFileSync(join(cache, 'skills/custom/SKILL.md'), 'utf8')).toBe('keep me');
    });
  });
}
