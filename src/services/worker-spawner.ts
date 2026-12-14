
import path from 'path';
import { resolveWorkerPortForBind } from '../shared/worker-port-fallback.js';
import type { WorkerPortContext } from '../shared/worker-isolation.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, unlinkSync, statSync } from 'fs';
import { logger } from '../utils/logger.js';
import { HOOK_TIMEOUTS } from '../shared/hook-constants.js';
import { captureCliEvent } from './telemetry/cli-telemetry.js';
import { SettingsDefaultsManager } from '../shared/SettingsDefaultsManager.js';
import {
  cleanStalePidFile,
  getLastWorkerDaemonLaunchError,
  getPlatformTimeout,
  probeWorkerBootFailure,
  readPidFile,
  removePidFileIfOwner,
  spawnDaemon,
  touchPidFile,
} from './infrastructure/ProcessManager.js';
import {
  isPortInUse,
  probePortBind,
  waitForHealth,
  waitForReadiness,
  WorkerInitializationError,
  type ReadinessWaitOptions,
} from './infrastructure/HealthMonitor.js';
import { UNBINDABLE_PORT_REMEDIATION } from '../shared/connection-errors.js';
import { acquireSpawnLock, releaseSpawnLock } from '../shared/worker-spawn-gate.js';
import { isPidAlive, readOwnedWorkerPidInfo } from '../supervisor/process-registry.js';
import { reclaimGhostListeningPort } from '../shared/port-reclaim.js';
import { isWorkerAutostartDisabled } from '../shared/worker-autostart.js';
import { captureProcessStartToken, hasMatchingProcessStartToken } from '../shared/process-identity.js';
import { markWorkerLastReady } from '../shared/save-status.js';

const WINDOWS_SPAWN_COOLDOWN_MS = 2 * 60 * 1000;

function getWorkerSpawnLockPath(): string {
  return path.join(SettingsDefaultsManager.get('MEMINDEX_DATA_DIR'), '.worker-start-attempted');
}

function readSpawnCooldownOnWindows(): string | null {
  if (process.platform !== 'win32') return null;
  const lockPath = getWorkerSpawnLockPath();
  if (!existsSync(lockPath)) return null;
  try {
    const modifiedTimeMs = statSync(lockPath).mtimeMs;
    if (Date.now() - modifiedTimeMs >= WINDOWS_SPAWN_COOLDOWN_MS) return null;
    return readFileSync(lockPath, 'utf-8');
  } catch (error) {
    if (error instanceof Error) {
      logger.debug('SYSTEM', 'Could not read worker spawn cooldown marker', {}, error);
    } else {
      logger.debug('SYSTEM', 'Could not read worker spawn cooldown marker', { error: String(error) });
    }
    return null;
  }
}

function markWorkerBootCrashed(bootFailure: string): void {
  if (process.platform !== 'win32') return;
  try {
    const lockPath = getWorkerSpawnLockPath();
    mkdirSync(path.dirname(lockPath), { recursive: true });
    writeFileSync(lockPath, bootFailure, 'utf-8');
  } catch {
  }
}

function clearWorkerSpawnAttempted(): void {
  if (process.platform !== 'win32') return;
  try {
    const lockPath = getWorkerSpawnLockPath();
    if (existsSync(lockPath)) unlinkSync(lockPath);
  } catch {
  }
}

type WorkerBootFailureCategory = 'boot_crash' | 'unreachable_after_boot' | 'port_unbindable' | 'launch_failed';

const DEAD_AFTER_BOOT_TEXT = {
  headline: (port: number) => `worker is dead and unreachable on port ${port} after boot — issue #3557`,
  failureLabel: 'boot failure (reproduced)',
};
const BOOT_FAILURE_DIAGNOSTIC_TEXT: Record<WorkerBootFailureCategory, { headline: (port: number) => string; failureLabel: string }> = {
  boot_crash: DEAD_AFTER_BOOT_TEXT,
  unreachable_after_boot: DEAD_AFTER_BOOT_TEXT,
  port_unbindable: {
    headline: (port) => `worker port ${port} cannot be bound, so no worker was spawned`,
    failureLabel: 'bind failure',
  },
  launch_failed: {
    headline: (port) => `the worker daemon for port ${port} could not be launched`,
    failureLabel: 'launch failure',
  },
};

async function recordWorkerBootFailure(
  port: number,
  spawnedPid: number | undefined,
  bootFailure: string | undefined,
  category: WorkerBootFailureCategory = bootFailure ? 'boot_crash' : 'unreachable_after_boot',
): Promise<void> {
  const { headline, failureLabel } = BOOT_FAILURE_DIAGNOSTIC_TEXT[category];
  const diagnostic = [
    `[worker-spawner] ${headline(port)}`,
    `  spawned pid: ${spawnedPid ?? 'n/a'}`,
    `  platform: ${process.platform}`,
    `  timestamp: ${new Date().toISOString()}`,
    ...(bootFailure ? [`  ${failureLabel}:`, ...bootFailure.split('\n').map((line) => `    ${line}`)] : []),
  ].join('\n');

  try {
    const dataDir = SettingsDefaultsManager.get('MEMINDEX_DATA_DIR');
    const logsDir = path.join(dataDir, 'logs');
    mkdirSync(logsDir, { recursive: true });
    appendFileSync(path.join(logsDir, 'runner-errors.log'), diagnostic + '\n\n');
  } catch (error) {
    logger.warn('SYSTEM', 'Failed to persist worker boot-failure diagnostic', {},
      error instanceof Error ? error : new Error(String(error)));
  }

  try {
    await captureCliEvent('worker_start_failed', {
      outcome: 'dead',
      error_category: category,
    });
  } catch (error) {
    logger.debug('SYSTEM', 'worker_start_failed telemetry not sent', {},
      error instanceof Error ? error : new Error(String(error)));
  }
}

export type WorkerStartResult = 'ready' | 'warming' | 'dead';

let lastWorkerBootFailure: string | undefined;

export function getLastWorkerBootFailure(): string | undefined {
  return lastWorkerBootFailure;
}

export async function ensureWorkerStarted(
  port: number,
  workerScriptPath: string,
  options?: ReadinessWaitOptions,
  portContext: WorkerPortContext = {},
): Promise<WorkerStartResult> {
  lastWorkerBootFailure = undefined;
  try {
    return await startWorker(port, workerScriptPath, options, portContext);
  } catch (error) {
    if (!(error instanceof WorkerInitializationError)) throw error;
    lastWorkerBootFailure = error.message;
    logger.error('SYSTEM', 'Worker initialization failed', {}, error);
    return 'dead';
  }
}

async function startWorker(
  port: number,
  workerScriptPath: string,
  options: ReadinessWaitOptions | undefined,
  portContext: WorkerPortContext,
): Promise<WorkerStartResult> {
  let spawnedPid: number | undefined;
  let spawnedStartToken: string | null = null;
  const isStartedWorkerAlive = () => {
    const pid = readOwnedWorkerPidInfo();
    return (pid !== null && Boolean(pid.startToken) && Number(pid.port) === port)
      || (spawnedPid !== undefined && spawnedStartToken !== null
        && hasMatchingProcessStartToken(spawnedPid, spawnedStartToken));
  };
  const waitUntilReady = () => {
    const timeout = getPlatformTimeout(HOOK_TIMEOUTS.READINESS_WAIT);
    if (!options) return waitForReadiness(port, timeout);
    return waitForReadiness(port, timeout, {
      ...options,
      isWorkerAlive: isStartedWorkerAlive,
    });
  };
  const resultAfterWait = async (ready: boolean): Promise<WorkerStartResult> => {
    if (ready) {
      markWorkerLastReady(SettingsDefaultsManager.get('MEMINDEX_DATA_DIR'));
      return 'ready';
    }
    if (!options?.waitWhileInitializing) return 'warming';
    return isStartedWorkerAlive() || await waitForHealth(port, 1000) ? 'warming' : 'dead';
  };

  if (!workerScriptPath) {
    logger.error('SYSTEM', 'ensureWorkerStarted called with empty workerScriptPath — caller bug');
    return 'dead';
  }
  if (!existsSync(workerScriptPath)) {
    logger.error(
      'SYSTEM',
      'ensureWorkerStarted: worker script not found at expected path — likely a partial install or build artifact missing',
      { workerScriptPath }
    );
    return 'dead';
  }

  const settingsPath = path.join(SettingsDefaultsManager.get('MEMINDEX_DATA_DIR'), 'settings.json');
  if (isWorkerAutostartDisabled(SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true }))) {
    if ((options?.waitWhileInitializing && isStartedWorkerAlive()) || await waitForHealth(port, 1000)) {
      const ready = await waitUntilReady();
      return resultAfterWait(ready);
    }
    logger.info('SYSTEM', 'MEMINDEX_WORKER_AUTOSTART=false and no worker is running — not launching one');
    return 'dead';
  }

  let pidFileStatus = cleanStalePidFile({ removeStale: false });
  let livePidNeverHealthy = false;
  let livePidNeverHealthyPid: number | null = null;
  if (pidFileStatus === 'alive') {
    logger.info('SYSTEM', 'Worker PID file points to a live process, skipping duplicate spawn');
    const ready = await waitUntilReady();
    if (ready) {
      clearWorkerSpawnAttempted();
      markWorkerLastReady(SettingsDefaultsManager.get('MEMINDEX_DATA_DIR'));
      logger.info('SYSTEM', 'Worker became ready while waiting on live PID');
      return 'ready';
    }
    if (await waitForHealth(port, 1000)) {
      logger.warn('SYSTEM', 'Live PID detected but worker did not become ready before timeout');
      return 'warming';
    }
    if (cleanStalePidFile() !== 'alive') {
      logger.error('SYSTEM', 'Live PID disappeared before readiness endpoint became available');
      return 'dead';
    }
    logger.warn('SYSTEM', 'PID file names a live process whose worker never answered health; checking the port instead of waiting on it');
    livePidNeverHealthy = true;
    livePidNeverHealthyPid = readPidFile()?.pid ?? null;
  }

  if (await waitForHealth(port, 1000)) {
    if (pidFileStatus === 'stale') {
      logger.debug('SYSTEM', 'pid not visible (likely pid namespace); keeping pid file');
    }
    clearWorkerSpawnAttempted();
    const ready = await waitUntilReady();
    if (!ready) {
      logger.warn('SYSTEM', 'Worker is alive but readiness timed out — proceeding anyway');
    }
    logger.info('SYSTEM', 'Worker already running and healthy');
    return resultAfterWait(ready);
  }

  if (pidFileStatus === 'stale') {
    pidFileStatus = cleanStalePidFile();
  }

  const portInUse = await isPortInUse(port);
  if (portInUse) {
    logger.info('SYSTEM', 'Port in use, waiting for worker to become healthy');
    const healthy = await waitForHealth(port, getPlatformTimeout(HOOK_TIMEOUTS.PORT_IN_USE_WAIT));
    if (healthy) {
      clearWorkerSpawnAttempted();
      const ready = await waitUntilReady();
      logger.info('SYSTEM', 'Worker is now healthy');
      return resultAfterWait(ready);
    }
    const reclaim = await reclaimGhostListeningPort(port);
    if (reclaim.reclaimed) {
      logger.info('SYSTEM', 'Reclaimed the worker port (wedged or dead-owner ghost listener) — proceeding to spawn', {
        port,
        killedPids: reclaim.killedPids,
      });
      clearWorkerSpawnAttempted();
    } else {
      logger.error('SYSTEM', 'Port in use but worker not responding to health checks', {
        port,
        reclaimReason: reclaim.reason,
      });
      return 'dead';
    }
  } else if (livePidNeverHealthy) {
    logger.warn('SYSTEM', 'Clearing a PID file whose live process holds no worker port', {
      port,
      pid: livePidNeverHealthyPid,
    });
    removePidFileIfOwner(livePidNeverHealthyPid);
  }

  if (!portInUse) {
    const resolved = await resolveWorkerPortForBind(port, probePortBind, portContext);
    port = resolved.port;
    const bind = resolved.bind;
    if (bind.occupancy === 'unbindable') {
      lastWorkerBootFailure = `Worker port ${port} cannot be bound (${bind.bindErrorCode}). ${UNBINDABLE_PORT_REMEDIATION}.`;
      logger.error('SYSTEM', 'Worker port cannot be bound — not spawning a worker', {
        port,
        code: bind.bindErrorCode,
        fix: UNBINDABLE_PORT_REMEDIATION,
      });
      await recordWorkerBootFailure(port, undefined, lastWorkerBootFailure, 'port_unbindable');
      return 'dead';
    }
  }

  const recentBootCrash = readSpawnCooldownOnWindows();
  if (recentBootCrash !== null) {
    lastWorkerBootFailure = recentBootCrash || undefined;
    logger.warn('SYSTEM', 'Worker crashed on boot within the cooldown window — skipping spawn on Windows', {
      cooldownMs: WINDOWS_SPAWN_COOLDOWN_MS,
      ...(lastWorkerBootFailure ? { bootFailure: lastWorkerBootFailure } : {}),
    });
    return 'dead';
  }

  options?.onProgress?.(`Spawning worker on port ${port}...`);
  const spawnLockHeld = acquireSpawnLock();
  try {
    if (spawnLockHeld) {
      logger.info('SYSTEM', 'Starting worker daemon', { workerScriptPath });
      spawnedPid = spawnDaemon(workerScriptPath, port);
      if (spawnedPid !== undefined && options?.waitWhileInitializing) {
        spawnedStartToken = captureProcessStartToken(spawnedPid);
      }
      if (spawnedPid === undefined) {
        logger.error('SYSTEM', 'Failed to spawn worker daemon');
        lastWorkerBootFailure = getLastWorkerDaemonLaunchError();
        markWorkerBootCrashed(lastWorkerBootFailure ?? 'The worker daemon could not be launched (see the memindex log for the spawn error).');
        await recordWorkerBootFailure(port, undefined, lastWorkerBootFailure, 'launch_failed');
        return 'dead';
      }
    } else {
      logger.info('SYSTEM', 'Another launcher holds the spawn lock — skipping duplicate spawn and waiting for its worker');
    }

    const ready = await waitUntilReady();
    if (!ready) {
      const workerStillHealthy = await waitForHealth(port, 1000);
      const workerPidStillAlive = cleanStalePidFile() === 'alive';
      const spawnedProcessStillAlive = spawnedPid !== undefined && spawnedPid > 0 && isPidAlive(spawnedPid);
      if (!workerStillHealthy && !workerPidStillAlive && !spawnedProcessStillAlive) {
        if (!spawnLockHeld) {
          logger.error('SYSTEM', 'Spawn-lock holder never produced a live worker before readiness timed out');
          return 'dead';
        }
        lastWorkerBootFailure = probeWorkerBootFailure(workerScriptPath);
        logger.error(
          'SYSTEM',
          'Worker exited before readiness endpoint became available',
          lastWorkerBootFailure ? { bootFailure: lastWorkerBootFailure } : {}
        );
        if (lastWorkerBootFailure) markWorkerBootCrashed(lastWorkerBootFailure);
        await recordWorkerBootFailure(port, spawnedPid, lastWorkerBootFailure);
        return 'dead';
      }
      logger.warn('SYSTEM', spawnLockHeld
        ? 'Worker spawned but readiness endpoint not responding within window'
        : 'Spawn-lock holder\'s worker not ready within window');
      return 'warming';
    }
    clearWorkerSpawnAttempted();
    touchPidFile();
    markWorkerLastReady(SettingsDefaultsManager.get('MEMINDEX_DATA_DIR'));
    logger.info('SYSTEM', spawnLockHeld
      ? 'Worker started successfully'
      : 'Worker is up (started by another launcher)');
    return 'ready';
  } finally {
    if (spawnLockHeld) releaseSpawnLock();
  }
}
