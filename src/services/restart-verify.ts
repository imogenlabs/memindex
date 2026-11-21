import { formatHostForUrl, getWorkerHost, fetchWithTimeout } from '../shared/worker-utils.js';
import { killProcessTree } from '../shared/kill-process-tree.js';
import { isTemporaryDataDir, matchWorkerDataDir } from '../shared/worker-isolation.js';
import { captureProcessStartToken } from '../shared/process-identity.js';
import { waitForPortFree, waitForReadiness, WorkerInitializationError } from './infrastructure/HealthMonitor.js';
import { readOwnedWorkerPidInfo } from '../supervisor/process-registry.js';
import { logger } from '../utils/logger.js';

interface HealthSnapshot {
  pid?: unknown;
  version?: unknown;
  dataDir?: unknown;
}

export interface RestartVerifyOptions {
  pollIntervalMs?: number;
  requestTimeoutMs?: number;
}

export type RestartVerifyResult =
  | { ok: true; pid: number; version: string }
  | {
      ok: false;
      lastObserved: string;
      lastPollSawHealth: boolean;
    };

async function fetchHealthSnapshot(port: number, timeoutMs: number): Promise<HealthSnapshot> {
  const url = `http://${formatHostForUrl(getWorkerHost())}:${port}/api/health`;
  const response = await fetchWithTimeout(url, {}, timeoutMs);
  return await response.json() as HealthSnapshot;
}

export async function getCurrentWorkerPid(port: number, timeoutMs: number = 2000): Promise<number | null> {
  try {
    const health = await fetchHealthSnapshot(port, timeoutMs);
    return typeof health.pid === 'number' ? health.pid : null;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.debug('SYSTEM', 'No reachable worker while capturing pre-restart pid', { port }, err);
    return null;
  }
}

async function pollHealthOnce(
  port: number,
  timeoutMs: number,
  oldPid: number | null,
  expectedVersion: string
): Promise<{ lastObserved: string; verified: { pid: number; version: string } | null }> {
  const health = await fetchHealthSnapshot(port, timeoutMs);
  const lastObserved = `last health payload: ${JSON.stringify({ pid: health.pid, version: health.version })}`;
  if (
    typeof health.pid === 'number' &&
    health.pid !== oldPid &&
    typeof health.version === 'string' &&
    health.version === expectedVersion
  ) {
    return { lastObserved, verified: { pid: health.pid, version: health.version } };
  }
  return { lastObserved, verified: null };
}

export async function verifyRestartedWorker(
  port: number,
  oldPid: number | null,
  expectedVersion: string,
  deadlineMs: number,
  options: RestartVerifyOptions = {}
): Promise<RestartVerifyResult> {
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  const requestTimeoutMs = options.requestTimeoutMs ?? 2000;
  const deadline = Date.now() + deadlineMs;
  let lastObserved = 'no health response observed before deadline';
  let lastPollSawHealth = false;
  const ownedReplacement = () => {
    const worker = readOwnedWorkerPidInfo();
    return worker?.startToken && Number(worker.port) === port && worker.pid !== oldPid ? worker : null;
  };
  const verifyReadyReplacement = async (pid: number): Promise<RestartVerifyResult> => {
    try {
      const ready = await waitForReadiness(port, deadlineMs, {
        waitWhileInitializing: true,
        pollIntervalMs,
        isWorkerAlive: () => ownedReplacement()?.pid === pid,
      });
      if (!ready) return { ok: false, lastObserved: 'Replacement worker did not become ready', lastPollSawHealth };
      const readyWorker = await pollHealthOnce(port, requestTimeoutMs, oldPid, expectedVersion);
      if (readyWorker.verified?.pid === pid) {
        return { ok: true, pid, version: readyWorker.verified.version };
      }
      return { ok: false, lastObserved: readyWorker.lastObserved, lastPollSawHealth: true };
    } catch (error) {
      if (error instanceof WorkerInitializationError) {
        return { ok: false, lastObserved: error.message, lastPollSawHealth };
      }
      return { ok: false, lastObserved: `connection error: ${(error as Error).message}`, lastPollSawHealth: false };
    }
  };

  while (Date.now() < deadline) {
    // The replacement writes its PID before synchronous database work can block
    // HTTP. Readiness must be awaited even before the first health reply.
    const owned = ownedReplacement();
    if (owned !== null) return verifyReadyReplacement(owned.pid);
    try {
      const poll = await pollHealthOnce(port, requestTimeoutMs, oldPid, expectedVersion);
      lastObserved = poll.lastObserved;
      lastPollSawHealth = true;
      if (poll.verified) {
        return verifyReadyReplacement(poll.verified.pid);
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.debug('SYSTEM', 'Health poll failed while verifying restarted worker', { port }, err);
      lastObserved = `connection error: ${err.message}`;
      lastPollSawHealth = false;
    }
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
  }

  return { ok: false, lastObserved, lastPollSawHealth };
}

export type ForeignWorkerResult =
  | { foreign: false }
  | { foreign: true; pid: number | null; dataDir: string; stopped: true }
  | { foreign: true; pid: number | null; dataDir: string; stopped: false; reason: 'not-temporary' | 'no-pid' | 'kill-failed' | 'still-bound' };

export type StaleWorkerResult =
  | { stale: false }
  | { stale: true; pid: number | null; version: string; stopped: boolean };

export interface ForeignWorkerDeps {
  fetchHealth?: (port: number, timeoutMs: number) => Promise<HealthSnapshot>;
  killTree?: (pid: number, startToken: string | null) => Promise<void>;
  waitForPortFree?: (port: number, timeoutMs: number) => Promise<boolean>;
  portFreeTimeoutMs?: number;
}

async function readHealth(port: number, deps: ForeignWorkerDeps): Promise<{ health: HealthSnapshot; pid: number | null; startToken: string | null } | null> {
  try {
    const health = await (deps.fetchHealth ?? fetchHealthSnapshot)(port, 2000);
    const pid = typeof health.pid === 'number' && Number.isInteger(health.pid) && health.pid > 0 && health.pid !== process.pid
      ? health.pid
      : null;
    return { health, pid, startToken: pid === null ? null : captureProcessStartToken(pid) };
  } catch {
    return null;
  }
}

async function stopReportedWorker(port: number, pid: number, startToken: string | null, deps: ForeignWorkerDeps): Promise<'stopped' | 'kill-failed' | 'still-bound'> {
  try {
    await (deps.killTree ?? ((target: number, token: string | null) =>
      killProcessTree(target, { signalMode: 'graceful', expectedStartToken: token })))(pid, startToken);
  } catch (error) {
    logger.error('SYSTEM', 'Could not stop the worker holding the port', { port, pid }, error instanceof Error ? error : new Error(String(error)));
    return 'kill-failed';
  }
  return await (deps.waitForPortFree ?? waitForPortFree)(port, deps.portFreeTimeoutMs ?? 15000) ? 'stopped' : 'still-bound';
}

// A worker that writes to another data folder is not ours to hand off to: its shutdown route
// checks its own secret, so it can only be stopped by pid. Only a test or temporary home is
// stopped that way; a worker on some other real folder may be the user's own, started with
// a MEMINDEX_DATA_DIR this shell does not have.
export async function stopForeignWorker(
  port: number,
  expectedDataDir: string,
  deps: ForeignWorkerDeps = {},
): Promise<ForeignWorkerResult> {
  const read = await readHealth(port, deps);
  if (read === null || matchWorkerDataDir(read.health.dataDir, expectedDataDir) !== 'foreign') return { foreign: false };

  const dataDir = String(read.health.dataDir);
  const { pid } = read;
  if (!isTemporaryDataDir(dataDir)) return { foreign: true, pid, dataDir, stopped: false, reason: 'not-temporary' };
  if (pid === null) return { foreign: true, pid, dataDir, stopped: false, reason: 'no-pid' };

  logger.warn('SYSTEM', 'A worker for a temporary data folder holds the port; stopping it', { port, pid, dataDir, expectedDataDir });
  const outcome = await stopReportedWorker(port, pid, read.startToken, deps);
  return outcome === 'stopped'
    ? { foreign: true, pid, dataDir, stopped: true }
    : { foreign: true, pid, dataDir, stopped: false, reason: outcome };
}

// A worker from before workers reported their data folder, of another version, that refused
// our shutdown: it holds another install's secret, so it is a stray, not the user's worker.
export async function stopStaleUnlabelledWorker(
  port: number,
  expectedVersion: string,
  deps: ForeignWorkerDeps = {},
): Promise<StaleWorkerResult> {
  const read = await readHealth(port, deps);
  if (read === null || read.health.dataDir !== undefined) return { stale: false };
  const version = typeof read.health.version === 'string' ? read.health.version : 'unknown';
  if (version === expectedVersion) return { stale: false };
  if (read.pid === null) return { stale: true, pid: null, version, stopped: false };

  logger.warn('SYSTEM', 'An older worker that refused our shutdown holds the port; stopping it', { port, pid: read.pid, version, expectedVersion });
  const outcome = await stopReportedWorker(port, read.pid, read.startToken, deps);
  return { stale: true, pid: read.pid, version, stopped: outcome === 'stopped' };
}
