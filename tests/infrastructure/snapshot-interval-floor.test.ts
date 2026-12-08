import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SnapshotService } from '../../src/services/infrastructure/SnapshotService.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('a hand-edited snapshot interval cannot schedule full database copies more than hourly', () => {
  const directory = mkdtempSync(join(tmpdir(), 'snapshot-interval-floor-'));
  const saved = process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS;
  delete process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS;
  try {
    writeFileSync(join(directory, 'settings.json'), JSON.stringify({ MEMINDEX_SNAPSHOT_INTERVAL_HOURS: '0.001', MEMINDEX_SNAPSHOT_KEEP: '200' }));
    const fast = new SnapshotService({ dataDir: directory });
    expect((fast as any).intervalMs).toBe(3600000);
    expect((fast as any).keep).toBe(200);
    writeFileSync(join(directory, 'settings.json'), JSON.stringify({ MEMINDEX_SNAPSHOT_INTERVAL_HOURS: '720' }));
    expect((new SnapshotService({ dataDir: directory }) as any).intervalMs).toBe(720 * 3600000);
  } finally {
    if (saved === undefined) delete process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS; else process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS = saved;
    removeTree(directory, tmpdir());
  }
});
