import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const HOOK_SCRIPT = path.resolve(import.meta.dir, '../../integrations/cowork/scripts/memindex-hook.mjs');

function runHook(scriptPath: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile('node', [scriptPath, ...args], { env, timeout: 15_000 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout, stderr });
    });
    child.stdin?.end();
  });
}

describe('Cowork hook config.json UTF-8 BOM handling', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'cowork-config-bom-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  it('reads config from a UTF-8 BOM-prefixed config.json', async () => {
    const pluginDir = path.join(root, 'plugin');
    const scriptsDir = path.join(pluginDir, 'scripts');
    const home = path.join(root, 'home');
    mkdirSync(scriptsDir, { recursive: true });
    mkdirSync(home, { recursive: true });
    const copiedHook = path.join(scriptsDir, 'memindex-hook.mjs');
    copyFileSync(HOOK_SCRIPT, copiedHook);
    writeFileSync(
      path.join(pluginDir, 'config.json'),
      '\uFEFF' + JSON.stringify({
        apiBase: 'http://127.0.0.1:1',
        apiKey: 'cfg-bom-key',
        projectId: 'cfg-bom-project',
      }),
      'utf8',
    );

    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.MEMINDEX_API_BASE;
    delete env.MEMINDEX_API_KEY;
    delete env.MEMINDEX_PROJECT_ID;

    const { stdout } = await runHook(copiedHook, ['status'], env);
    expect(stdout).toContain('project  : cfg-bom-project');
    expect(stdout).toContain('api key  : configured');
  });
});
