import { formatHostForUrl, getWorkerHost, fetchWithTimeout } from '../shared/worker-utils.js';
import { logger } from '../utils/logger.js';

interface HealthSnapshot {
  pid?: unknown;
  version?: unknown;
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

  while (Date.now() < deadline) {
    try {
      const poll = await pollHealthOnce(port, requestTimeoutMs, oldPid, expectedVersion);
      lastObserved = poll.lastObserved;
      lastPollSawHealth = true;
      if (poll.verified) {
        return { ok: true, pid: poll.verified.pid, version: poll.verified.version };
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
