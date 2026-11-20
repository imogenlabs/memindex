
import net from 'net';
import { logger } from '../../utils/logger.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { isConnectionRefusedError, isUnbindablePortError } from '../../shared/connection-errors.js';
import { getOrCreateWorkerSecret, verifyWorkerIdentity, withWorkerAuth } from '../../shared/worker-auth.js';
import { readOwnedWorkerPidInfo, signalOwnedWorker, type PidInfo } from '../../supervisor/process-registry.js';

function getWorkerHost(): string {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_WORKER_HOST;
}

function formatHostForUrl(host: string): string {
  if (host.startsWith('[') && host.endsWith(']')) return host;
  return host.includes(':') ? `[${host}]` : host;
}

const HEALTH_PROBE_TIMEOUT_MS = 5_000;

async function httpRequestToWorker(
  port: number,
  endpointPath: string,
  method: string = 'GET',
  timeoutMs: number = HEALTH_PROBE_TIMEOUT_MS,
): Promise<{ ok: boolean; statusCode: number; body: string }> {
  const init: RequestInit = {
    method,
    signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
  };
  const response = await fetch(`http://${formatHostForUrl(getWorkerHost())}:${port}${endpointPath}`,
    method === 'GET' || method === 'HEAD' ? init : withWorkerAuth(init));
  let body = '';
  try {
    body = await response.text();
  } catch {
  }
  return { ok: response.ok, statusCode: response.status, body };
}

export async function isPortInUse(port: number, timeoutMs: number = HEALTH_PROBE_TIMEOUT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  if (process.platform === 'win32') {
    try {
      const response = await fetch(`http://${formatHostForUrl(getWorkerHost())}:${port}/api/health`, {
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
      if (response.ok) return true;
      logger.debug('SYSTEM', 'Windows health check returned non-ok; falling through to socket probe', {
        port,
        status: response.status,
      });
    } catch (error) {
      if (error instanceof Error) {
        logger.debug('SYSTEM', 'Windows health check threw; falling through to socket probe', {
          port,
          message: error.message,
        });
      } else {
        logger.debug('SYSTEM', 'Windows health check threw; falling through to socket probe', {
          port,
          error: String(error),
        });
      }
    }
  }

  const occupancy = await classifyPortOccupancy(port, Math.max(1, deadline - Date.now()));
  return occupancy === 'occupied' || occupancy === 'indeterminate';
}

export type PortOccupancy = 'free' | 'occupied' | 'unbindable' | 'indeterminate';

export interface PortBindProbe {
  occupancy: PortOccupancy;
  bindErrorCode?: string;
}

export async function classifyPortOccupancy(port: number, timeoutMs: number = HEALTH_PROBE_TIMEOUT_MS): Promise<PortOccupancy> {
  return (await probePortBind(port, timeoutMs)).occupancy;
}

export function probePortBind(port: number, timeoutMs: number = HEALTH_PROBE_TIMEOUT_MS): Promise<PortBindProbe> {
  if (timeoutMs <= 0) return Promise.resolve({ occupancy: 'indeterminate' });

  return new Promise((resolve) => {
    let settled = false;
    let listening = false;
    let closeRequested = false;
    let server: net.Server;
    try {
      server = net.createServer();
    } catch {
      resolve({ occupancy: 'indeterminate' });
      return;
    }
    const closeServer = (callback?: (error?: Error) => void): void => {
      if (closeRequested) {
        callback?.();
        return;
      }
      closeRequested = true;
      try {
        server.close(callback);
      } catch (error: unknown) {
        callback?.(error instanceof Error ? error : new Error(String(error)));
      }
    };

    const timer = setTimeout(() => {
      if (listening) {
        closeServer();
      } else {
        try { server.close(); } catch { }
      }
      settle({ occupancy: 'indeterminate' });
    }, timeoutMs);

    const settle = (result: PortBindProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    server.once('error', (err: NodeJS.ErrnoException) => {
      if (listening) {
        closeServer();
      } else {
        try { server.close(); } catch { }
      }
      if (err.code === 'EADDRINUSE') settle({ occupancy: 'occupied' });
      else if (isUnbindablePortError(err)) settle({ occupancy: 'unbindable', bindErrorCode: err.code });
      else settle({ occupancy: 'indeterminate' });
    });
    server.once('listening', () => {
      listening = true;
      if (settled) {
        closeServer();
        return;
      }
      try {
        closeServer((error?: Error) => settle({ occupancy: error ? 'indeterminate' : 'free' }));
      } catch {
        settle({ occupancy: 'indeterminate' });
      }
    });

    try {
      server.listen(port, getWorkerHost());
    } catch {
      try { server.close(); } catch { }
      settle({ occupancy: 'indeterminate' });
    }
  });
}

async function pollEndpointUntilOk(
  port: number,
  endpointPath: string,
  timeoutMs: number,
  retryLogMessage: string
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const remainingMs = deadline - Date.now();
      const result = await httpRequestToWorker(
        port,
        endpointPath,
        'GET',
        Math.min(HEALTH_PROBE_TIMEOUT_MS, remainingMs),
      );
      if (result.ok) return true;
    } catch (error) {
      if (error instanceof Error) {
        logger.debug('SYSTEM', retryLogMessage, {}, error);
      } else {
        logger.debug('SYSTEM', retryLogMessage, { error: String(error) });
      }
    }
    const retryDelayMs = Math.min(500, deadline - Date.now());
    if (retryDelayMs > 0) {
      await new Promise(r => setTimeout(r, retryDelayMs));
    }
  }
  return false;
}

export function waitForHealth(port: number, timeoutMs: number = 30000): Promise<boolean> {
  return pollEndpointUntilOk(port, '/api/health', timeoutMs, 'Service not ready yet, will retry');
}

export interface ReadinessWaitOptions {
  waitWhileInitializing?: boolean;
  onProgress?: (message: string) => void;
  isWorkerAlive?: () => boolean;
  pollIntervalMs?: number;
}

export class WorkerInitializationError extends Error {}

export async function waitForReadiness(
  port: number,
  timeoutMs: number = 30000,
  options: ReadinessWaitOptions = {},
): Promise<boolean> {
  // Hook callers keep their bounded wait. Interactive lifecycle commands can
  // wait through a large snapshot or migration without calling it a failure.
  if (!options.waitWhileInitializing) {
    return pollEndpointUntilOk(port, '/api/readiness', timeoutMs, 'Worker not ready yet, will retry');
  }
  let deadline = Date.now() + timeoutMs;
  let progressShown = false;
  const showProgress = () => {
    if (progressShown) return;
    progressShown = true;
    const message = 'Preparing your memory...';
    logger.info('SYSTEM', message);
    options.onProgress?.(message);
  };
  while (Date.now() < deadline || options.isWorkerAlive?.()) {
    try {
      // Synchronous database work can temporarily block even the health route.
      const probeBudget = options.isWorkerAlive?.()
        ? HEALTH_PROBE_TIMEOUT_MS
        : Math.min(HEALTH_PROBE_TIMEOUT_MS, Math.max(1, deadline - Date.now()));
      const result = await httpRequestToWorker(port, '/api/readiness', 'GET', probeBudget);
      if (result.ok) return true;
      let state: { status?: string; message?: string; reason?: string } = {};
      try { state = JSON.parse(result.body); } catch { }
      if (state?.status === 'failed') {
        throw new WorkerInitializationError(state.message || state.reason || 'The worker failed to start.');
      }
      if (result.statusCode === 503 && state?.status === 'initializing') {
        deadline = Date.now() + timeoutMs;
        showProgress();
      }
    } catch (error) {
      if (error instanceof WorkerInitializationError) throw error;
      logger.debug('SYSTEM', 'Worker not ready yet, will retry', {}, error as Error);
    }
    if (options.isWorkerAlive?.()) {
      deadline = Date.now() + timeoutMs;
      showProgress();
    }
    const delay = Math.min(options.pollIntervalMs ?? 500, deadline - Date.now());
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  }
  return false;
}

export async function waitForPortFree(port: number, timeoutMs: number = 10000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remainingMs = deadline - Date.now();
    if (!(await isPortInUse(port, Math.min(HEALTH_PROBE_TIMEOUT_MS, remainingMs)))) return true;
    const retryDelayMs = Math.min(500, deadline - Date.now());
    if (retryDelayMs > 0) {
      await new Promise(r => setTimeout(r, retryDelayMs));
    }
  }
  return false;
}

export async function httpShutdown(
  port: number,
  reason: 'stop' | 'restart' = 'stop',
  readOwnedWorker: () => PidInfo | null = () => readOwnedWorkerPidInfo(),
  stopOwnedWorker: (worker: PidInfo) => Promise<boolean> | boolean = signalOwnedWorker,
): Promise<boolean> {
  try {
    getOrCreateWorkerSecret();
    const proven = await verifyWorkerIdentity(`http://${formatHostForUrl(getWorkerHost())}:${port}`, { timeoutMs: HEALTH_PROBE_TIMEOUT_MS, fresh: true })
      .catch((error: unknown) => {
        if (error instanceof Error && isConnectionRefusedError(error)) throw error;
        logger.error('SYSTEM', 'Could not check the worker\'s identity before shutdown', { port }, error as Error);
        return false;
      });
    if (!proven) {
      // Workers before 1.4.2 cannot answer the challenge, so the one the PID file names is stopped by signal instead.
      const owned = readOwnedWorker();
      if (owned !== null && Number(owned.port) === port && await stopOwnedWorker(owned)) {
        logger.info('SYSTEM', 'Stopped the worker by its PID; the listener on its port did not prove its identity, so it was sent nothing', { port, pid: owned.pid });
      } else {
        logger.warn('SECURITY', 'Did not send a shutdown: the listener on the worker port did not prove it is this install\'s worker', { port });
      }
      return false;
    }
    const endpointPath = reason === 'restart' ? '/api/admin/shutdown?reason=restart' : '/api/admin/shutdown';
    const result = await httpRequestToWorker(port, endpointPath, 'POST');
    if (!result.ok) {
      logger.warn('SYSTEM', 'Shutdown request returned error', { status: result.statusCode });
      return false;
    }
    return true;
  } catch (error) {
    if (error instanceof Error && isConnectionRefusedError(error)) {
      logger.debug('SYSTEM', 'Worker already stopped', {}, error);
      return false;
    }
    logger.error('SYSTEM', 'Shutdown request failed unexpectedly', {}, error as Error);
    return false;
  }
}

export async function getRunningWorkerVersion(
  port: number,
  timeoutMs: number = HEALTH_PROBE_TIMEOUT_MS,
): Promise<string | null> {
  try {
    const result = await httpRequestToWorker(port, '/api/health', 'GET', timeoutMs);
    if (!result.ok) return null;
    const data = JSON.parse(result.body) as { version: string };
    return data.version;
  } catch {
    logger.debug('SYSTEM', 'Could not fetch worker version', {});
    return null;
  }
}

export interface VersionCheckResult {
  matches: boolean;
  pluginVersion: string;
  workerVersion: string | null;
}

export async function checkVersionMatch(
  port: number,
  expectedVersion: string | null,
  timeoutMs: number = HEALTH_PROBE_TIMEOUT_MS,
): Promise<VersionCheckResult> {
  const pluginVersion = expectedVersion ?? 'unknown';
  const workerVersion = await getRunningWorkerVersion(port, timeoutMs);

  if (!workerVersion || pluginVersion === 'unknown') {
    return { matches: true, pluginVersion, workerVersion };
  }

  return { matches: pluginVersion === workerVersion, pluginVersion, workerVersion };
}
