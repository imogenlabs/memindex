import { afterEach, describe, expect, it } from 'bun:test';
import { clearPortCache, getWorkerPort } from '../../src/shared/worker-utils.js';
const original = process.env.MEMINDEX_WORKER_PORT;
afterEach(() => {
  if (original === undefined) delete process.env.MEMINDEX_WORKER_PORT;
  else process.env.MEMINDEX_WORKER_PORT = original;
  clearPortCache();
});
describe('configured worker port validation', () => {
  for (const value of ['abc', '38701junk', '0', '-1', '65536', '1.5', 'Infinity', '0x9700']) {
    it('refuses ' + value + ' instead of connecting to a different port', () => {
      process.env.MEMINDEX_WORKER_PORT = value;
      clearPortCache();
      expect(() => getWorkerPort({ readOnly: true })).toThrow('MEMINDEX_WORKER_PORT');
    });
  }
  it('does not cache an invalid value and accepts a corrected privileged port', () => {
    process.env.MEMINDEX_WORKER_PORT = 'abc';
    clearPortCache();
    expect(() => getWorkerPort()).toThrow('MEMINDEX_WORKER_PORT');
    process.env.MEMINDEX_WORKER_PORT = '80';
    clearPortCache();
    expect(getWorkerPort()).toBe(80);
  });
});

import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

it('reports invalid ports through the real worker command entry point', () => {
  const root = mkdtempSync(join(tmpdir(), 'invalid-worker-cli-'));
  try {
    for (const command of ['stop', 'restart', 'status', 'start']) {
      const child = spawnSync(process.execPath, [resolve('src/services/worker-service.ts'), command], {
        env: { ...process.env, CLAUDE_CONFIG_DIR: join(root, 'claude'), MEMINDEX_DATA_DIR: root, MEMINDEX_WORKER_PORT: '38701junk' },
        encoding: 'utf8', timeout: 20000,
      });
      if (command === 'start') {
        expect(child.status).toBe(0);
        expect(child.stdout).toContain('error');
        expect(child.stdout).toContain('MEMINDEX_WORKER_PORT');
      } else {
        expect(child.status).toBe(1);
        expect(child.stderr).toContain('MEMINDEX_WORKER_PORT');
      }
    }
  } finally { removeTree(root, tmpdir()); }
});
