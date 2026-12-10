import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

test('the npm provider harness loads the root filesystem safety preload (4867594278)', () => {
  if (process.env.MEMINDEX_EVE_PRELOAD_PROBE === '1') {
    expect(process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR).toBeTruthy();
    return;
  }
  const root = resolve(import.meta.dir, '../../../..');
  const result = spawnSync('npm', ['test', '--prefix', 'integrations/eve/provider', '--', '-t', '4867594278'], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, npm_config_cache: resolve(root, '.scratch/npm-cache'), MEMINDEX_EVE_PRELOAD_PROBE: '1', MEMINDEX_TEST_FORBIDDEN_DATA_DIR: '' },
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
