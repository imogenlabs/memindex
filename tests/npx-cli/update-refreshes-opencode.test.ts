import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const INSTALL_MODULE = path.resolve(import.meta.dir, '../../src/npx-cli/commands/install.ts');
const OPENCODE_MODULE = path.resolve(import.meta.dir, '../../src/services/integrations/OpenCodeInstaller.ts');

describe('unconfigured update refreshes installed OpenCode plugins', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'update-opencode-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  function resolveInChild(withOpenCodePlugin: boolean): string[] {
    const home = path.join(root, withOpenCodePlugin ? 'home-with' : 'home-without');
    mkdirSync(home, { recursive: true });
    const scriptPath = path.join(root, 'run.mjs');
    writeFileSync(scriptPath, `
      import { mkdirSync, writeFileSync } from 'node:fs';
      import { dirname } from 'node:path';
      const oc = await import(${JSON.stringify(OPENCODE_MODULE)});
      if (${JSON.stringify(withOpenCodePlugin)}) {
        const pluginPath = oc.getInstalledPluginPath();
        mkdirSync(dirname(pluginPath), { recursive: true });
        writeFileSync(pluginPath, '// installed plugin\\n');
      }
      const installMod = await import(${JSON.stringify(INSTALL_MODULE)});
      if (typeof installMod.resolveUnconfiguredUpdateIDEs !== 'function') {
        throw new Error('resolveUnconfiguredUpdateIDEs is not exported');
      }
      process.stdout.write(JSON.stringify(installMod.resolveUnconfiguredUpdateIDEs()));
    `);
    const stdout = execFileSync(process.execPath, [scriptPath], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        OPENCODE_CONFIG_DIR: path.join(home, 'opencode'),
        CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
        XDG_CONFIG_HOME: path.join(home, '.config'),
        MEMINDEX_DATA_DIR: path.join(home, '.memindex'),
      },
      encoding: 'utf-8',
      timeout: 15_000,
    });
    return JSON.parse(stdout) as string[];
  }

  it('includes opencode when an installed OpenCode plugin file already exists', () => {
    expect(resolveInChild(true)).toEqual(['claude-code', 'opencode']);
  });

  it('keeps only claude-code when no OpenCode plugin file exists', () => {
    expect(resolveInChild(false)).toEqual(['claude-code']);
  });
});

it.each([undefined, { type: 'local', command: ['different-command'], enabled: false }, { type: 'remote', url: 'https://example.test/mcp', enabled: false }])('refreshes an installed plugin without changing MCP registration %j', registration => {
  const root = mkdtempSync(path.join(tmpdir(), 'refresh-opencode-registration-'));
  try {
    const script = `
      import { mock } from 'bun:test';
      import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
      import { join, dirname } from 'node:path';
      const actualPaths = await import(${JSON.stringify(path.resolve('src/services/integrations/install-paths.ts'))});
      mock.module(${JSON.stringify(path.resolve('src/services/integrations/install-paths.ts'))}, () => ({ ...actualPaths, getMcpServerAbsolutePath: () => '/fixture/mcp-server.cjs', getNodeAbsolutePath: () => '/fixture/node' }));
      const oc = await import(${JSON.stringify(OPENCODE_MODULE)});
      const plugin = oc.getInstalledPluginPath();
      mkdirSync(dirname(plugin), { recursive: true });
      writeFileSync(plugin, '// old plugin');
      const built = join(process.env.CLAUDE_CONFIG_DIR, 'plugins/marketplaces/memindex/dist/opencode-plugin/index.js');
      mkdirSync(dirname(built), { recursive: true });
      writeFileSync(built, '// refreshed plugin');
      const config = oc.getOpenCodeConfigPath();
      const original = JSON.stringify({ mcp: ${JSON.stringify(registration === undefined ? {} : { memindex: registration })}, other: true });
      writeFileSync(config, original);
      const { makeIDETask } = await import(${JSON.stringify(INSTALL_MODULE)});
      const task = makeIDETask('opencode', { warnings: [], failedIDEs: [] }, undefined, true);
      await task.task(() => {});
      if (readFileSync(config, 'utf8') !== original) throw new Error('MCP registration changed');
      if (readFileSync(plugin, 'utf8') !== '// refreshed plugin') throw new Error('Plugin not refreshed');
    `;
    execFileSync(process.execPath, ['--eval', script], { encoding: 'utf8', timeout: 15000, env: {
      ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), OPENCODE_CONFIG_DIR: path.join(root, 'opencode'), MEMINDEX_DATA_DIR: path.join(root, 'data'),
    } });
  } finally { removeTree(root, tmpdir()); }
});
