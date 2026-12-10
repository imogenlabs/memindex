import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const entry of ['src/cli/hook-runner.ts', 'src/services/worker-service.ts']) {
  it(entry + ' spools observations even with an invalid port', () => {
    const root = mkdtempSync(join(tmpdir(), 'offline-hook-'));
    try {
      const cwd = join(root, 'checkout');
      mkdirSync(cwd);
      const child = spawnSync(process.execPath, [resolve(entry), 'hook', 'claude-code', 'observation'], {
        cwd, encoding: 'utf8', timeout: 20000,
        env: { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, 'claude'), MEMINDEX_DATA_DIR: root, MEMINDEX_WORKER_PORT: 'abc', MEMINDEX_RUNTIME: 'local' },
        input: JSON.stringify({ session_id: 'offline-session', cwd, tool_name: 'Read', tool_input: { file_path: 'sample.ts' }, tool_response: 'record me' }),
      });
      expect(child.status).toBe(0);
      const spool = join(root, 'state', 'hook-spool');
      const files = readdirSync(spool).filter(file => file.endsWith('.json'));
      expect(files).toHaveLength(1);
      expect(readFileSync(join(spool, files[0]), 'utf8')).toContain('record me');
    } finally { removeTree(root, tmpdir()); }
  });
}
it('lists offline snapshots even with an invalid port', () => {
  const root = mkdtempSync(join(tmpdir(), 'offline-snapshot-'));
  try {
    const child = spawnSync(process.execPath, [resolve('src/services/worker-service.ts'), 'snapshot', 'list'], {
      encoding: 'utf8', timeout: 20000,
      env: { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, 'claude'), MEMINDEX_DATA_DIR: root, MEMINDEX_WORKER_PORT: 'abc' },
    });
    expect({ status: child.status, stderr: child.stderr }).toEqual({ status: 0, stderr: '' });
    expect(child.stdout).toContain('No local snapshots yet.');
  } finally { removeTree(root, tmpdir()); }
});
