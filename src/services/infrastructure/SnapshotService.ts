import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'fs';
import { join, resolve } from 'path';
import { randomUUID } from 'crypto';
import { resolveDataDir, DB_FILENAME } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { logger } from '../../utils/logger.js';

const MAIN_TABLES = ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts'] as const;
const SNAPSHOT_NAME = /^memindex-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db$/;
const MAX_TIMER_MS = 2_147_483_647;

export interface SnapshotOptions {
  dataDir?: string;
  enabled?: boolean;
  intervalHours?: number;
  keep?: number;
}

export interface LocalSnapshot {
  path: string;
  timestamp: string;
}

function timestamp(epoch = Date.now()): string {
  return new Date(epoch).toISOString().replace(/[:.]/g, '-');
}

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function rowCounts(db: Database): Record<string, number> {
  return Object.fromEntries(MAIN_TABLES.map(table => {
    const row = db.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
    return [table, row.count];
  }));
}

function verifySnapshot(file: string, expected?: Record<string, number>): Record<string, number> {
  const db = new Database(file, { readonly: true });
  try {
    const integrity = db.query('PRAGMA integrity_check').all() as { integrity_check: string }[];
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      throw new Error(`Snapshot failed its integrity check: ${file}`);
    }
    const counts = rowCounts(db);
    for (const table of MAIN_TABLES) {
      if (expected && counts[table] !== expected[table]) {
        throw new Error(`Snapshot row count differs for ${table}`);
      }
    }
    return counts;
  } finally {
    db.close();
  }
}

function vacuumInto(source: string, target: string): void {
  const db = new Database(source, { readonly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
    // VACUUM creates its output; reserving the filename beforehand makes Bun's
    // SQLite reject it. Restrict permissions after the copy, before publication.
    db.query('VACUUM INTO ?').run(target);
    chmodSync(target, 0o600);
  } finally {
    db.close();
  }
}

// SQLite releases this lock even after a crash. Keep its file in place so every
// process locks the same inode, including when the memory database is renamed.
export function acquireSnapshotLifecycleLock(dataDir = resolveDataDir()): () => void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = new Database(join(dataDir, '.snapshot-lifecycle.db'), { create: true });
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
  } catch {
    lock.close();
    throw new Error('A snapshot, restore or worker startup is in progress. Try again when it finishes.');
  }
  return () => lock.close();
}

export class SnapshotService {
  private readonly dataDir: string;
  private readonly dbPath: string;
  private readonly directory: string;
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly keep: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;

  constructor(options: SnapshotOptions = {}) {
    this.dataDir = resolve(options.dataDir ?? resolveDataDir());
    this.dbPath = join(this.dataDir, DB_FILENAME);
    this.directory = join(this.dataDir, 'snapshots');
    const settings = SettingsDefaultsManager.loadFromFile(join(this.dataDir, 'settings.json'), true, { readOnly: true });
    this.enabled = options.enabled ?? settings.MEMINDEX_SNAPSHOT_ENABLED !== 'false';
    this.intervalMs = positive(options.intervalHours ?? Number(settings.MEMINDEX_SNAPSHOT_INTERVAL_HOURS), 24) * 3_600_000;
    this.keep = Math.max(1, Math.floor(positive(options.keep ?? Number(settings.MEMINDEX_SNAPSHOT_KEEP), 7)));
  }

  list(): LocalSnapshot[] {
    if (!existsSync(this.directory)) return [];
    return readdirSync(this.directory, { withFileTypes: true }).flatMap(entry => {
      const match = SNAPSHOT_NAME.exec(entry.name);
      if (!entry.isFile() || !match) return [];
      const iso = match[1].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
      if (!Number.isFinite(Date.parse(iso)) || timestamp(Date.parse(iso)) !== match[1]) return [];
      return [{ path: join(this.directory, entry.name), timestamp: iso }];
    }).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  takeSnapshot(): { path: string; counts: Record<string, number> } {
    const release = acquireSnapshotLifecycleLock(this.dataDir);
    try {
      return this.saveSnapshot();
    } finally {
      release();
    }
  }

  private saveSnapshot(): { path: string; counts: Record<string, number> } {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const partial = join(this.directory, `.snapshot-${randomUUID()}.partial`);
    const guard = new Database(this.dbPath, { readwrite: true, create: false });
    try {
      // A separate connection reserves writes while VACUUM reads. VACUUM itself
      // cannot run inside a transaction; both the counts and copy see this state.
      guard.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
      const counts = rowCounts(guard);
      vacuumInto(this.dbPath, partial);
      guard.exec('ROLLBACK');
      verifySnapshot(partial, counts);
      let epoch = Date.now();
      while (existsSync(join(this.directory, `memindex-${timestamp(epoch)}.db`))) epoch++;
      const file = join(this.directory, `memindex-${timestamp(epoch)}.db`);
      renameSync(partial, file);
      for (const old of this.list().slice(this.keep)) unlinkSync(old.path);
      logger.info('DB', 'Memory snapshot saved', { path: file, counts });
      return { path: file, counts };
    } finally {
      guard.close();
      if (existsSync(partial)) unlinkSync(partial);
    }
  }

  private assertWorkerStopped(): void {
    const pidFile = join(this.dataDir, 'worker.pid');
    if (!existsSync(pidFile)) return;
    let pid: number;
    try {
      pid = JSON.parse(readFileSync(pidFile, 'utf8')).pid;
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('Invalid worker PID');
    } catch {
      throw new Error('Cannot check whether the worker is running. Stop the worker before restoring.');
    }
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
      throw new Error('Cannot check whether the worker is running. Stop the worker before restoring.');
    }
    throw new Error('The worker is running. Stop the worker before restoring.');
  }

  restore(fileOrLatest: string): { path: string; previousPath: string | null } {
    const release = acquireSnapshotLifecycleLock(this.dataDir);
    try {
      return this.restoreSnapshot(fileOrLatest);
    } finally {
      release();
    }
  }

  private restoreSnapshot(fileOrLatest: string): { path: string; previousPath: string | null } {
    this.assertWorkerStopped();
    const source = fileOrLatest === 'latest' ? this.list()[0]?.path : resolve(fileOrLatest);
    if (!source) throw new Error('No local snapshots are available.');
    if (resolve(source) === this.dbPath || !lstatSync(source).isFile()) {
      throw new Error('Choose a snapshot file, rather than the current database.');
    }
    const counts = verifySnapshot(source);
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const partial = join(this.dataDir, `.restore-${randomUUID()}.partial`);
    const moved: [string, string][] = [];
    try {
      vacuumInto(source, partial);
      verifySnapshot(partial, counts);
      this.assertWorkerStopped();
      let previousPath: string | null = null;
      const suffixes = ['', '-wal', '-shm', '-journal'];
      if (suffixes.some(suffix => existsSync(this.dbPath + suffix))) {
        let epoch = Date.now();
        while (suffixes.some(suffix => existsSync(`${this.dbPath}.before-restore-${timestamp(epoch)}${suffix}`))) epoch++;
        previousPath = `${this.dbPath}.before-restore-${timestamp(epoch)}`;
        // Preserve the whole set, including committed WAL rows and unreadable or
        // orphaned files. Recovery must not depend on opening the damaged store.
        for (const suffix of suffixes) {
          const from = this.dbPath + suffix;
          const to = previousPath + suffix;
          if (!existsSync(from)) continue;
          renameSync(from, to);
          moved.push([from, to]);
        }
      }
      renameSync(partial, this.dbPath);
      return { path: this.dbPath, previousPath };
    } catch (error) {
      for (const [from, to] of moved.reverse()) renameSync(to, from);
      throw error;
    } finally {
      if (existsSync(partial)) unlinkSync(partial);
    }
  }

  start(): void {
    if (!this.enabled || !this.stopped) return;
    this.stopped = false;
    this.runScheduled();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private runScheduled(): void {
    if (this.stopped) return;
    let delay = this.intervalMs;
    try {
      const newest = this.list()[0];
      const age = newest ? Date.now() - Date.parse(newest.timestamp) : Infinity;
      if (age >= this.intervalMs) this.takeSnapshot();
      else delay = this.intervalMs - age;
    } catch (error) {
      logger.warn('DB', 'Memory snapshot failed; the worker will keep running', {}, error instanceof Error ? error : new Error(String(error)));
    }
    if (this.stopped) return;
    this.timer = setTimeout(() => this.runScheduled(), Math.min(delay, MAX_TIMER_MS));
    this.timer.unref?.();
  }
}
