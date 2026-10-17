import path from 'path';
import { readFileSync, unlinkSync } from 'fs';
import { resolveDataDir } from './paths.js';
import { writeJsonFileAtomic } from './atomic-json.js';
import { logger } from '../utils/logger.js';

/**
 * Start-before-stop on a worker version change (AMEM-78).
 *
 * A hook that finds an older worker on the port starts the new bundle as a
 * STANDBY first: it binds a free port the OS picks, answers /api/health with
 * its version, and does nothing else. It opens no database, starts no Chroma,
 * writes no PID file and runs no supervisor sweep, so it can never write the
 * SQLite store the running worker owns. Only after the standby is healthy does
 * the hook stop the old worker; it then asks the standby to take over the
 * worker port (POST /api/admin/promote), and the standby runs the normal boot
 * from there. If the standby never becomes healthy, the old worker is left
 * running and the failure is logged.
 *
 * The standby announces itself in a small record in the data folder, so a
 * later hook can pick up a standby an earlier hook ran out of time for, and so
 * nothing has to guess its port or (on Windows, where the launcher gets no PID
 * back) its process id.
 */

/** Set in the standby's environment by the launcher; removed by the standby at boot. */
export const WORKER_STANDBY_ENV = 'MEMINDEX_WORKER_STANDBY';

/** How long a standby waits to be promoted before it exits on its own. */
export const STANDBY_SELF_EXIT_MS = 120_000;

/** How long a launcher with no hook deadline waits for a new standby to answer. */
export const STANDBY_HEALTH_WAIT_MS = 20_000;

/** After a standby fails for a given bundle, hooks leave it alone this long. */
export const STANDBY_FAILURE_BACKOFF_MS = 10 * 60_000;

export interface WorkerStandbyRecord {
  pid: number;
  port: number;
  version: string;
  startedAt: string;
}

export interface WorkerStandbyFailure {
  buildKey: string;
  failedAt: string;
  reason: string;
}

function standbyRecordPath(): string {
  return path.join(resolveDataDir(), 'worker-standby.json');
}

function standbyAttemptPath(): string {
  return path.join(resolveDataDir(), 'worker-standby-attempt.json');
}

function standbyFailurePath(): string {
  return path.join(resolveDataDir(), 'worker-standby-failure.json');
}

function readJson(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

function removeFile(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.debug('SYSTEM', 'Could not remove worker standby file', {
        path: filePath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export function isStandbyBoot(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[WORKER_STANDBY_ENV] === '1';
}

export function readStandbyRecord(): WorkerStandbyRecord | null {
  const raw = readJson(standbyRecordPath()) as Partial<WorkerStandbyRecord> | null;
  if (
    !raw
    || typeof raw.pid !== 'number' || !Number.isInteger(raw.pid) || raw.pid <= 0
    || typeof raw.port !== 'number' || !Number.isInteger(raw.port) || raw.port <= 0
    || typeof raw.version !== 'string'
  ) {
    return null;
  }
  return {
    pid: raw.pid,
    port: raw.port,
    version: raw.version,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
  };
}

export function writeStandbyRecord(record: WorkerStandbyRecord): void {
  writeJsonFileAtomic(standbyRecordPath(), record);
}

/**
 * Remove the standby record. With `ownerPid`, only when the record still names
 * that process, so a standby leaving never removes a newer standby's record.
 */
export function clearStandbyRecord(ownerPid?: number): void {
  if (ownerPid !== undefined) {
    const record = readStandbyRecord();
    if (record !== null && record.pid !== ownerPid) return;
  }
  removeFile(standbyRecordPath());
}

export function readStandbyFailure(): WorkerStandbyFailure | null {
  const raw = readJson(standbyFailurePath()) as Partial<WorkerStandbyFailure> | null;
  if (!raw || typeof raw.buildKey !== 'string' || typeof raw.failedAt !== 'string') return null;
  return { buildKey: raw.buildKey, failedAt: raw.failedAt, reason: typeof raw.reason === 'string' ? raw.reason : '' };
}

export function recordStandbyFailure(buildKey: string, reason: string, now: Date = new Date()): void {
  try {
    writeJsonFileAtomic(standbyFailurePath(), { buildKey, failedAt: now.toISOString(), reason });
  } catch (error: unknown) {
    logger.warn('SYSTEM', 'Could not save the failed worker update attempt', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function clearStandbyFailure(): void {
  removeFile(standbyFailurePath());
}

/** The failure to honour for this bundle, or null when a new attempt may run. */
export function recentStandbyFailure(
  buildKey: string | null,
  nowMs: number = Date.now(),
): WorkerStandbyFailure | null {
  if (buildKey === null) return null;
  const failure = readStandbyFailure();
  if (failure === null || failure.buildKey !== buildKey) return null;
  const failedAtMs = Date.parse(failure.failedAt);
  if (!Number.isFinite(failedAtMs) || nowMs - failedAtMs >= STANDBY_FAILURE_BACKOFF_MS) return null;
  return failure;
}

/**
 * A standby launch still waiting for its first answer. Hooks with a short
 * budget give up before a standby can answer; the next hook keeps waiting on
 * this launch instead of starting the bundle again, and once the full wait has
 * passed with no answer, records the failure.
 */
export interface WorkerStandbyAttempt {
  buildKey: string;
  launchedAtMs: number;
}

export function readStandbyAttempt(): WorkerStandbyAttempt | null {
  const raw = readJson(standbyAttemptPath()) as Partial<WorkerStandbyAttempt> | null;
  if (!raw || typeof raw.buildKey !== 'string' || typeof raw.launchedAtMs !== 'number' || !Number.isFinite(raw.launchedAtMs)) {
    return null;
  }
  return { buildKey: raw.buildKey, launchedAtMs: raw.launchedAtMs };
}

export function writeStandbyAttempt(attempt: WorkerStandbyAttempt): void {
  try {
    writeJsonFileAtomic(standbyAttemptPath(), attempt);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Could not save the worker update attempt', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function clearStandbyAttempt(): void {
  removeFile(standbyAttemptPath());
}
