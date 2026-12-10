import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

test('Gemini resolver fixtures pass even when the documented worker override is set', () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-override-'));
  try {
    const scripts = join(root, 'scripts'); mkdirSync(scripts);
    const worker = join(scripts, 'worker-service.cjs'); writeFileSync(worker, '');
    writeFileSync(join(scripts, 'hook-runner.cjs'), '');
    const child = Bun.spawnSync([process.execPath, 'test', 'tests/integration/gemini-hooks-installer.test.ts', '-t', 'falls back to the plugin cache|fails the install when neither'], {
      env: { ...process.env, MEMINDEX_WORKER_SCRIPT_PATH: worker }, stdout: 'pipe', stderr: 'pipe',
    });
    expect({ code: child.exitCode, output: child.stderr.toString() }).toMatchObject({ code: 0 });
  } finally { removeTree(root, tmpdir()); }
});
