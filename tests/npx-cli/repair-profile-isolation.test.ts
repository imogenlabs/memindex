import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

test('repair lifecycle fixture leaves every integration in its parent profile untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-parent-profile-'));
  try {
    const directory = join(root, '.gemini/config'); mkdirSync(directory, { recursive: true });
    const file = join(directory, 'hooks.json');
    const original = JSON.stringify({ memindex: { Stop: [{ hooks: [{ type: 'command', command: '"bun" "/old/scripts/worker-service.cjs" hook antigravity-cli summarize' }] }] } });
    writeFileSync(file, original);
    const child = Bun.spawnSync([process.execPath, 'test', 'tests/npx-cli/disabled-skills-lifecycle.test.ts'], {
      env: { ...process.env, HOME: root, USERPROFILE: root, GEMINI_CLI_HOME: root, APPDATA: join(root, 'appdata') },
      stdout: 'pipe', stderr: 'pipe', timeout: 30000,
    });
    expect({ code: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({ code: 0 });
    expect(readFileSync(file, 'utf8')).toBe(original);
  } finally { removeTree(root, tmpdir()); }
});
