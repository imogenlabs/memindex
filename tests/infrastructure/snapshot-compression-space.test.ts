import { expect, test, spyOn } from 'bun:test';
import * as fs from 'fs';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'os';
import { join } from 'path';
import { SnapshotService } from '../../src/services/infrastructure/SnapshotService.js';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const asyncMode of [false, true]) test(`budgets gzip staging alongside the new snapshot (${asyncMode ? 'async' : 'sync'})`, async () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'snapshot-space-'));
  let space: ReturnType<typeof spyOn> | undefined;
  try {
    const db = new Database(join(root, 'memindex.db'));
    for (const table of ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts']) db.exec(`CREATE TABLE ${table} (id INTEGER); INSERT INTO ${table} VALUES (1)`);
    db.close();
    const service = new SnapshotService({ dataDir: root, keep: 3 });
    const first = service.takeSnapshot();
    const oldBytes = fs.statSync(first.path).size;
    const available = 1_000_000_000 + oldBytes + Math.floor(oldBytes / 2);
    space = spyOn(fs, 'statfsSync').mockReturnValue({ bsize: 1, bavail: available } as any);
    if (asyncMode) await expect(service.takeSnapshotAsync()).rejects.toThrow(/snapshot skipped.*space/i);
    else expect(() => service.takeSnapshot()).toThrow(/snapshot skipped.*space/i);
    expect(service.list().map(s => s.path)).toEqual([first.path]);
    expect(fs.existsSync(first.path + '.gz')).toBe(false);
    expect(fs.readdirSync(join(root, 'snapshots')).some(s => s.includes('.partial'))).toBe(false);
    const skipped = JSON.parse(fs.readFileSync(join(root, 'snapshot-skip.json'), 'utf8'));
    expect(skipped.requiredBytes).toBeGreaterThan(available);
    space.mockReturnValue({ bsize: 1, bavail: 1_000_000_000 + 3 * oldBytes } as any);
    if (asyncMode) await service.takeSnapshotAsync(); else service.takeSnapshot();
    expect(fs.existsSync(first.path + '.gz')).toBe(true);
    expect(fs.existsSync(join(root, 'snapshot-skip.json'))).toBe(false);
  } finally { space?.mockRestore(); removeTree(root, tmpdir()); }
});
