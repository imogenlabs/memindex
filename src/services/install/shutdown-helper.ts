import { createConnection } from 'node:net';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { getOrCreateWorkerSecret, verifyWorkerIdentity, withWorkerAuth } from '../../shared/worker-auth.js';
import { readOwnedWorkerPidInfo, signalOwnedWorker, verifyWorkerPidFileOwnership, type PidInfo } from '../../supervisor/process-registry.js';
import { TERMINATE_THEN_FORCE_KILL_WAIT_MS } from '../../supervisor/shutdown.js';
import { getPlatformTimeout } from '../infrastructure/ProcessManager.js';

export type ShutdownBlocker =
  | { kind: 'worker-still-running'; pid: number | null }
  | { kind: 'port-rebound'; ownerPid: number | null }
  | { kind: 'port-held-by-other-process' };

export type ShutdownResult =
  | { stopped: true; workerWasRunning: boolean }
  | { stopped: false; workerWasRunning: boolean; blocker: ShutdownBlocker };

export type PortProbeResult = 'open' | 'refused' | 'no-answer';

export interface ShutdownProbes {
  readOwnedWorker: () => PidInfo | null;
  isOwnedWorkerAlive: (worker: PidInfo) => boolean;
  probePort: (port: number, timeoutMs: number) => Promise<PortProbeResult>;
  readAnsweringWorkerPid: (port: number, timeoutMs: number) => Promise<number | null>;
  provesIdentity?: (port: number, timeoutMs: number) => Promise<boolean>;
  stopOwnedWorker?: (worker: PidInfo) => Promise<boolean> | boolean;
}

const SHUTDOWN_REQUEST_TIMEOUT_MS = 5000;
const HEALTH_PID_TIMEOUT_MS = 2000;
const PORT_PROBE_TIMEOUT_MS = 3000;
const POLL_INTERVAL_MS = 500;
const TELEMETRY_SHUTDOWN_FLUSH_TIMEOUT_MS = 3000;
const WORKER_GRACEFUL_SHUTDOWN_DEADLINE_BASE_MS = 10000;

/**
 * Bound matching the worker's own shutdown sequence: telemetry flush (3s),
 * graceful drain deadline (10s / 20s on Windows), force-stop + supervisor
 * cascade (2 * 6s), plus one poll interval (0.5s) = 25.5s (35.5s on Windows).
 */
export const WORKER_EXIT_WAIT_MS = TELEMETRY_SHUTDOWN_FLUSH_TIMEOUT_MS
  + getPlatformTimeout(WORKER_GRACEFUL_SHUTDOWN_DEADLINE_BASE_MS)
  + 2 * TERMINATE_THEN_FORCE_KILL_WAIT_MS
  + POLL_INTERVAL_MS;

export function probeLoopbackPort(port: number, timeoutMs: number): Promise<PortProbeResult> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (result: PortProbeResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.once('connect', () => finish('open'));
    socket.once('error', (error) => finish(isConnectionRefusedError(error) ? 'refused' : 'no-answer'));
    socket.setTimeout(timeoutMs, () => finish('no-answer'));
  });
}

export async function readAnsweringWorkerPid(port: number, timeoutMs: number): Promise<number | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const body = (await response.json()) as { pid?: unknown };
    return typeof body.pid === 'number' && Number.isInteger(body.pid) && body.pid > 0 ? body.pid : null;
  } catch {
    return null;
  }
}

export function workerOnPortProvesIdentity(port: number, timeoutMs: number): Promise<boolean> {
  return verifyWorkerIdentity(`http://127.0.0.1:${port}`, { timeoutMs, fresh: true }).catch(() => false);
}

const DEFAULT_PROBES: ShutdownProbes = {
  provesIdentity: workerOnPortProvesIdentity,
  stopOwnedWorker: signalOwnedWorker,
  readOwnedWorker: () => readOwnedWorkerPidInfo(),
  isOwnedWorkerAlive: (worker) => verifyWorkerPidFileOwnership(worker),
  probePort: probeLoopbackPort,
  readAnsweringWorkerPid,
};

export async function shutdownWorkerAndWait(
  port: number | string,
  timeoutMs: number = 10000,
  probes: ShutdownProbes = DEFAULT_PROBES,
): Promise<ShutdownResult> {
  const portNumber = Number(port);
  const readOwnedWorkerOnPort = (): PidInfo | null => {
    const recorded = probes.readOwnedWorker();
    return recorded && (!recorded.port || Number(recorded.port) === portNumber) ? recorded : null;
  };
  const ownedWorker = readOwnedWorkerOnPort();
  const answeringPidBefore = ownedWorker ? null : await probes.readAnsweringWorkerPid(portNumber, HEALTH_PID_TIMEOUT_MS);

  let shutdownAccepted = false;
  const provesIdentity = probes.provesIdentity ?? workerOnPortProvesIdentity;
  const stopOwnedWorker = probes.stopOwnedWorker ?? signalOwnedWorker;
  try {
    getOrCreateWorkerSecret();
    if (await provesIdentity(portNumber, HEALTH_PID_TIMEOUT_MS)) {
      const response = await fetch(`http://127.0.0.1:${portNumber}/api/admin/shutdown`, withWorkerAuth({
        method: 'POST',
        signal: AbortSignal.timeout(SHUTDOWN_REQUEST_TIMEOUT_MS),
      }));
      if (!response.ok) {
        return ownedWorker
          ? { workerWasRunning: true, stopped: false, blocker: { kind: 'worker-still-running', pid: ownedWorker.pid } }
          : { workerWasRunning: false, stopped: false, blocker: { kind: 'port-held-by-other-process' } };
      }
      shutdownAccepted = true;
    } else if (
      !ownedWorker
      || (await probes.readAnsweringWorkerPid(portNumber, HEALTH_PID_TIMEOUT_MS)) !== ownedWorker.pid
      || !(await stopOwnedWorker(ownedWorker))
    ) {
      // An unproven listener gets nothing. Our own worker from before 1.4.2 cannot prove itself, so when the port
      // reports the PID the PID file names, that process is signalled instead.
      throw Object.assign(new Error('The listener on the worker port did not prove it is this install\'s worker'), { code: 'EUNVERIFIED' });
    }
  } catch (error) {
    if (isConnectionRefusedError(error)) return { workerWasRunning: false, stopped: true };
  }

  const identifiedAsWorker = shutdownAccepted || ownedWorker !== null;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await workerIsGone(portNumber, ownedWorker, probes)) {
      return { workerWasRunning: identifiedAsWorker, stopped: true };
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  if (ownedWorker && probes.isOwnedWorkerAlive(ownedWorker)) {
    return {
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'worker-still-running', pid: ownedWorker.pid },
    };
  }
  if (!identifiedAsWorker) {
    return { workerWasRunning: false, stopped: false, blocker: { kind: 'port-held-by-other-process' } };
  }
  if (
    !ownedWorker
    && answeringPidBefore !== null
    && (await probes.readAnsweringWorkerPid(portNumber, HEALTH_PID_TIMEOUT_MS)) === answeringPidBefore
  ) {
    return { workerWasRunning: true, stopped: false, blocker: { kind: 'worker-still-running', pid: null } };
  }
  const currentOwner = readOwnedWorkerOnPort();
  return {
    workerWasRunning: true,
    stopped: false,
    blocker: {
      kind: 'port-rebound',
      ownerPid: currentOwner && currentOwner.pid !== ownedWorker?.pid ? currentOwner.pid : null,
    },
  };
}

async function workerIsGone(port: number, ownedWorker: PidInfo | null, probes: ShutdownProbes): Promise<boolean> {
  if (ownedWorker && probes.isOwnedWorkerAlive(ownedWorker)) return false;
  return (await probes.probePort(port, PORT_PROBE_TIMEOUT_MS)) !== 'open';
}
