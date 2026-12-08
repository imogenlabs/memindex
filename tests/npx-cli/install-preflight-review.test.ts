import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const failingTool of ['bun', 'uv']) {
  it('refuses failed ' + failingTool + ' provisioning before installer cutover', () => {
    const root = mkdtempSync(join(tmpdir(), 'install-preflight-'));
    try {
      const claude = join(root, 'claude');
      const installed = join(claude, 'plugins/marketplaces/memindex/plugin/.claude-plugin');
      mkdirSync(installed, { recursive: true });
      writeFileSync(join(installed, 'plugin.json'), JSON.stringify({ version: '1.0.0' }));
      mkdirSync(join(root, 'data'));
      writeFileSync(join(root, 'data/settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '53123' }));
      const child = spawnSync(process.execPath, ['--eval', `
        import { mock } from 'bun:test';
        const runtimePath = ${JSON.stringify(resolve('src/npx-cli/install/setup-runtime.ts'))};
        const runtime = await import(runtimePath);
        mock.module(runtimePath, () => ({ ...runtime,
          ensureBun: async () => { if (${JSON.stringify(failingTool)} === 'bun') throw new Error('verification refused'); return { bunPath: process.execPath, version: 'fixture' }; },
          ensureUv: async () => { throw new Error('verification refused'); },
        }));
        const pathsPath = ${JSON.stringify(resolve('src/npx-cli/utils/paths.ts'))};
        const paths = await import(pathsPath);
        mock.module(pathsPath, () => ({ ...paths, readPluginVersion: () => '1.0.0', npmPackagePluginDirectory: () => ${JSON.stringify(resolve('plugin'))} }));
        let stopped = false;
        const shutdownPath = ${JSON.stringify(resolve('src/services/install/shutdown-helper.ts'))};
        const shutdown = await import(shutdownPath);
        mock.module(shutdownPath, () => ({ ...shutdown, shutdownWorkerAndWait: async () => { stopped = true; return { stopped: true, workerWasRunning: true }; } }));
        const { runInstallCommand } = await import(${JSON.stringify(resolve('src/npx-cli/commands/install.ts'))});
        try { await runInstallCommand({ update: true, provider: 'claude', runtime: 'worker' }); throw new Error('install unexpectedly completed'); }
        catch (error) { if (stopped) throw new Error('worker stopped before verification'); if (!error.message.includes('verification refused')) throw error; }
      `], { encoding: 'utf8', timeout: 15000, env: {
        ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: claude, OPENCODE_CONFIG_DIR: join(root, 'opencode'), MEMINDEX_DATA_DIR: join(root, 'data'), MEMINDEX_WORKER_PORT: '53123', MEMINDEX_NO_PROMPTS: '1',
      } });
      expect({ status: child.status, stderr: child.stderr }).toEqual({ status: 0, stderr: '' });
    } finally { removeTree(root, tmpdir()); }
  });
}
