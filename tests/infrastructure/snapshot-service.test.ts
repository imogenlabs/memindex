import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { acquireSnapshotLifecycleLock, SnapshotService } from '../../src/services/infrastructure/SnapshotService.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const TABLES = ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts'];

function openMemory(path: string, rows = 1): Database {
  const db = new Database(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA busy_timeout=5000');
  for (const table of TABLES) {
    db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, text TEXT NOT NULL)`);
  }
  appendRows(db, rows);
  return db;
}

function appendRows(db: Database, rows: number): void {
  db.transaction(() => {
    for (let row = 0; row < rows; row++) {
      for (const table of TABLES) db.query(`INSERT INTO ${table} (text) VALUES (?)`).run('memory '.repeat(128));
    }
  })();
}

function countRows(path: string): number {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query('SELECT COUNT(*) AS n FROM observations').get() as { n: number }).n;
  } finally {
    db.close();
  }
}

describe('local memory snapshots', () => {
  let dataDir: string;
  let service: SnapshotService;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'memindex-snapshot-'));
    service = new SnapshotService({ dataDir });
  });

  afterEach(() => {
    service.stop();
    removeTree(dataDir, tmpdir());
  });

  it('captures matching committed rows while another process keeps writing in WAL mode', async () => {
    const dbPath = join(dataDir, 'memindex.db');
    openMemory(dbPath, 500).close();
    const ready = join(dataDir, 'writer-ready');
    const stop = join(dataDir, 'writer-stop');
    const writer = Bun.spawn([process.execPath, '--eval', `
      import { Database } from 'bun:sqlite';
      import { existsSync, writeFileSync } from 'fs';
      const db = new Database(${JSON.stringify(dbPath)});
      db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
      const insert = db.transaction(() => {
        for (const table of ${JSON.stringify(TABLES)}) {
          db.query('INSERT INTO ' + table + ' (text) VALUES (?)').run('concurrent memory');
        }
      });
      const deadline = Date.now() + 15000;
      while (!existsSync(${JSON.stringify(stop)}) && Date.now() < deadline) {
        insert();
        writeFileSync(${JSON.stringify(ready)}, 'ready');
        await Bun.sleep(1);
      }
      db.close();
    `], { env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe' });

    try {
      const deadline = Date.now() + 5000;
      while (!existsSync(ready) && Date.now() < deadline) await Bun.sleep(5);
      expect(existsSync(ready)).toBe(true);
      const before = countRows(dbPath);
      for (let attempt = 0; attempt < 3; attempt++) {
        const snapshot = service.takeSnapshot();
        expect(service.list().map(entry => entry.path)).toContain(snapshot.path);
        if (process.platform !== 'win32') expect(statSync(snapshot.path).mode & 0o777).toBe(0o600);
        expect(basename(snapshot.path)).toMatch(/^memindex-.*\.db$/);
        expect(snapshot.path.startsWith(join(dataDir, 'snapshots') + '/')).toBe(true);
        const copy = new Database(snapshot.path, { readonly: true });
        try {
          expect(copy.query('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
          const ids = copy.query('SELECT id FROM sdk_sessions ORDER BY id').all();
          expect(ids.length).toBeGreaterThanOrEqual(before);
          for (const table of TABLES) {
            expect(copy.query(`SELECT id FROM ${table} ORDER BY id`).all()).toEqual(ids);
            expect(snapshot.counts[table]).toBe(ids.length);
          }
        } finally {
          copy.close();
        }
        await Bun.sleep(10);
      }
      expect(countRows(dbPath)).toBeGreaterThan(before);
    } finally {
      writeFileSync(stop, 'stop');
      const exit = await writer.exited;
      const stderr = await new Response(writer.stderr).text();
      expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' });
    }
  }, 20000);

  it('prunes only the oldest named snapshots and preserves unrelated files and folders', () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    const directory = join(dataDir, 'snapshots');
    mkdirSync(directory);
    const oldest = join(directory, 'memindex-2020-01-01T00-00-00-000Z.db');
    const newer = join(directory, 'memindex-2020-01-02T00-00-00-000Z.db');
    writeFileSync(oldest, 'old snapshot');
    writeFileSync(newer, 'newer snapshot');
    writeFileSync(join(directory, 'notes.db'), 'keep unrelated database');
    writeFileSync(join(directory, 'memindex-not-a-timestamp.db'), 'keep unknown file');
    mkdirSync(join(directory, 'memindex-2020-01-03T00-00-00-000Z.db'));
    service = new SnapshotService({ dataDir, keep: 2 });

    const latest = service.takeSnapshot();

    expect(existsSync(oldest)).toBe(false);
    expect(existsSync(newer)).toBe(true);
    expect(readFileSync(join(directory, 'notes.db'), 'utf8')).toBe('keep unrelated database');
    expect(readFileSync(join(directory, 'memindex-not-a-timestamp.db'), 'utf8')).toBe('keep unknown file');
    expect(existsSync(join(directory, 'memindex-2020-01-03T00-00-00-000Z.db'))).toBe(true);
    expect(service.list().map(snapshot => snapshot.path)).toEqual([latest.path, newer]);
  });

  it('refuses restore when the worker PID is alive without changing either database', () => {
    const dbPath = join(dataDir, 'memindex.db');
    const db = openMemory(dbPath);
    const snapshot = service.takeSnapshot();
    appendRows(db, 2);
    db.close();
    writeFileSync(join(dataDir, 'worker.pid'), JSON.stringify({ pid: process.pid, port: 37777 }));

    expect(() => service.restore(snapshot.path)).toThrow(/worker.*running|stop.*worker/i);

    expect(countRows(dbPath)).toBe(3);
    expect(countRows(snapshot.path)).toBe(1);
  });

  it('restores latest and preserves the replaced database including committed WAL rows', () => {
    const dbPath = join(dataDir, 'memindex.db');
    const db = openMemory(dbPath);
    service.takeSnapshot();
    appendRows(db, 2);
    expect(existsSync(dbPath + '-wal')).toBe(true);
    let restored: ReturnType<SnapshotService['restore']>;
    try {
      restored = service.restore('latest');
    } finally {
      db.close();
    }

    expect(restored.path).toBe(dbPath);
    expect(restored.previousPath).not.toBeNull();
    expect(basename(restored.previousPath!)).toMatch(/^memindex\.db\.before-restore-/);
    expect(countRows(dbPath)).toBe(1);
    expect(countRows(restored.previousPath!)).toBe(3);
    expect(service.list()).toHaveLength(1);
  });

  it('restores an explicit snapshot into a data folder without a database', () => {
    const dbPath = join(dataDir, 'memindex.db');
    openMemory(dbPath, 2).close();
    const snapshot = service.takeSnapshot();
    renameSync(dbPath, join(dataDir, 'original.db'));
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(dbPath + suffix)) renameSync(dbPath + suffix, join(dataDir, `original.db${suffix}`));
    }

    const restored = service.restore(snapshot.path);

    expect(restored.previousPath).toBeNull();
    expect(countRows(restored.path)).toBe(2);
    expect(countRows(join(dataDir, 'original.db'))).toBe(2);
  });

  it('restores a valid snapshot over a corrupt current database and preserves the corrupt bytes', () => {
    const dbPath = join(dataDir, 'memindex.db');
    openMemory(dbPath, 2).close();
    const snapshot = service.takeSnapshot();
    const damaged = Buffer.from('damaged current memory database');
    writeFileSync(dbPath, damaged);

    const restored = service.restore(snapshot.path);

    expect(countRows(dbPath)).toBe(2);
    expect(restored.previousPath).not.toBeNull();
    expect(readFileSync(restored.previousPath!)).toEqual(damaged);
    expect(countRows(snapshot.path)).toBe(2);
  });

  it('excludes other service instances while a snapshot lifecycle operation holds the lock', () => {
    const dbPath = join(dataDir, 'memindex.db');
    openMemory(dbPath, 2).close();
    const snapshot = service.takeSnapshot();
    const other = new SnapshotService({ dataDir });
    const release = acquireSnapshotLifecycleLock(dataDir);
    try {
      expect(() => service.takeSnapshot()).toThrow(/in progress/i);
      expect(() => other.takeSnapshot()).toThrow(/in progress/i);
      expect(() => other.restore(snapshot.path)).toThrow(/in progress/i);
      expect(service.list()).toHaveLength(1);
      expect(countRows(dbPath)).toBe(2);
    } finally {
      release();
    }

    expect(countRows(other.takeSnapshot().path)).toBe(2);
    expect(other.restore(snapshot.path).previousPath).not.toBeNull();
  });

  it('releases the lifecycle lock after a restore throws so another instance can proceed', () => {
    openMemory(join(dataDir, 'memindex.db'), 2).close();
    const corrupt = join(dataDir, 'corrupt.db');
    writeFileSync(corrupt, 'invalid snapshot');

    expect(() => service.restore(corrupt)).toThrow();

    const release = acquireSnapshotLifecycleLock(dataDir);
    release();
    const other = new SnapshotService({ dataDir });
    expect(countRows(other.takeSnapshot().path)).toBe(2);
  });

  it('preserves orphaned WAL and SHM files when restoring without the original main file', () => {
    const dbPath = join(dataDir, 'memindex.db');
    const db = openMemory(dbPath);
    const snapshot = service.takeSnapshot();
    appendRows(db, 2);
    const wal = readFileSync(dbPath + '-wal');
    expect(wal.length).toBeGreaterThan(0);
    expect(existsSync(dbPath + '-shm')).toBe(true);
    renameSync(dbPath, join(dataDir, 'detached-original.db'));
    let previousPath: string;
    try {
      const restored = service.restore(snapshot.path);
      expect(restored.previousPath).not.toBeNull();
      previousPath = restored.previousPath!;
      expect(existsSync(previousPath)).toBe(false);
      expect(readFileSync(previousPath + '-wal')).toEqual(wal);
      expect(existsSync(previousPath + '-shm')).toBe(true);
      expect(countRows(restored.path)).toBe(1);
    } finally {
      db.close();
    }

    expect(existsSync(previousPath! + '-wal')).toBe(true);
    expect(existsSync(previousPath! + '-shm')).toBe(true);
    expect(countRows(dbPath)).toBe(1);
  });

  it('allows restore when the PID file belongs to a process that has exited', async () => {
    const dbPath = join(dataDir, 'memindex.db');
    const db = openMemory(dbPath);
    const snapshot = service.takeSnapshot();
    appendRows(db, 2);
    db.close();
    const exited = Bun.spawn([process.execPath, '--eval', ''], {
      env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe',
    });
    expect(await exited.exited).toBe(0);
    writeFileSync(join(dataDir, 'worker.pid'), JSON.stringify({ pid: exited.pid }));

    const restored = service.restore(snapshot.path);

    expect(countRows(dbPath)).toBe(1);
    expect(countRows(restored.previousPath!)).toBe(3);
  });

  it.each(['invalid JSON', '{}', '{"pid":0}', '{"pid":-1}', '{"pid":"123"}'])(
    'refuses restore when worker state cannot be checked: %s', pidContents => {
      const dbPath = join(dataDir, 'memindex.db');
      openMemory(dbPath, 2).close();
      const snapshot = service.takeSnapshot();
      const original = readFileSync(dbPath);
      writeFileSync(join(dataDir, 'worker.pid'), pidContents);

      expect(() => service.restore(snapshot.path)).toThrow(/worker/i);

      expect(readFileSync(dbPath)).toEqual(original);
      expect(countRows(dbPath)).toBe(2);
      expect(readdirSync(dataDir).some(name => name.includes('before-restore'))).toBe(false);
    },
  );

  it.each(['corrupt', 'unrelated'])('refuses a %s snapshot before changing the existing database', kind => {
    const dbPath = join(dataDir, 'memindex.db');
    openMemory(dbPath, 2).close();
    const candidate = join(dataDir, 'candidate.db');
    if (kind === 'corrupt') writeFileSync(candidate, 'this is not a SQLite database');
    else {
      const db = new Database(candidate);
      db.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)');
      db.close();
    }
    const original = readFileSync(dbPath);

    expect(() => service.restore(candidate)).toThrow();

    expect(readFileSync(dbPath)).toEqual(original);
    expect(countRows(dbPath)).toBe(2);
    expect(existsSync(candidate)).toBe(true);
  });

  it('takes a due startup snapshot, skips a fresh one and stops future snapshots', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    service = new SnapshotService({ dataDir, intervalHours: 1 });
    service.start();
    expect(service.list()).toHaveLength(1);
    service.stop();
    service.start();
    expect(service.list()).toHaveLength(1);
    service.stop();

    service = new SnapshotService({ dataDir, intervalHours: 0.00001 });
    service.start();
    service.stop();
    const stoppedCount = service.list().length;
    await Bun.sleep(80);
    expect(service.list()).toHaveLength(stoppedCount);
  });

  it('does not schedule automatic snapshots when disabled', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    service = new SnapshotService({ dataDir, enabled: false, intervalHours: 0.00001 });
    service.start();
    await Bun.sleep(80);
    expect(service.list()).toHaveLength(0);
  });

  it.each([0, -1, NaN])('uses the default interval for invalid setting %s', async interval => {
    openMemory(join(dataDir, 'memindex.db')).close();
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_SNAPSHOT_INTERVAL_HOURS: String(interval) }));
    const previous = process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS;
    delete process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS;
    try {
      service = new SnapshotService({ dataDir, enabled: true });
      service.start();
      expect(service.list()).toHaveLength(1);
      await Bun.sleep(80);
      expect(service.list()).toHaveLength(1);
    } finally {
      service.stop();
      if (previous === undefined) delete process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS;
      else process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS = previous;
    }
  });

  it('retains a newly created snapshot when the keep setting is zero', () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_SNAPSHOT_KEEP: '0' }));
    const previous = process.env.MEMINDEX_SNAPSHOT_KEEP;
    delete process.env.MEMINDEX_SNAPSHOT_KEEP;
    try {
      service = new SnapshotService({ dataDir });
      const snapshot = service.takeSnapshot();
      expect(existsSync(snapshot.path)).toBe(true);
      expect(service.list().map(entry => entry.path)).toContain(snapshot.path);
      expect(countRows(snapshot.path)).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.MEMINDEX_SNAPSHOT_KEEP;
      else process.env.MEMINDEX_SNAPSHOT_KEEP = previous;
    }
  });

  it('keeps scheduling after a failed snapshot without publishing or pruning until success', async () => {
    const dbPath = join(dataDir, 'memindex.db');
    const db = new Database(dbPath);
    db.exec('CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, text TEXT NOT NULL)');
    const directory = join(dataDir, 'snapshots');
    mkdirSync(directory);
    const oldest = 'memindex-2020-01-01T00-00-00-000Z.db';
    const newest = 'memindex-2020-01-02T00-00-00-000Z.db';
    writeFileSync(join(directory, oldest), 'keep old snapshot');
    writeFileSync(join(directory, newest), 'keep newer snapshot');
    service = new SnapshotService({ dataDir, enabled: true, keep: 1, intervalHours: 0.00001 });
    try {
      expect(() => service.start()).not.toThrow();
      await Bun.sleep(80);
      expect(readdirSync(directory).sort()).toEqual([oldest, newest]);
      expect(readFileSync(join(directory, oldest), 'utf8')).toBe('keep old snapshot');
      expect(readFileSync(join(directory, newest), 'utf8')).toBe('keep newer snapshot');

      for (const table of TABLES.slice(1)) {
        db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, text TEXT NOT NULL)`);
      }
      const deadline = Date.now() + 1000;
      while (service.list().length !== 1 && Date.now() < deadline) await Bun.sleep(10);

      expect(service.list()).toHaveLength(1);
      const snapshot = service.list()[0];
      expect(basename(snapshot.path)).not.toBe(oldest);
      expect(basename(snapshot.path)).not.toBe(newest);
      expect(countRows(snapshot.path)).toBe(0);
    } finally {
      service.stop();
      db.close();
    }
  });

  it('takes another snapshot when the scheduled interval elapses', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    service = new SnapshotService({ dataDir, intervalHours: 0.00001 });
    service.start();
    const first = service.list()[0].path;
    const deadline = Date.now() + 1000;
    while (service.list().length < 2 && Date.now() < deadline) await Bun.sleep(10);
    service.stop();

    expect(service.list().length).toBeGreaterThanOrEqual(2);
    expect(service.list().map(snapshot => snapshot.path)).toContain(first);
  });

  it('does not keep an otherwise finished process alive for its next scheduled snapshot', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    const modulePath = new URL('../../src/services/infrastructure/SnapshotService.ts', import.meta.url).pathname;
    const child = Bun.spawn([process.execPath, '--eval', `
      import { SnapshotService } from ${JSON.stringify(modulePath)};
      const service = new SnapshotService({ dataDir: ${JSON.stringify(dataDir)}, intervalHours: 24 });
      service.start();
      setTimeout(() => { service.stop(); process.exitCode = 9; }, 1000).unref();
    `], { env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe' });

    const exit = await child.exited;
    await new Response(child.stderr).text();
    expect(exit).toBe(0);
  }, 5000);
});
