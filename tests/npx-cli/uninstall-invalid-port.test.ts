import { expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

it('uninstalls an installed plugin with an invalid port without attempting worker shutdown', () => {
  const root = mkdtempSync(join(tmpdir(), 'uninstall-invalid-port-'));
  try {
    const claude = join(root, '.claude');
    const plugins = join(claude, 'plugins');
    const marketplace = join(plugins, 'marketplaces', 'memindex');
    const data = join(root, '.memindex');
    mkdirSync(join(marketplace, '.claude-plugin'), { recursive: true });
    mkdirSync(join(marketplace, 'plugin', 'scripts'), { recursive: true });
    mkdirSync(data);
    writeFileSync(join(marketplace, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'memindex' }));
    writeFileSync(join(marketplace, 'plugin', 'scripts', 'worker-service.cjs'), '// Installed worker fixture');
    writeFileSync(join(plugins, 'known_marketplaces.json'), JSON.stringify({ memindex: { installLocation: marketplace }, other: { source: 'keep' } }));
    writeFileSync(join(plugins, 'installed_plugins.json'), JSON.stringify({ plugins: { 'memindex@memindex': [], other: [] } }));
    writeFileSync(join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'memindex@memindex': true, other: true } }));
    writeFileSync(join(data, 'keep.txt'), 'memory stays');
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test';
      let shutdownCalls = 0;
      mock.module(${JSON.stringify(resolve('src/services/install/shutdown-helper.ts'))}, () => ({
        shutdownWorkerAndWait: async () => { shutdownCalls++; throw new Error('Unverified port contacted'); },
      }));
      const { runUninstallCommand } = await import(${JSON.stringify(resolve('src/npx-cli/commands/uninstall.ts'))});
      await runUninstallCommand();
      console.log('shutdownCalls=' + shutdownCalls);
    `], {
      cwd: root,
      env: {
        ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: claude,
        CLAUDE_PLUGIN_ROOT: marketplace, MEMINDEX_DATA_DIR: data, MEMINDEX_WORKER_PORT: 'abc',
        MEMINDEX_TELEMETRY: 'false', XDG_CONFIG_HOME: join(root, '.config'),
        CODEX_HOME: join(root, '.codex'), HERMES_HOME: join(root, '.hermes'),
        APPDATA: join(root, 'AppData', 'Roaming'), LOCALAPPDATA: join(root, 'AppData', 'Local'),
      }, stdout: 'pipe', stderr: 'pipe', timeout: 30_000,
    });
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    expect(child.stdout.toString()).toContain('shutdownCalls=0');
    expect(existsSync(marketplace)).toBe(false);
    expect(JSON.parse(readFileSync(join(plugins, 'known_marketplaces.json'), 'utf8'))).toEqual({ other: { source: 'keep' } });
    expect(JSON.parse(readFileSync(join(plugins, 'installed_plugins.json'), 'utf8'))).toEqual({ plugins: { other: [] } });
    expect(JSON.parse(readFileSync(join(claude, 'settings.json'), 'utf8')).enabledPlugins).toEqual({ other: true });
    expect(readFileSync(join(data, 'keep.txt'), 'utf8')).toBe('memory stays');
  } finally {
    removeTree(root, tmpdir());
  }
});
