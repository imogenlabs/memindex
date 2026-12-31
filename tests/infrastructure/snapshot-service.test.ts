import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { acquireSnapshotLifecycleLock, SnapshotService } from '../../src/services/infrastructure/SnapshotService.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { captureProcessStartToken } from '../../src/supervisor/process-registry.js';
import { ChromaSync } from '../../src/services/sync/ChromaSync.js';
import { ChromaSyncState } from '../../src/services/sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../../src/services/sync/ChromaMcpManager.js';
import { logger } from '../../src/utils/logger.js';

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

// While an older snapshot is compressed, its plain and gzip copies both exist for an instant.
// Count each snapshot once so that moment cannot read as another snapshot.
function snapshotCount(service: SnapshotService): number {
  return new Set(service.list().map(snapshot => snapshot.timestamp)).size;
}

// A scheduled snapshot that fails only logs a warning to a log file, and the service then waits a
// whole interval. When a wait runs long, print why: the snapshot child's state and the log lines.
function printWhySnapshotsAreMissing(service: SnapshotService): void {
  const internals = service as unknown as { dataDir: string; snapshotChild: { pid?: number; exitCode: number | null; signalCode: string | null } | null };
  const child = internals.snapshotChild;
  console.error(child
    ? `[snapshot wait] child ${child.pid} exitCode=${child.exitCode} signal=${child.signalCode}`
    : '[snapshot wait] no snapshot child is running');
  // Only a report: a log that cannot be read is named and skipped, never a failure of the wait.
  for (const dir of [join(internals.dataDir, 'logs'), join(process.env.MEMINDEX_DATA_DIR ?? '', 'logs')]) {
    let files: string[] = [];
    try { files = existsSync(dir) ? readdirSync(dir) : []; } catch (error) { console.error(`[snapshot wait] cannot list ${dir}: ${String(error)}`); }
    for (const file of files) {
      try {
        const lines = readFileSync(join(dir, file), 'utf8').split('\n').filter(line => /snapshot/i.test(line)).slice(-20);
        console.error(`[snapshot wait] ${join(dir, file)}:\n${lines.join('\n')}`);
      } catch (error) {
        console.error(`[snapshot wait] cannot read ${join(dir, file)}: ${String(error)}`);
      }
    }
  }
}

async function waitForSnapshots(service: SnapshotService, count = 1): Promise<void> {
  const deadline = Date.now() + 10000;
  // Report at the halfway mark: several tests' own limit is 10 s, which ends them before this wait.
  let reported = false;
  while (snapshotCount(service) < count && Date.now() < deadline) {
    if (!reported && deadline - Date.now() < 5000) { printWhySnapshotsAreMissing(service); reported = true; }
    await Bun.sleep(10);
  }
  expect(service.list().length).toBeGreaterThanOrEqual(count);
}

describe('local memory snapshots', () => {
  let dataDir: string;
  let service: SnapshotService;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'memindex-snapshot-'));
    service = new SnapshotService({ dataDir });
  });

  afterEach(async () => {
    await service.stop();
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
    expect(existsSync(`${newer}.gz`)).toBe(true);
    expect(readFileSync(join(directory, 'notes.db'), 'utf8')).toBe('keep unrelated database');
    expect(readFileSync(join(directory, 'memindex-not-a-timestamp.db'), 'utf8')).toBe('keep unknown file');
    expect(existsSync(join(directory, 'memindex-2020-01-03T00-00-00-000Z.db'))).toBe(true);
    expect(service.list().map(snapshot => snapshot.path)).toEqual([latest.path, `${newer}.gz`]);
  });

  it('refuses restore when the worker PID is alive without changing either database', () => {
    const dbPath = join(dataDir, 'memindex.db');
    const db = openMemory(dbPath);
    const snapshot = service.takeSnapshot();
    appendRows(db, 2);
    db.close();
    writeFileSync(join(dataDir, 'worker.pid'), JSON.stringify({ pid: process.pid, port: 37777, startToken: captureProcessStartToken(process.pid) }));

    expect(() => service.restore(snapshot.path)).toThrow(/worker.*running|stop.*worker/i);

    expect(countRows(dbPath)).toBe(3);
    expect(countRows(snapshot.path)).toBe(1);
  });

  it('refuses a snapshot from a newer MemIndex without touching the live database', () => {
    const dbPath = join(dataDir, 'memindex.db');
    const db = openMemory(dbPath);
    const snapshot = service.takeSnapshot();
    appendRows(db, 2);
    db.close();
    const newer = new Database(snapshot.path);
    newer.exec('PRAGMA user_version=9999');
    newer.close();

    expect(() => service.restore(snapshot.path)).toThrow(/newer MemIndex/);

    expect(countRows(dbPath)).toBe(3);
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

  it('waits for database teardown after shutdown has removed the worker PID file', async () => {
    const managerPath = new URL('../../src/services/worker/DatabaseManager.ts', import.meta.url).href;
    const shutdownPath = new URL('../../src/services/infrastructure/GracefulShutdown.ts', import.meta.url).href;
    const ready = join(dataDir, 'ready');
    const stop = join(dataDir, 'stop');
    const pidRemoved = join(dataDir, 'pid-removed');
    const closed = join(dataDir, 'database-closed');
    writeFileSync(join(dataDir, 'settings.json'), '{}');
    const child = Bun.spawn([process.execPath, '--eval', `
      import { DatabaseManager } from ${JSON.stringify(managerPath)};
      import { performGracefulShutdown } from ${JSON.stringify(shutdownPath)};
      import { existsSync, writeFileSync, unlinkSync } from 'fs';
      const manager = new DatabaseManager();
      await manager.initialize();
      writeFileSync(${JSON.stringify(join(dataDir, 'worker.pid'))}, JSON.stringify({ pid: process.pid }));
      writeFileSync(${JSON.stringify(ready)}, 'ready');
      const deadline = Date.now() + 10000;
      while (!existsSync(${JSON.stringify(stop)}) && Date.now() < deadline) await Bun.sleep(5);
      await performGracefulShutdown({
        server: null,
        sessionManager: { shutdownAll: async () => {
          unlinkSync(${JSON.stringify(join(dataDir, 'worker.pid'))});
          writeFileSync(${JSON.stringify(pidRemoved)}, 'removed');
          await Bun.sleep(500);
        } },
        dbManager: { close: async () => {
          await manager.close();
          writeFileSync(${JSON.stringify(closed)}, 'closed');
        } },
      });
    `], { env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, MEMINDEX_CHROMA_ENABLED: 'false', MEMINDEX_TELEMETRY: '0' }, stdout: 'pipe', stderr: 'pipe' });
    const deadline = Date.now() + 5000;
    try {
      while (!existsSync(ready) && Date.now() < deadline) await Bun.sleep(10);
      expect(existsSync(ready)).toBe(true);
      const snapshot = service.takeSnapshot();
      writeFileSync(stop, 'stop');
      while (!existsSync(pidRemoved) && Date.now() < deadline) await Bun.sleep(5);
      expect(existsSync(pidRemoved)).toBe(true);
      expect(existsSync(closed)).toBe(false);
      service.restore(snapshot.path);
      expect(existsSync(closed)).toBe(true);
      expect(countRows(join(dataDir, 'memindex.db'))).toBe(0);
    } finally {
      writeFileSync(stop, 'stop');
      expect({ code: await child.exited, stderr: await new Response(child.stderr).text() }).toEqual({ code: 0, stderr: '' });
    }
  }, 15000);

  it('restores when a live PID has a different start token', () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    const snapshot = service.takeSnapshot();
    expect(captureProcessStartToken(process.pid)).not.toBeNull();
    writeFileSync(join(dataDir, 'worker.pid'), JSON.stringify({ pid: process.pid, startToken: 'previous-process-start' }));

    expect(countRows(service.restore(snapshot.path).path)).toBe(1);
  });

  it('clears persisted context renders only for a successful restore', () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    const snapshot = service.takeSnapshot();
    const cache = join(dataDir, 'state', 'context-cache');
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'project.json'), 'old memories');
    writeFileSync(join(dataDir, 'state', 'other.json'), 'keep other state');

    expect(() => service.restore(join(dataDir, 'missing.db'))).toThrow();
    expect(existsSync(join(cache, 'project.json'))).toBe(true);
    service.restore(snapshot.path);

    expect(existsSync(cache)).toBe(false);
    expect(readFileSync(join(dataDir, 'state', 'other.json'), 'utf8')).toBe('keep other state');
  });

  it('rebuilds stale Chroma documents and checkpoints before search can use the restored database', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    const snapshot = service.takeSnapshot();
    const checkpoint = join(dataDir, 'chroma-sync-state.json');
    writeFileSync(checkpoint, JSON.stringify({ old: { observations: 999, summaries: 99, prompts: 9 } }));
    service.restore(snapshot.path);
    expect(JSON.parse(readFileSync(checkpoint, 'utf8'))).toEqual({});

    const previous = process.env.MEMINDEX_DATA_DIR;
    process.env.MEMINDEX_DATA_DIR = dataDir;
    ChromaSyncState.resetCacheForTests();
    const documents = new Map([['obs_1', 'wrong content'], ['obs_999', 'absent in restored database']]);
    let unavailable = true;
    const call = spyOn(ChromaMcpManager.getInstance(), 'callTool').mockImplementation(async (tool, args) => {
      if (tool === 'chroma_delete_collection') {
        if (unavailable) throw new Error('Chroma offline');
        expect(args).toEqual({ collection_name: 'cm__memindex' });
        documents.clear();
      } else if (tool !== 'chroma_create_collection') throw new Error(`Unexpected Chroma tool: ${tool}`);
      return {};
    });
    try {
      const sync = new ChromaSync('memindex');
      await expect(sync.ensureCollectionExists()).rejects.toThrow('Chroma offline');
      expect(documents.size).toBe(2);
      unavailable = false;
      await sync.ensureCollectionExists();
      expect(documents.size).toBe(0);
      expect(ChromaSyncState.get('old')).toEqual({ observations: 0, summaries: 0, prompts: 0 });
      documents.set('restored', 'restored content');
      await new ChromaSync('memindex').ensureCollectionExists();
      expect(documents.get('restored')).toBe('restored content');
    } finally {
      call.mockRestore();
      if (previous === undefined) delete process.env.MEMINDEX_DATA_DIR;
      else process.env.MEMINDEX_DATA_DIR = previous;
      ChromaSyncState.resetCacheForTests();
    }
  });

  it('waits for a process that holds the whole database for a moment', async () => {
    const dbPath = join(dataDir, 'memindex.db');
    openMemory(dbPath).close();
    const holder = Bun.spawn([process.execPath, '--eval', `
      import { Database } from 'bun:sqlite';
      const db = new Database(${JSON.stringify(dbPath)});
      db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO observations (text) VALUES (\\'held\\'); COMMIT');
      console.log('held');
      await Bun.sleep(700);
      db.close();
    `], { env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe' });
    try {
      const { value } = await holder.stdout.getReader().read();
      expect(new TextDecoder().decode(value)).toContain('held');
      expect(countRows(service.takeSnapshot().path)).toBe(2);
    } finally {
      await holder.exited;
    }
  }, 10000);

  it('keeps the event loop responsive while a scheduled snapshot waits for a writer', async () => {
    const db = openMemory(join(dataDir, 'memindex.db'));
    db.exec('BEGIN IMMEDIATE');
    service = new SnapshotService({ dataDir, intervalHours: 24 });
    const started = performance.now();
    try {
      service.start();
      await Bun.sleep(30);
      expect(performance.now() - started).toBeLessThan(500);
    } finally {
      db.exec('ROLLBACK');
      db.close();
      await waitForSnapshots(service);
      await service.stop();
    }
    expect(service.list()).toHaveLength(1);
    expect(countRows(service.list()[0].path)).toBe(1);
  }, 10000);

  it('allows serving writes during a scheduled copy and integrity scan', async () => {
    const db = openMemory(join(dataDir, 'memindex.db'));
    db.exec('INSERT INTO observations (text) VALUES (zeroblob(67108864)); PRAGMA busy_timeout=0');
    service = new SnapshotService({ dataDir, intervalHours: 24 });
    service.start();
    try {
      const directory = join(dataDir, 'snapshots');
      const deadline = Date.now() + 5000;
      let copying = false;
      while (Date.now() < deadline) {
        copying = existsSync(directory) && readdirSync(directory).some(file => file.endsWith('.partial') && statSync(join(directory, file)).size > 0);
        if (copying) break;
        await Bun.sleep(1);
      }
      expect(copying).toBe(true);
      expect(() => db.exec("INSERT INTO observations (text) VALUES ('captured while copying')")).not.toThrow();
      await waitForSnapshots(service);
      const copy = new Database(service.list()[0].path, { readonly: true });
      try {
        expect(copy.query('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
      } finally { copy.close(); }
    } finally {
      await service.stop();
      db.close();
    }
  }, 15000);

  it('bounds shutdown by cancelling an owned snapshot child stuck on the database', async () => {
    const db = openMemory(join(dataDir, 'memindex.db'));
    db.exec('PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE');
    service.start();
    await Bun.sleep(100);
    const stoppedAt = performance.now();
    try {
      await service.stop();
      expect(performance.now() - stoppedAt).toBeLessThan(1500);
      expect(service.list()).toHaveLength(0);
    } finally {
      db.exec('ROLLBACK');
      db.close();
    }
  }, 10000);

  it('removes the owned partial output after cancelling a copy already in progress', async () => {
    const db = openMemory(join(dataDir, 'memindex.db'));
    db.exec('INSERT INTO observations (text) VALUES (zeroblob(67108864))');
    db.close();
    service.start();
    const directory = join(dataDir, 'snapshots');
    const deadline = Date.now() + 5000;
    let copying = false;
    while (Date.now() < deadline) {
      copying = existsSync(directory) && readdirSync(directory).some(file => file.endsWith('.partial') && statSync(join(directory, file)).size > 0);
      if (copying) break;
      await Bun.sleep(1);
    }
    expect(copying).toBe(true);
    writeFileSync(join(directory, '.snapshot-unrelated.partial'), 'preserve another job');

    await service.stop();

    expect(readdirSync(directory).filter(file => file.endsWith('.partial'))).toEqual(['.snapshot-unrelated.partial']);
  }, 10000);

  it('schedules snapshots from a standalone executable using its command arguments', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    const modulePath = new URL('../../src/services/infrastructure/SnapshotService.ts', import.meta.url).pathname;
    const entry = join(dataDir, 'standalone.ts');
    const binary = join(dataDir, process.platform === 'win32' ? 'snapshot-fixture.exe' : 'snapshot-fixture');
    writeFileSync(entry, `
      import { SnapshotService } from ${JSON.stringify(modulePath)};
      const service = new SnapshotService({ intervalHours: 24 });
      if (process.argv[2] === 'snapshot') service.takeSnapshot();
      else if (process.argv.length > 2) throw new Error('Unexpected snapshot arguments: ' + JSON.stringify(process.argv));
      else {
        service.start();
        const deadline = Date.now() + 3000;
        while (service.list().length === 0 && Date.now() < deadline) await Bun.sleep(10);
        await service.stop();
        if (service.list().length !== 1) throw new Error('No standalone snapshot');
      }
    `);
    const build = Bun.spawn([process.execPath, 'build', '--compile', entry, '--outfile', binary], {
      env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe',
    });
    const buildError = await new Response(build.stderr).text();
    if (await build.exited !== 0) throw new Error(buildError);
    const run = Bun.spawn([binary], {
      env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe',
    });
    expect({ code: await run.exited, stderr: await new Response(run.stderr).text() }).toEqual({ code: 0, stderr: '' });
    expect(service.list()).toHaveLength(1);
    expect(countRows(service.list()[0].path)).toBe(1);
  }, 15000);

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
    await waitForSnapshots(service);
    expect(service.list()).toHaveLength(1);
    await service.stop();
    service.start();
    expect(service.list()).toHaveLength(1);
    await service.stop();

    service = new SnapshotService({ dataDir, intervalHours: 0.00001 });
    service.start();
    await service.stop();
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

  it('MEMINDEX_SNAPSHOT_ENABLED=false in settings turns automatic snapshots off', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_SNAPSHOT_ENABLED: 'false' }));
    const previous = process.env.MEMINDEX_SNAPSHOT_ENABLED;
    delete process.env.MEMINDEX_SNAPSHOT_ENABLED;
    try {
      service = new SnapshotService({ dataDir, intervalHours: 0.00001 });
      service.start();
      await Bun.sleep(80);
      expect(service.list()).toHaveLength(0);
    } finally {
      await service.stop();
      if (previous === undefined) delete process.env.MEMINDEX_SNAPSHOT_ENABLED;
      else process.env.MEMINDEX_SNAPSHOT_ENABLED = previous;
    }
  });

  it.each([0, -1, NaN])('uses the default interval for invalid setting %s', async interval => {
    openMemory(join(dataDir, 'memindex.db')).close();
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_SNAPSHOT_INTERVAL_HOURS: String(interval) }));
    const previous = process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS;
    delete process.env.MEMINDEX_SNAPSHOT_INTERVAL_HOURS;
    try {
      service = new SnapshotService({ dataDir, enabled: true });
      service.start();
      await waitForSnapshots(service);
      expect(service.list()).toHaveLength(1);
      await Bun.sleep(80);
      expect(service.list()).toHaveLength(1);
    } finally {
      await service.stop();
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
    const warning = spyOn(logger, 'warn');
    try {
      expect(() => service.start()).not.toThrow();
      const failureDeadline = Date.now() + 5000;
      while (!warning.mock.calls.some(args => String(args[1]).includes('Memory snapshot failed')) && Date.now() < failureDeadline) await Bun.sleep(10);
      expect(warning.mock.calls.some(args => String(args[1]).includes('Memory snapshot failed'))).toBe(true);
      expect(readdirSync(directory).sort()).toEqual([oldest, newest]);
      expect(readFileSync(join(directory, oldest), 'utf8')).toBe('keep old snapshot');
      expect(readFileSync(join(directory, newest), 'utf8')).toBe('keep newer snapshot');

      for (const table of TABLES.slice(1)) {
        db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, text TEXT NOT NULL)`);
      }
      const deadline = Date.now() + 5000;
      while (service.list().length !== 1 && Date.now() < deadline) await Bun.sleep(10);

      expect(service.list()).toHaveLength(1);
      const snapshot = service.list()[0];
      expect(basename(snapshot.path)).not.toBe(oldest);
      expect(basename(snapshot.path)).not.toBe(newest);
      expect(countRows(snapshot.path)).toBe(0);
    } finally {
      await service.stop();
      warning.mockRestore();
      db.close();
    }
  }, 15000);

  it('takes another snapshot when the scheduled interval elapses', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    service = new SnapshotService({ dataDir, intervalHours: 0.00001 });
    service.start();
    await waitForSnapshots(service);
    const first = service.list()[0].path;
    await waitForSnapshots(service, 2);
    await service.stop();

    expect(service.list().length).toBeGreaterThanOrEqual(2);
    expect(service.list().map(snapshot => snapshot.path)).toContain(`${first}.gz`);
  });

  it('does not keep an otherwise finished process alive for its next scheduled snapshot', async () => {
    openMemory(join(dataDir, 'memindex.db')).close();
    const modulePath = new URL('../../src/services/infrastructure/SnapshotService.ts', import.meta.url).pathname;
    const child = Bun.spawn([process.execPath, '--eval', `
      import { SnapshotService } from ${JSON.stringify(modulePath)};
      const service = new SnapshotService({ dataDir: ${JSON.stringify(dataDir)}, intervalHours: 24 });
      service.start();
      // The sentinel is unref'd, so a passing child exits long before it fires. Give a busy build
      // machine time to finish the first snapshot; only a timer that pins the process reaches it.
      setTimeout(() => { service.stop(); process.exitCode = 9; }, 8000).unref();
    `], { env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe' });

    const exit = await child.exited;
    await new Response(child.stderr).text();
    expect(exit).toBe(0);
  }, 15000);
});
