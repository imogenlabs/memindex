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
