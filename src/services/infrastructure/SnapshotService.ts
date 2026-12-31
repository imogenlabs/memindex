import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statfsSync, unlinkSync } from 'fs';
import { join, resolve } from 'path';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { spawnSync, type ChildProcess } from 'child_process';
import { resolveDataDir, DB_FILENAME } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { spawnHidden } from '../../shared/spawn.js';
import { removeTree } from '../../shared/safe-remove.js';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { verifyWorkerPidFileOwnership, type PidInfo } from '../../supervisor/process-registry.js';
import { CHROMA_RESTORE_MARKER } from '../sync/ChromaSyncState.js';
import { markSnapshotSyncRecovery } from '../sync/SnapshotSyncRecovery.js';
import { logger } from '../../utils/logger.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { LATEST_SCHEMA_VERSION, readSchemaWriterStamp } from '../sqlite/connection.js';
import { streamSnapshot } from './snapshot-stream.js';

const MAIN_TABLES = ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts'] as const;
const SNAPSHOT_NAME = /^memindex-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db(?:\.gz)?$/;
const MAX_TIMER_MS = 2_147_483_647;
const SNAPSHOT_SPACE_RESERVE = 1_000_000_000;

export class SnapshotSkippedError extends Error {}

function snapshotCommand(args: string[]): string[] {
  const script = fileURLToPath(import.meta.url);
  const worker = script.endsWith('.ts')
    ? fileURLToPath(new URL('../worker-service.ts', import.meta.url))
    : script;
  return /[\\/](?:\$bunfs|~BUN)[\\/]/.test(script) ? args : [worker, ...args];
}

function transformSnapshot(mode: 'gzip' | 'gunzip', source: string, target: string): void {
  const result = spawnSync(process.execPath, snapshotCommand(['snapshot-stream', mode, source, target]), {
    env: sanitizeEnv(process.env), stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Snapshot compression failed: ${result.stderr.trim()}`);
}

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

type SavedSnapshot = { path: string; counts: Record<string, number> };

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
    const schema = readSchemaWriterStamp(db);
    if (schema > LATEST_SCHEMA_VERSION) {
      throw new Error(`Snapshot comes from a newer MemIndex (schema ${schema}); this version understands up to ${LATEST_SCHEMA_VERSION}`);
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

// Held by DatabaseManager until its last SQLite connection is closed. Unlike
// worker.pid this survives HTTP shutdown and is released by the OS on a crash.
export function acquireWorkerDatabaseLock(dataDir = resolveDataDir(), waitMs = 0): () => void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = new Database(join(dataDir, '.worker-database-lifecycle.db'), { create: true });
  try {
    lock.exec(`PRAGMA busy_timeout=${waitMs}; BEGIN EXCLUSIVE`);
  } catch {
    lock.close();
    throw new Error('The worker database is still open. Wait for worker shutdown to finish before restoring.');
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
  private scheduledWork: Promise<void> | null = null;
  private snapshotChild: ChildProcess | null = null;

  constructor(options: SnapshotOptions = {}) {
    this.dataDir = resolve(options.dataDir ?? resolveDataDir());
    this.dbPath = join(this.dataDir, DB_FILENAME);
    this.directory = join(this.dataDir, 'snapshots');
    const settings = SettingsDefaultsManager.loadFromFile(join(this.dataDir, 'settings.json'), true, { readOnly: true });
    this.enabled = options.enabled ?? settings.MEMINDEX_SNAPSHOT_ENABLED !== 'false';
    const configuredInterval = positive(Number(settings.MEMINDEX_SNAPSHOT_INTERVAL_HOURS), 24);
    if (configuredInterval < 1 && options.intervalHours === undefined) {
      logger.warn('DB', 'Snapshot interval is below one hour; using one hour to limit full database copies');
    }
    this.intervalMs = positive(options.intervalHours ?? Math.max(1, configuredInterval), 24) * 3_600_000;
    this.keep = Math.max(1, Math.floor(positive(options.keep ?? Number(settings.MEMINDEX_SNAPSHOT_KEEP), 3)));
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

  takeSnapshot(): SavedSnapshot {
    const release = acquireSnapshotLifecycleLock(this.dataDir);
    const job = this.saveSnapshot();
    try {
      let step = job.next();
      while (!step.done) {
        transformSnapshot('gzip', ...step.value);
        step = job.next();
      }
      return step.value;
    } catch (error) {
      job.throw(error);
      throw error;
    } finally {
      release();
    }
  }

  // The scheduled child streams directly so stopping it stops compression too.
  async takeSnapshotAsync(): Promise<SavedSnapshot> {
    const release = acquireSnapshotLifecycleLock(this.dataDir);
    const job = this.saveSnapshot();
    try {
      let step = job.next();
      while (!step.done) {
        await streamSnapshot('gzip', ...step.value);
        step = job.next();
      }
      return step.value;
    } catch (error) {
      job.throw(error);
      throw error;
    } finally {
      release();
    }
  }

  private *saveSnapshot(): Generator<[string, string], SavedSnapshot> {
    const db = new Database(this.dbPath, { readonly: true });
    let snapshotBytes: number;
    try {
      // Another process opening or closing the database holds it for an instant. Without a wait
      // the snapshot failed at once, and the next scheduled try is a whole interval away.
      db.exec('PRAGMA busy_timeout=5000');
      // page_count includes committed WAL growth that stat(database) misses.
      const { page_count } = db.query('PRAGMA page_count').get() as { page_count: number };
      const { page_size } = db.query('PRAGMA page_size').get() as { page_size: number };
      snapshotBytes = page_count * page_size;
    } finally { db.close(); }
    const space = statfsSync(this.dataDir);
    const availableBytes = space.bavail * space.bsize;
    if (!Number.isFinite(availableBytes) || space.bavail < 0 || space.bsize <= 0) {
      throw new Error('Could not check free disk space before taking a snapshot.');
    }
    // Rotation keeps the new full copy and one gzip staging file at once.
    // Include a small expansion allowance for incompressible gzip input.
    const compressionBytes = Math.max(0, ...this.list().slice(0, this.keep - 1)
      .filter(old => !old.path.endsWith('.gz')).map(old => lstatSync(old.path).size));
    const stagingBytes = compressionBytes ? compressionBytes + Math.ceil(compressionBytes / 1000) + 64 : 0;
    const requiredBytes = snapshotBytes + stagingBytes + SNAPSHOT_SPACE_RESERVE;
    const skipStatus = join(this.dataDir, 'snapshot-skip.json');
    if (availableBytes < requiredBytes) {
      const reason = `Snapshot skipped: not enough free disk space (${availableBytes} bytes free; need ${requiredBytes} bytes for the snapshot, compression and 1 GB of free space). Free some space; the next scheduled snapshot will try again.`;
      logger.warn('DB', reason);
      writeJsonFileAtomic(skipStatus, { skippedAt: new Date().toISOString(), reason, availableBytes, requiredBytes }, { mode: 0o600 });
      throw new SnapshotSkippedError(reason);
    }
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const jobId = process.env.MEMINDEX_SNAPSHOT_JOB_ID;
    const token = jobId && /^[0-9a-f-]{36}$/.test(jobId) ? jobId : randomUUID();
    const partial = join(this.directory, `.snapshot-${token}.partial`);
    try {
      // VACUUM reads a consistent SQLite snapshot. Count the verified copy,
      // without reserving writes and stalling the serving worker's connection.
      vacuumInto(this.dbPath, partial);
      const counts = verifySnapshot(partial);
      let epoch = Date.now();
      while (['.db', '.db.gz'].some(extension => existsSync(join(this.directory, `memindex-${timestamp(epoch)}${extension}`)))) epoch++;
      const file = join(this.directory, `memindex-${timestamp(epoch)}.db`);
      // Finish rotation before publishing the new plain copy. A stopped job
      // leaves the previous snapshot usable and never publishes a second one.
      for (const old of this.list().slice(0, this.keep - 1)) {
        if (old.path.endsWith('.gz')) continue;
        const compressed = old.path + '.gz';
        const staging = `${partial}.gz`;
        try {
          yield [old.path, staging];
          renameSync(staging, compressed);
          unlinkSync(old.path);
        } finally {
          if (existsSync(staging)) unlinkSync(staging);
        }
      }
      renameSync(partial, file);
      for (const old of this.list().slice(this.keep)) unlinkSync(old.path);
      if (existsSync(skipStatus)) unlinkSync(skipStatus);
      logger.info('DB', 'Memory snapshot saved', { path: file, counts });
      return { path: file, counts };
    } finally {
      if (existsSync(partial)) unlinkSync(partial);
    }
  }

  private assertWorkerStopped(): void {
    const pidFile = join(this.dataDir, 'worker.pid');
    if (!existsSync(pidFile)) return;
    let info: PidInfo;
    try {
      info = JSON.parse(readFileSync(pidFile, 'utf8'));
      if (!Number.isInteger(info?.pid) || info.pid <= 0) throw new Error('Invalid worker PID');
    } catch {
      throw new Error('Cannot check whether the worker is running. Stop the worker before restoring.');
    }
    if (verifyWorkerPidFileOwnership(info)) {
      throw new Error('The worker is running. Stop the worker before restoring.');
    }
  }

  restore(fileOrLatest: string): { path: string; previousPath: string | null } {
    const release = acquireSnapshotLifecycleLock(this.dataDir);
    let releaseDatabase: (() => void) | undefined;
    try {
      this.assertWorkerStopped();
      // Only the offline restore command waits; serving and scheduled snapshots
      // never wait synchronously for the worker's database lifetime lock.
      releaseDatabase = acquireWorkerDatabaseLock(this.dataDir, 15000);
      return this.restoreSnapshot(fileOrLatest);
    } finally {
      releaseDatabase?.();
      release();
    }
  }

  private restoreSnapshot(fileOrLatest: string): { path: string; previousPath: string | null } {
    this.assertWorkerStopped();
    let source = fileOrLatest === 'latest' ? this.list()[0]?.path : resolve(fileOrLatest);
    if (!source) throw new Error('No local snapshots are available.');
    // A path printed before rotation still identifies the same local snapshot.
    if (!existsSync(source) && this.list().some(snapshot => snapshot.path === source + '.gz')) source += '.gz';
    if (resolve(source) === this.dbPath || !lstatSync(source).isFile()) {
      throw new Error('Choose a snapshot file, rather than the current database.');
    }
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const partial = join(this.dataDir, `.restore-${randomUUID()}.partial`);
    const moved: [string, string][] = [];
    try {
      let counts: Record<string, number>;
      if (source.endsWith('.gz')) {
        transformSnapshot('gunzip', source, partial);
        counts = verifySnapshot(partial);
      } else {
        counts = verifySnapshot(source);
        vacuumInto(source, partial);
      }
      verifySnapshot(partial, counts);
      const settings = SettingsDefaultsManager.loadFromFile(join(this.dataDir, 'settings.json'), true, { readOnly: true });
      if (settings.MEMINDEX_CLOUD_SYNC_DEVICE_ID || settings.MEMINDEX_CLOUD_SYNC_TOKEN) {
        const replacement = new Database(partial);
        try {
          markSnapshotSyncRecovery(replacement, settings.MEMINDEX_CLOUD_SYNC_DEVICE_ID);
        } finally {
          replacement.close();
        }
      }
      this.assertWorkerStopped();
      // Invalidate before publication so a cleanup failure cannot leave a
      // successfully replaced database paired with old cached memories.
      writeJsonFileAtomic(join(this.dataDir, CHROMA_RESTORE_MARKER), { pending: true });
      writeJsonFileAtomic(join(this.dataDir, 'chroma-sync-state.json'), {});
      const contextCache = join(this.dataDir, 'state', 'context-cache');
      if (existsSync(contextCache)) removeTree(contextCache, this.dataDir);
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
    this.scheduledWork = this.runScheduled();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const child = this.snapshotChild;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 1000);
      killTimer.unref?.();
    }
    try {
      await this.scheduledWork;
    } finally {
      if (killTimer) clearTimeout(killTimer);
    }
  }

  private async runScheduled(): Promise<void> {
    if (this.stopped) return;
    let delay = this.intervalMs;
    try {
      const newest = this.list()[0];
      const age = newest ? Date.now() - Date.parse(newest.timestamp) : Infinity;
      if (age >= this.intervalMs) await this.takeSnapshotInChild();
      else delay = this.intervalMs - age;
    } catch (error) {
      if (!this.stopped) logger.warn('DB', 'Memory snapshot failed; the worker will keep running', {}, error instanceof Error ? error : new Error(String(error)));
    }
    if (this.stopped) return;
    this.timer = setTimeout(() => { this.scheduledWork = this.runScheduled(); }, Math.min(delay, MAX_TIMER_MS));
    this.timer.unref?.();
  }

  private takeSnapshotInChild(): Promise<void> {
    // In source runs this module lives under infrastructure/. In the packaged
    // worker it is bundled into the very entrypoint that handles snapshot CLI.
    // The parent owns this exact staging path, including when SQLite is killed
    // before the child's finally block runs. Other jobs' files stay untouched.
    const jobId = randomUUID();
    const partial = join(this.directory, `.snapshot-${jobId}.partial`);
    return new Promise((resolve, reject) => {
      const child = spawnHidden(process.execPath, snapshotCommand(['snapshot']), {
        env: { ...sanitizeEnv(process.env), MEMINDEX_DATA_DIR: this.dataDir, MEMINDEX_SNAPSHOT_KEEP: String(this.keep), MEMINDEX_SNAPSHOT_JOB_ID: jobId },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      this.snapshotChild = child;
      let stderr = '';
      child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4096); });
      child.once('error', reject);
      child.once('close', code => {
        if (this.snapshotChild === child) this.snapshotChild = null;
        try {
          for (const file of [partial, partial + '.gz']) {
            if (existsSync(file)) unlinkSync(file);
          }
        } catch (error) {
          reject(error);
          return;
        }
        if (code === 0) resolve();
        else reject(new Error(`Snapshot subprocess failed (${code}): ${stderr.trim()}`));
      });
    });
  }
}
