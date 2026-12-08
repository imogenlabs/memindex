import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

it('keeps invalid-port startup output within the Codex hook schema', () => {
  const root = mkdtempSync(join(tmpdir(), 'invalid-port-codex-'));
  try {
    const result = spawnSync(process.execPath, [resolve('src/services/worker-service.ts'), 'start'], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: join(root, 'claude'), MEMINDEX_DATA_DIR: root, MEMINDEX_WORKER_PORT: 'invalid', MEMINDEX_CODEX_HOOK: '1' },
      encoding: 'utf8', timeout: 20000,
    });
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.continue).toBe(true);
    expect(output.systemMessage).toContain('worker failed to start');
    expect(output).not.toHaveProperty('status');
    expect(output).not.toHaveProperty('suppressOutput');
  } finally { removeTree(root, tmpdir()); }
});
