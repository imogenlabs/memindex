import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const HOOK_SCRIPT = path.resolve(import.meta.dir, '../../integrations/cowork/scripts/memindex-hook.mjs');

function runHook(cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile('node', [HOOK_SCRIPT, ...args], { cwd, env, timeout: 15_000 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout, stderr });
    });
    child.stdin?.end();
  });
}

describe('Cowork hook HOME fallback for settings.json', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'cowork-home-fallback-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  it('does not read .memindex/settings.json from cwd when HOME is unset', async () => {
    mkdirSync(path.join(root, '.memindex'), { recursive: true });
    writeFileSync(
      path.join(root, '.memindex', 'settings.json'),
      JSON.stringify({
        apiBase: 'http://127.0.0.1:1',
        apiKey: 'cwd-leak-key',
        projectId: 'cwd-leak-project',
      }),
      'utf8',
    );

    const env = { ...process.env };
    delete env.HOME;
    delete env.MEMINDEX_API_BASE;
    delete env.MEMINDEX_API_KEY;
    delete env.MEMINDEX_PROJECT_ID;

    const { stdout } = await runHook(root, ['status'], env);
    expect(stdout).not.toContain('cwd-leak-project');
  });
});
