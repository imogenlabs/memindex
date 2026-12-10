import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import { logger } from '../../src/utils/logger.js';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SnapshotService } from '../../src/services/infrastructure/SnapshotService.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const tables = ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts'];
let dataDir: string;
let previousKeep: string | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'small-snapshots-'));
  previousKeep = process.env.MEMINDEX_SNAPSHOT_KEEP;
  delete process.env.MEMINDEX_SNAPSHOT_KEEP;
  const db = new Database(join(dataDir, 'memindex.db'));
  for (const table of tables) {
    db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, text TEXT)`);
    db.query(`INSERT INTO ${table} (text) VALUES (?)`).run('test memory '.repeat(4096));
  }
  db.close();
});
afterEach(() => {
  if (previousKeep === undefined) delete process.env.MEMINDEX_SNAPSHOT_KEEP;
  else process.env.MEMINDEX_SNAPSHOT_KEEP = previousKeep;
  removeTree(dataDir, tmpdir());
});

describe('small snapshot retention', () => {
  it('keeps the newest three snapshots by default', () => {
    const service = new SnapshotService({ dataDir });
    for (let i = 0; i < 5; i++) service.takeSnapshot();
    expect(service.list()).toHaveLength(3);
    expect(existsSync(join(dataDir, 'settings.json'))).toBe(false);
  });

  it.each(['5', '1'])('preserves an explicitly saved keep value of %s', keep => {
    const settings = JSON.stringify({ MEMINDEX_SNAPSHOT_KEEP: keep });
    writeFileSync(join(dataDir, 'settings.json'), settings);
    const service = new SnapshotService({ dataDir });
    for (let i = 0; i < 6; i++) service.takeSnapshot();
    expect(service.list()).toHaveLength(Number(keep));
    expect(readFileSync(join(dataDir, 'settings.json'), 'utf8')).toBe(settings);
  });

  it('respects the keep override from the environment', () => {
    process.env.MEMINDEX_SNAPSHOT_KEEP = '4';
    const service = new SnapshotService({ dataDir });
    for (let i = 0; i < 5; i++) service.takeSnapshot();
    expect(service.list()).toHaveLength(4);
  });
});

describe('compressed snapshot storage', () => {
  it('keeps only the newest plain copy and compresses every older kept copy', () => {
    const service = new SnapshotService({ dataDir });
    const first = service.takeSnapshot();
    const bytes = statSync(first.path).size;
    service.takeSnapshot();
    const latest = service.takeSnapshot();
    const files = service.list();
    expect(files.map(file => file.path.endsWith('.db.gz'))).toEqual([false, true, true]);
    expect(files[0].path).toBe(latest.path);
    expect(readFileSync(latest.path).subarray(0, 16).toString()).toBe('SQLite format 3\0');
    expect(existsSync(first.path)).toBe(false);
    for (const old of files.slice(1)) {
      expect(readFileSync(old.path).subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
      expect(statSync(old.path).size).toBeLessThan(bytes);
      if (process.platform !== 'win32') expect(statSync(old.path).mode & 0o777).toBe(0o600);
    }
    console.log(`Snapshot sizes: plain=${bytes}; gzip=${statSync(files[1].path).size},${statSync(files[2].path).size}`);
  });

  it('restores older compressed memory and preserves the replaced database', () => {
    const service = new SnapshotService({ dataDir });
    const first = service.takeSnapshot();
    const dbPath = join(dataDir, 'memindex.db');
    const changed = new Database(dbPath);
    changed.exec("UPDATE observations SET text='new memory'");
    changed.close();
    service.takeSnapshot();
    expect(existsSync(first.path + '.gz')).toBe(true);
    const restored = service.restore(first.path + '.gz');
    const db = new Database(dbPath, { readonly: true });
    const previous = new Database(restored.previousPath!, { readonly: true });
    try {
      expect(db.query('SELECT text FROM observations').get()).toEqual({ text: 'test memory '.repeat(4096) });
      expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(previous.query('SELECT text FROM observations').get()).toEqual({ text: 'new memory' });
    } finally { db.close(); previous.close(); }
    expect(existsSync(first.path + '.gz')).toBe(true);
  });

  it('restores latest when the only snapshot is compressed', () => {
    const service = new SnapshotService({ dataDir });
    const first = service.takeSnapshot();
    service.takeSnapshot();
    const latest = service.list()[0];
    // Keep only the older compressed snapshot in this disposable fixture.
    const { unlinkSync } = require('fs');
    unlinkSync(latest.path);
    const restored = service.restore('latest');
    expect(restored.path).toBe(join(dataDir, 'memindex.db'));
    expect(service.list()[0].path).toBe(first.path + '.gz');
  });

  it('rejects truncated gzip without changing the current database or leaving staging files', () => {
    const service = new SnapshotService({ dataDir });
    service.takeSnapshot();
    service.takeSnapshot();
    const compressed = service.list().find(file => file.path.endsWith('.gz'));
    expect(compressed).toBeDefined();
    const bytes = readFileSync(compressed!.path);
    writeFileSync(compressed!.path, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const current = readFileSync(join(dataDir, 'memindex.db'));
    expect(() => service.restore(compressed!.path)).toThrow();
    expect(readFileSync(join(dataDir, 'memindex.db'))).toEqual(current);
    const { readdirSync } = require('fs');
    expect(readdirSync(dataDir).some((file: string) => file.startsWith('.restore-'))).toBe(false);
  });
});

describe('snapshot disk space', () => {
  it('skips below one snapshot plus 1 GB, logs the reason, and records it for doctor', () => {
    // Isolate the full-copy budget from compression of retained older copies.
    const service = new SnapshotService({ dataDir, keep: 1 });
    const first = service.takeSnapshot();
    const before = readFileSync(first.path);
    const available = statSync(join(dataDir, 'memindex.db')).size + 1_000_000_000 - 1;
    const space = spyOn(fs, 'statfsSync').mockReturnValue({ bsize: 1, bavail: available });
    const warning = spyOn(logger, 'warn');
    try {
      expect(() => service.takeSnapshot()).toThrow(/snapshot skipped.*space/i);
      expect(service.list().map(file => file.path)).toEqual([first.path]);
      expect(readFileSync(first.path)).toEqual(before);
      const status = JSON.parse(readFileSync(join(dataDir, 'snapshot-skip.json'), 'utf8'));
      expect(status.reason).toMatch(/free.*1 GB/i);
      expect(status.availableBytes).toBe(available);
      expect(status.requiredBytes).toBe(available + 1);
      expect(warning.mock.calls.some((args: unknown[]) => String(args[1]).includes(status.reason))).toBe(true);
    } finally { space.mockRestore(); warning.mockRestore(); }
  });

  it('takes a snapshot exactly at the threshold and clears a previous low-space warning', () => {
    const service = new SnapshotService({ dataDir });
    writeFileSync(join(dataDir, 'snapshot-skip.json'), JSON.stringify({ reason: 'previous skip' }));
    const available = statSync(join(dataDir, 'memindex.db')).size + 1_000_000_000;
    const space = spyOn(fs, 'statfsSync').mockReturnValue({ bsize: 1, bavail: available });
    try {
      expect(existsSync(service.takeSnapshot().path)).toBe(true);
      expect(existsSync(join(dataDir, 'snapshot-skip.json'))).toBe(false);
    } finally { space.mockRestore(); }
  });

  it('includes committed WAL growth in the snapshot size estimate', () => {
    const dbPath = join(dataDir, 'memindex.db');
    const db = new Database(dbPath);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    db.query('UPDATE observations SET text=?').run('wal memory '.repeat(100_000));
    const available = statSync(dbPath).size + 1_000_000_000;
    const space = spyOn(fs, 'statfsSync').mockReturnValue({ bsize: 1, bavail: available });
    try {
      expect(() => new SnapshotService({ dataDir }).takeSnapshot()).toThrow(/snapshot skipped/i);
      expect(new SnapshotService({ dataDir }).list()).toHaveLength(0);
    } finally { space.mockRestore(); db.close(); }
  });
});

it('reports a stream failure as a failing subprocess instead of claiming success', () => {
  const { spawnSync } = require('child_process');
  const source = join(dataDir, 'broken.db.gz');
  writeFileSync(source, 'not gzip');
  const result = spawnSync(process.execPath, ['src/services/worker-service.ts', 'snapshot-stream', 'gunzip', source, join(dataDir, 'output.partial')], {
    env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, encoding: 'utf8',
  });
  expect(result.status).toBe(1);
});

it('restores a saved plain path after that local snapshot has been compressed', () => {
  const service = new SnapshotService({ dataDir });
  const saved = service.takeSnapshot();
  service.takeSnapshot();
  expect(existsSync(saved.path)).toBe(false);
  expect(service.restore(saved.path).path).toBe(join(dataDir, 'memindex.db'));
});

it('stops scheduled compression and removes its owned staging files', async () => {
  const { randomBytes } = require('crypto');
  const { readdirSync, renameSync } = require('fs');
  const service = new SnapshotService({ dataDir });
  const db = new Database(join(dataDir, 'memindex.db'));
  db.query('UPDATE observations SET text=?').run(randomBytes(32 * 1024 * 1024));
  db.close();
  const first = service.takeSnapshot();
  renameSync(first.path, join(dataDir, 'snapshots', 'memindex-2000-01-01T00-00-00-000Z.db'));
  try {
    service.start();
    const deadline = Date.now() + 10000;
    while (!readdirSync(join(dataDir, 'snapshots')).some((file: string) => file.endsWith('.partial.gz')) && Date.now() < deadline) await Bun.sleep(2);
    expect(readdirSync(join(dataDir, 'snapshots')).some((file: string) => file.endsWith('.partial.gz'))).toBe(true);
    await service.stop();
    expect(readdirSync(join(dataDir, 'snapshots')).filter((file: string) => file.includes('.partial'))).toEqual([]);
    expect(readdirSync(join(dataDir, 'snapshots')).filter((file: string) => file.endsWith('.db')).length).toBeLessThanOrEqual(1);
  } finally {
    await service.stop();
    await Bun.sleep(2000);
  }
}, 20000);

it('takes and restores compressed snapshots through the bundled CLI', async () => {
  const { createCliFixture } = await import('../npx-cli/data-cli-fixture.js');
  const fixture = createCliFixture({ sourceWorker: true });
  try {
    const dbPath = join(fixture.data, 'memindex.db');
    const db = new Database(dbPath);
    for (const table of tables) db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY); INSERT INTO ${table} VALUES (1)`);
    db.close();
    const first = await fixture.run(['snapshot']);
    expect(first.code).toBe(0);
    const saved = first.stdout.trim().split('Snapshot saved: ')[1];
    const current = new Database(dbPath);
    current.exec('INSERT INTO observations VALUES (2)');
    current.close();
    expect((await fixture.run(['snapshot'])).code).toBe(0);
    expect(existsSync(saved + '.gz')).toBe(true);
    const listed = await fixture.run(['snapshot', 'list']);
    expect(listed.stdout).toContain(saved + '.gz');
    const restored = await fixture.run(['snapshot', 'restore', saved + '.gz']);
    expect({ code: restored.code, stderr: restored.stderr }).toEqual({ code: 0, stderr: '' });
    const result = new Database(dbPath, { readonly: true });
    try { expect(result.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 1 }); }
    finally { result.close(); }
  } finally { fixture.dispose(); }
}, 30000);
