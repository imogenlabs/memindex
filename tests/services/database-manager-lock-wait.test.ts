import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireWorkerDatabaseLock } from '../../src/services/infrastructure/SnapshotService.js';
import { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

test('a new worker waits for the previous one to release the database instead of failing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'db-lock-wait-'));
  const savedDataDir = process.env.MEMINDEX_DATA_DIR;
  process.env.MEMINDEX_DATA_DIR = dir;
  try {
    const release = acquireWorkerDatabaseLock(dir);
    setTimeout(release, 600);
    const manager = new DatabaseManager();
    const started = Date.now();
    await manager.initialize();
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    await manager.close();
  } finally {
    // Later test files in the same process resolve their data folder from this.
    if (savedDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
    else process.env.MEMINDEX_DATA_DIR = savedDataDir;
  }
});
