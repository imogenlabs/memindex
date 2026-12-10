import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

test('maintenance commands refuse mistyped flags before taking action', () => {
  const directory = mkdtempSync(join(tmpdir(), 'maintenance-unknown-'));
  try {
    const entry = join(import.meta.dir, '../../src/services/worker-service.ts');
    for (const command of ['cleanup', 'project', 'adopt']) {
      const child = Bun.spawnSync({ cmd: [process.execPath, entry, command, '--dryrun'], cwd: directory,
        env: { ...process.env, MEMINDEX_DATA_DIR: directory, MEMINDEX_WORKER_AUTOSTART: 'false' } });
      expect(child.exitCode).toBe(1);
      expect(child.stderr.toString()).toContain('Unknown argument: --dryrun');
    }
  } finally { removeTree(directory, tmpdir()); }
});
