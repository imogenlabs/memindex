import path from 'path';
import { readFileSync, unlinkSync } from 'fs';
import { resolveDataDir } from './paths.js';
import { writeJsonFileAtomic } from './atomic-json.js';
import { logger } from '../utils/logger.js';

export const WORKER_STANDBY_ENV = 'MEMINDEX_WORKER_STANDBY';

export const STANDBY_SELF_EXIT_MS = 120_000;

export const STANDBY_HEALTH_WAIT_MS = 20_000;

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
