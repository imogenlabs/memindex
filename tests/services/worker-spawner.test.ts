import { describe, it, expect, mock, afterAll, beforeEach, afterEach, spyOn } from 'bun:test';
import * as processRegistry from '../../src/supervisor/process-registry.js';
import { captureProcessStartToken } from '../../src/shared/process-identity.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { HOOK_TIMEOUTS } from '../../src/shared/hook-constants.js';
import * as realProcessManager from '../../src/services/infrastructure/ProcessManager.js';
import * as realHealthMonitor from '../../src/services/infrastructure/HealthMonitor.js';
import * as realWorkerSpawnGate from '../../src/shared/worker-spawn-gate.js';
import * as realPortReclaim from '../../src/shared/port-reclaim.js';
import { userWorkerPort, defaultWorkerPort } from '../../src/shared/worker-isolation.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import * as realCliTelemetry from '../../src/services/telemetry/cli-telemetry.js';

const realProcessManagerSnapshot = { ...realProcessManager };
const realHealthMonitorSnapshot = { ...realHealthMonitor };
const realWorkerSpawnGateSnapshot = { ...realWorkerSpawnGate };
const realPortReclaimSnapshot = { ...realPortReclaim };

const processManager = {
  cleanStalePidFile: mock(() => 'dead' as 'alive' | 'dead'),
  getPlatformTimeout: mock((timeout: number) => timeout),
  spawnDaemon: mock((_scriptPath: string, _port: number): number | undefined => 2147483647),
  getLastWorkerDaemonLaunchError: mock((): string | undefined => undefined),
  touchPidFile: mock(() => {}),
  readPidFile: mock((): { pid: number; port: number; startedAt: string } | null => null),
  removePidFileIfOwner: mock((_expectedOwnerPid: number | null) => {}),
  probeWorkerBootFailure: mock((): string | undefined => undefined),
};

const healthMonitor = {
  isPortInUse: mock(async () => false),
  probePortBind: mock(async (): Promise<{ occupancy: string; bindErrorCode?: string }> => ({ occupancy: 'free' })),
  waitForHealth: mock(async () => false),
  waitForReadiness: mock(async () => false),
};

const spawnGate = {
  acquireSpawnLock: mock(() => true),
  releaseSpawnLock: mock(() => {}),
};

const portReclaim = {
  reclaimGhostListeningPort: mock(async () => ({
    reclaimed: false,
    reason: 'not-supported',
    killedPids: [] as number[],
  })),
};

mock.module('../../src/services/infrastructure/ProcessManager.js', () => processManager);
mock.module('../../src/services/infrastructure/HealthMonitor.js', () => ({ ...realHealthMonitorSnapshot, ...healthMonitor }));
mock.module('../../src/shared/worker-spawn-gate.js', () => spawnGate);
mock.module('../../src/shared/port-reclaim.js', () => portReclaim);

const realCliTelemetrySnapshot = { ...realCliTelemetry };
const cliTelemetry = {
  captureCliEvent: mock(async (_event: string, _props?: Record<string, unknown>) => {}),
};
mock.module('../../src/services/telemetry/cli-telemetry.js', () => cliTelemetry);
const TEST_DATA_DIR = mkdtempSync(join(tmpdir(), 'memindex-spawner-'));
const ORIGINAL_DATA_DIR = process.env.MEMINDEX_DATA_DIR;

afterAll(() => {
  mock.module('../../src/services/infrastructure/ProcessManager.js', () => realProcessManagerSnapshot);
  mock.module('../../src/services/infrastructure/HealthMonitor.js', () => realHealthMonitorSnapshot);
  mock.module('../../src/shared/worker-spawn-gate.js', () => realWorkerSpawnGateSnapshot);
  mock.module('../../src/shared/port-reclaim.js', () => realPortReclaimSnapshot);
  mock.module('../../src/services/telemetry/cli-telemetry.js', () => realCliTelemetrySnapshot);
  if (ORIGINAL_DATA_DIR === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = ORIGINAL_DATA_DIR;
  rmSync(TEST_DATA_DIR, { recursive: true, force: true });
});

const { ensureWorkerStarted, getLastWorkerBootFailure } = await import('../../src/services/worker-spawner.js');

describe('lifecycle commands wait for initialization', () => {
  it('reports dead when an existing worker exits during a disabled-autostart wait', async () => {
    resetMocks();
    const previous = process.env.MEMINDEX_WORKER_AUTOSTART;
    process.env.MEMINDEX_WORKER_AUTOSTART = 'false';
    processManager.getPlatformTimeout.mockImplementation(() => 60);
    healthMonitor.waitForReadiness.mockImplementation(realHealthMonitorSnapshot.waitForReadiness);
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('unavailable', { status: 503 }) });
    const started = Date.now();
    const pidRecord = {
      pid: process.pid, port: worker.port, startedAt: new Date().toISOString(),
      startToken: captureProcessStartToken(process.pid)!,
    };
    const owned = spyOn(processRegistry, 'readOwnedWorkerPidInfo')
      .mockImplementation(() => Date.now() - started < 180 ? pidRecord : null);
    try {
      expect(await ensureWorkerStarted(worker.port, import.meta.filename, {
        waitWhileInitializing: true, pollIntervalMs: 10, onProgress: () => {},
      })).toBe('dead');
      expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    } finally {
      owned.mockRestore();
      worker.stop(true);
      processManager.getPlatformTimeout.mockImplementation(timeout => timeout);
      if (previous === undefined) delete process.env.MEMINDEX_WORKER_AUTOSTART;
      else process.env.MEMINDEX_WORKER_AUTOSTART = previous;
    }
  });

  it('does not wait forever on a tokenless PID belonging to an unrelated live process', async () => {
    resetMocks();
    const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('unavailable', { status: 503 }) });
    const pidRecord = { pid: process.pid, port: worker.port, startedAt: new Date().toISOString() };
    const owned = spyOn(processRegistry, 'readOwnedWorkerPidInfo').mockReturnValue(pidRecord);
    processManager.cleanStalePidFile.mockReturnValue('alive');
    processManager.readPidFile.mockReturnValue(pidRecord);
    processManager.getPlatformTimeout.mockImplementation(() => 60);
    healthMonitor.waitForReadiness.mockImplementation(realHealthMonitorSnapshot.waitForReadiness);
    try {
      await ensureWorkerStarted(worker.port, import.meta.filename, { waitWhileInitializing: true, pollIntervalMs: 10 });
      expect(processManager.removePidFileIfOwner).toHaveBeenCalledWith(process.pid);
      expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    } finally {
      owned.mockRestore();
      worker.stop(true);
      processManager.getPlatformTimeout.mockImplementation(timeout => timeout);
    }
  }, 2000);

  for (const fails of [false, true]) {
    it(`waits for an existing owned worker with autostart disabled, then ${fails ? 'reports failure' : 'readiness'}`, async () => {
      resetMocks();
      const previous = process.env.MEMINDEX_WORKER_AUTOSTART;
      process.env.MEMINDEX_WORKER_AUTOSTART = 'false';
      processManager.getPlatformTimeout.mockImplementation(() => 60);
      healthMonitor.waitForReadiness.mockImplementation(realHealthMonitorSnapshot.waitForReadiness);
      const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async () => {
        await new Promise(resolve => setTimeout(resolve, 180));
        return fails
          ? Response.json({ status: 'failed', message: 'Upgrade failed' }, { status: 503 })
          : Response.json({ status: 'ready' });
      } });
      const owned = spyOn(processRegistry, 'readOwnedWorkerPidInfo').mockReturnValue({
        pid: process.pid, port: worker.port, startedAt: new Date().toISOString(),
        startToken: captureProcessStartToken(process.pid)!,
      });
      try {
        const result = await ensureWorkerStarted(worker.port, import.meta.filename, {
          waitWhileInitializing: true, pollIntervalMs: 10,
        });
        expect(result).toBe(fails ? 'dead' : 'ready');
        expect(processManager.spawnDaemon).not.toHaveBeenCalled();
      } finally {
        owned.mockRestore();
        worker.stop(true);
        processManager.getPlatformTimeout.mockImplementation(timeout => timeout);
        if (previous === undefined) delete process.env.MEMINDEX_WORKER_AUTOSTART;
        else process.env.MEMINDEX_WORKER_AUTOSTART = previous;
      }
    });

    it(`returns ${fails ? 'dead with a reason' : 'ready'} after slow initialization`, async () => {
      resetMocks();
      processManager.cleanStalePidFile.mockReturnValue('alive');
      processManager.getPlatformTimeout.mockImplementation(() => 60);
      healthMonitor.waitForReadiness.mockImplementation(realHealthMonitorSnapshot.waitForReadiness);
      let polls = 0;
      const messages: string[] = [];
      const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => {
        polls++;
        if (polls < 12) return Response.json({ status: 'initializing' }, { status: 503 });
        return fails
          ? Response.json({ status: 'failed', message: 'Upgrade failed' }, { status: 503 })
          : Response.json({ status: 'ready' });
      } });
      try {
        const result = await ensureWorkerStarted(worker.port, import.meta.filename, {
          waitWhileInitializing: true, pollIntervalMs: 10, onProgress: message => messages.push(message),
        });
        expect(result).toBe(fails ? 'dead' : 'ready');
        expect(getLastWorkerBootFailure()).toBe(fails ? 'Upgrade failed' : undefined);
        expect(messages).toEqual(['Preparing your memory...']);
        expect(polls).toBe(12);
      } finally {
        worker.stop(true);
        processManager.getPlatformTimeout.mockImplementation(timeout => timeout);
      }
    });
  }
});

type TimedProbe = (port: number, timeout: number) => Promise<boolean>;

async function modelBaseLivePidResult(
  port: number,
  waitForHealthImpl: TimedProbe,
  waitForReadinessImpl: TimedProbe
): Promise<'ready' | 'warming'> {
  const healthy = await waitForHealthImpl(port, HOOK_TIMEOUTS.PORT_IN_USE_WAIT);
  if (!healthy) return 'warming';
  const ready = await waitForReadinessImpl(port, HOOK_TIMEOUTS.READINESS_WAIT);
  return ready ? 'ready' : 'warming';
}

async function modelBaseSpawnResult(
  port: number,
  waitForHealthImpl: TimedProbe,
  waitForReadinessImpl: TimedProbe
): Promise<'ready' | 'warming'> {
  const healthy = await waitForHealthImpl(port, HOOK_TIMEOUTS.POST_SPAWN_WAIT);
  if (!healthy) return 'warming';
  const ready = await waitForReadinessImpl(port, HOOK_TIMEOUTS.READINESS_WAIT);
  return ready ? 'ready' : 'warming';
}

function resetMocks(): void {
  processManager.cleanStalePidFile.mockReset();
  processManager.cleanStalePidFile.mockReturnValue('dead');
  processManager.getPlatformTimeout.mockClear();
  processManager.spawnDaemon.mockReset();
  processManager.spawnDaemon.mockReturnValue(2147483647);
  processManager.getLastWorkerDaemonLaunchError.mockReset();
  processManager.getLastWorkerDaemonLaunchError.mockReturnValue(undefined);
  processManager.touchPidFile.mockClear();
  processManager.readPidFile.mockReset();
  processManager.readPidFile.mockReturnValue(null);
  processManager.removePidFileIfOwner.mockClear();
  processManager.probeWorkerBootFailure.mockReset();
  processManager.probeWorkerBootFailure.mockReturnValue(undefined);
  healthMonitor.isPortInUse.mockReset();
  healthMonitor.isPortInUse.mockResolvedValue(false);
  healthMonitor.probePortBind.mockReset();
  healthMonitor.probePortBind.mockResolvedValue({ occupancy: 'free' });
  healthMonitor.waitForHealth.mockReset();
  healthMonitor.waitForHealth.mockResolvedValue(false);
  healthMonitor.waitForReadiness.mockReset();
  healthMonitor.waitForReadiness.mockResolvedValue(false);
  spawnGate.acquireSpawnLock.mockReset();
  spawnGate.acquireSpawnLock.mockReturnValue(true);
  spawnGate.releaseSpawnLock.mockReset();
  cliTelemetry.captureCliEvent.mockClear();
  process.env.MEMINDEX_DATA_DIR = TEST_DATA_DIR;
  rmSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), { force: true });
}

describe('ensureWorkerStarted startup readiness', () => {
  it('returns ready for a live PID when base would have warmed after the old 3s gate', async () => {
    resetMocks();
    const port = 39001;
    const becomesReadyOnlyAtReadinessBudget: TimedProbe = async (_port, timeout) =>
      timeout >= HOOK_TIMEOUTS.READINESS_WAIT;

    processManager.cleanStalePidFile.mockReturnValue('alive');
    healthMonitor.waitForHealth.mockImplementation(becomesReadyOnlyAtReadinessBudget);
    healthMonitor.waitForReadiness.mockImplementation(becomesReadyOnlyAtReadinessBudget);

    const baseResult = await modelBaseLivePidResult(
      port,
      becomesReadyOnlyAtReadinessBudget,
      becomesReadyOnlyAtReadinessBudget
    );
    const result = await ensureWorkerStarted(port, import.meta.filename);

    expect(baseResult).toBe('warming');
    expect(result).toBe('ready');
    expect(healthMonitor.waitForHealth).not.toHaveBeenCalled();
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(port, HOOK_TIMEOUTS.READINESS_WAIT);
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
  });

  it('returns ready after spawn when base would have warmed after the old 15s gate', async () => {
    resetMocks();
    const port = 39002;
    const becomesReadyOnlyAtReadinessBudget: TimedProbe = async (_port, timeout) =>
      timeout >= HOOK_TIMEOUTS.READINESS_WAIT;

    healthMonitor.waitForHealth.mockImplementation(becomesReadyOnlyAtReadinessBudget);
    healthMonitor.waitForReadiness.mockImplementation(becomesReadyOnlyAtReadinessBudget);

    const baseResult = await modelBaseSpawnResult(
      port,
      becomesReadyOnlyAtReadinessBudget,
      becomesReadyOnlyAtReadinessBudget
    );
    const result = await ensureWorkerStarted(port, import.meta.filename);

    expect(baseResult).toBe('warming');
    expect(result).toBe('ready');
    expect(healthMonitor.waitForHealth).toHaveBeenCalledWith(port, 1000);
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(port, HOOK_TIMEOUTS.READINESS_WAIT);
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledTimes(1);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    expect(processManager.touchPidFile).toHaveBeenCalledTimes(1);
  });

  it('returns dead when a live PID disappears before readiness comes up', async () => {
    resetMocks();
    let cleanChecks = 0;
    processManager.cleanStalePidFile.mockImplementation(() => {
      cleanChecks += 1;
      return cleanChecks === 1 ? 'alive' : 'dead';
    });

    const result = await ensureWorkerStarted(39003, import.meta.filename);

    expect(result).toBe('dead');
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(39003, HOOK_TIMEOUTS.READINESS_WAIT);
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
  });

  it('returns dead when the spawned worker never becomes ready and no live worker remains', async () => {
    resetMocks();

    const result = await ensureWorkerStarted(39004, import.meta.filename);

    expect(result).toBe('dead');
    expect(healthMonitor.waitForHealth).toHaveBeenCalledWith(39004, 1000);
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(39004, HOOK_TIMEOUTS.READINESS_WAIT);
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
    expect(readFileSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), 'utf-8')).toContain('[worker-spawner]');
    expect(existsSync(join(TEST_DATA_DIR, 'CAPTURE_BROKEN'))).toBe(false);
    expect(cliTelemetry.captureCliEvent).toHaveBeenCalledWith(
      'worker_start_failed',
      expect.objectContaining({ outcome: 'dead', error_category: 'unreachable_after_boot' }),
    );
  });

  it('records a reproduced boot crash in runner-errors.log and reports it as boot_crash', async () => {
    resetMocks();
    processManager.probeWorkerBootFailure.mockReturnValue('Error: Cannot find module "zod"');

    const result = await ensureWorkerStarted(39014, import.meta.filename);

    expect(result).toBe('dead');
    const marker = readFileSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), 'utf-8');
    expect(marker).toContain('Cannot find module "zod"');
    expect(cliTelemetry.captureCliEvent).toHaveBeenCalledWith(
      'worker_start_failed',
      expect.objectContaining({ outcome: 'dead', error_category: 'boot_crash' }),
    );
  });

  it('reports a port the system will not bind as a boot failure with its errno, without spawning', async () => {
    resetMocks();
    healthMonitor.probePortBind.mockResolvedValue({ occupancy: 'unbindable', bindErrorCode: 'EACCES' });

    const result = await ensureWorkerStarted(39016, import.meta.filename);

    expect(result).toBe('dead');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(getLastWorkerBootFailure()).toContain('EACCES');
    expect(getLastWorkerBootFailure()).toContain('MEMINDEX_WORKER_PORT');
    const marker = readFileSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), 'utf-8');
    expect(marker).toContain('cannot be bound');
    expect(marker).toContain('EACCES');
    expect(cliTelemetry.captureCliEvent).toHaveBeenCalledWith(
      'worker_start_failed',
      expect.objectContaining({ outcome: 'dead', error_category: 'port_unbindable' }),
    );
  });

  it('still returns dead when the boot-failure telemetry rejects', async () => {
    resetMocks();
    cliTelemetry.captureCliEvent.mockImplementationOnce(async () => {
      throw new Error('telemetry offline');
    });

    expect(await ensureWorkerStarted(39015, import.meta.filename)).toBe('dead');
  });

  it('returns dead when the spawn-lock loser never sees a live worker', async () => {
    resetMocks();
    spawnGate.acquireSpawnLock.mockReturnValue(false);

    const result = await ensureWorkerStarted(39005, import.meta.filename);

    expect(result).toBe('dead');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
    expect(cliTelemetry.captureCliEvent).not.toHaveBeenCalled();
    expect(existsSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'))).toBe(false);
  });

  it('keeps unknown occupied ports on the short health path', async () => {
    resetMocks();
    healthMonitor.isPortInUse.mockResolvedValue(true);

    const result = await ensureWorkerStarted(39006, import.meta.filename);

    expect(result).toBe('dead');
    expect(healthMonitor.waitForHealth).toHaveBeenNthCalledWith(1, 39006, 1000);
    expect(healthMonitor.waitForHealth).toHaveBeenNthCalledWith(2, 39006, HOOK_TIMEOUTS.PORT_IN_USE_WAIT);
    expect(healthMonitor.waitForReadiness).not.toHaveBeenCalled();
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
  });

  it('starts a worker after reclaiming a ghost listener from a dead worker', async () => {
    resetMocks();
    healthMonitor.isPortInUse.mockResolvedValue(true);
    healthMonitor.waitForReadiness.mockResolvedValue(true);
    portReclaim.reclaimGhostListeningPort.mockResolvedValue({
      reclaimed: true,
      killedPids: [3001, 3002],
    });

    const result = await ensureWorkerStarted(39008, import.meta.filename);

    expect(result).toBe('ready');
    expect(portReclaim.reclaimGhostListeningPort).toHaveBeenCalledWith(39008);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(39008, HOOK_TIMEOUTS.READINESS_WAIT);
  });

  it('stays dead when the ghost port cannot be reclaimed', async () => {
    resetMocks();
    healthMonitor.isPortInUse.mockResolvedValue(true);
    portReclaim.reclaimGhostListeningPort.mockResolvedValue({
      reclaimed: false,
      reason: 'owner-alive',
      killedPids: [],
    });

    const result = await ensureWorkerStarted(39009, import.meta.filename);

    expect(result).toBe('dead');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
  });

  it('keeps a live PID whose worker answers health but is not ready yet (#3224)', async () => {
    resetMocks();
    processManager.cleanStalePidFile.mockReturnValue('alive');
    healthMonitor.waitForHealth.mockResolvedValue(true);

    const result = await ensureWorkerStarted(39010, import.meta.filename);

    expect(result).toBe('warming');
    expect(processManager.removePidFileIfOwner).not.toHaveBeenCalled();
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
  });

  it('clears a live PID that never answers health and spawns when nothing holds the port (#3224)', async () => {
    resetMocks();
    processManager.cleanStalePidFile.mockReturnValue('alive');
    processManager.readPidFile.mockReturnValue({ pid: 4242, port: 39011, startedAt: '2026-09-30T00:00:00.000Z' });
    healthMonitor.waitForReadiness
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const result = await ensureWorkerStarted(39011, import.meta.filename);

    expect(result).toBe('ready');
    expect(processManager.removePidFileIfOwner).toHaveBeenCalledTimes(1);
    expect(processManager.removePidFileIfOwner).toHaveBeenCalledWith(4242);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
  });

  it('keeps the PID file as reclaim evidence when a live-but-silent worker holds the port (#3224)', async () => {
    resetMocks();
    processManager.cleanStalePidFile.mockReturnValue('alive');
    healthMonitor.isPortInUse.mockResolvedValue(true);
    healthMonitor.waitForReadiness
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    portReclaim.reclaimGhostListeningPort.mockResolvedValue({
      reclaimed: true,
      killedPids: [4242],
    });

    const result = await ensureWorkerStarted(39012, import.meta.filename);

    expect(result).toBe('ready');
    expect(portReclaim.reclaimGhostListeningPort).toHaveBeenCalledWith(39012);
    expect(processManager.removePidFileIfOwner).not.toHaveBeenCalled();
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
  });

  it('keeps spawn failures dead', async () => {
    resetMocks();
    processManager.spawnDaemon.mockReturnValue(undefined);

    const result = await ensureWorkerStarted(39007, import.meta.filename);

    expect(result).toBe('dead');
    expect(healthMonitor.waitForReadiness).not.toHaveBeenCalled();
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
  });

  it('reports why the daemon launch failed and sends it as launch_failed', async () => {
    resetMocks();
    processManager.spawnDaemon.mockReturnValue(undefined);
    processManager.getLastWorkerDaemonLaunchError.mockReturnValue('powershell.exe could not launch the worker: powershell Start-Process exited 1');

    expect(await ensureWorkerStarted(39008, import.meta.filename)).toBe('dead');
    expect(getLastWorkerBootFailure()).toBe('powershell.exe could not launch the worker: powershell Start-Process exited 1');
    const marker = readFileSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), 'utf-8');
    expect(marker).toContain('could not be launched');
    expect(marker).toContain('Start-Process exited 1');
    expect(cliTelemetry.captureCliEvent).toHaveBeenCalledWith(
      'worker_start_failed',
      expect.objectContaining({ outcome: 'dead', error_category: 'launch_failed' }),
    );
  });
});

describe('ensureWorkerStarted validation guards', () => {

  it('returns "dead" when workerScriptPath is empty string', async () => {
    const result = await ensureWorkerStarted(39001, '');
    expect(result).toBe('dead');
  });

  it('returns "dead" when workerScriptPath does not exist on disk', async () => {
    const bogusPath = '/tmp/__memindex-test-nonexistent-worker-script.cjs';
    const result = await ensureWorkerStarted(39002, bogusPath);
    expect(result).toBe('dead');
  });
});

describe('Windows spawn cooldown keyed to a proven boot crash (plan-15 step 7)', () => {
  const originalPlatform = process.platform;
  const originalDataDir = process.env.MEMINDEX_DATA_DIR;
  let dataDir: string;
  const marker = () => join(dataDir, '.worker-start-attempted');

  beforeEach(() => {
    resetMocks();
    portReclaim.reclaimGhostListeningPort.mockReset();
    portReclaim.reclaimGhostListeningPort.mockResolvedValue({ reclaimed: false, reason: 'not-supported', killedPids: [] });
    dataDir = mkdtempSync(join(tmpdir(), 'memindex-spawn-cooldown-'));
    process.env.MEMINDEX_DATA_DIR = dataDir;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    if (originalDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
    else process.env.MEMINDEX_DATA_DIR = originalDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('cools down after the spawned worker provably crashed, and reports the recorded crash', async () => {
    processManager.probeWorkerBootFailure.mockReturnValue('SyntaxError: bad bundle');

    expect(await ensureWorkerStarted(39101, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(true);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);

    expect(await ensureWorkerStarted(39101, import.meta.filename)).toBe('dead');
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    expect(getLastWorkerBootFailure()).toBe('SyntaxError: bad bundle');
  });

  it('cools down after the daemon launch itself failed', async () => {
    processManager.spawnDaemon.mockReturnValue(undefined);

    expect(await ensureWorkerStarted(39102, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(true);
  });

  it('retries at once when the worker exited without a reproducible crash', async () => {
    processManager.probeWorkerBootFailure.mockReturnValue(undefined);

    expect(await ensureWorkerStarted(39103, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(false);

    await ensureWorkerStarted(39103, import.meta.filename);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(2);
  });

  it('does not cool down after a port-bound failure: once the port is free it spawns at once', async () => {
    healthMonitor.isPortInUse.mockResolvedValue(true);
    portReclaim.reclaimGhostListeningPort.mockResolvedValue({ reclaimed: false, reason: 'owner-alive', killedPids: [] });

    expect(await ensureWorkerStarted(39104, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(false);

    healthMonitor.isPortInUse.mockResolvedValue(false);
    healthMonitor.waitForReadiness.mockResolvedValue(true);
    expect(await ensureWorkerStarted(39104, import.meta.filename)).toBe('ready');
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
  });

  it('does not cool down when another launcher held the spawn lock', async () => {
    spawnGate.acquireSpawnLock.mockReturnValue(false);

    expect(await ensureWorkerStarted(39105, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(false);
  });

  it('clears a recorded crash once a reclaim frees the port', async () => {
    writeFileSync(marker(), 'SyntaxError: bad bundle');
    healthMonitor.isPortInUse.mockResolvedValue(true);
    healthMonitor.waitForReadiness.mockResolvedValue(true);
    portReclaim.reclaimGhostListeningPort.mockResolvedValue({ reclaimed: true, killedPids: [3001] });

    expect(await ensureWorkerStarted(39106, import.meta.filename)).toBe('ready');
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    expect(existsSync(marker())).toBe(false);
  });
});

describe('ensureWorkerStarted with MEMINDEX_WORKER_AUTOSTART=false', () => {
  const originalDataDir = process.env.MEMINDEX_DATA_DIR;
  let dataDir: string;

  beforeEach(() => {
    resetMocks();
    portReclaim.reclaimGhostListeningPort.mockReset();
    dataDir = mkdtempSync(join(tmpdir(), 'memindex-spawn-autostart-'));
    process.env.MEMINDEX_DATA_DIR = dataDir;
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_AUTOSTART: 'false' }));
  });

  afterEach(() => {
    if (originalDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
    else process.env.MEMINDEX_DATA_DIR = originalDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('reports a running worker without touching its lifecycle', async () => {
    healthMonitor.waitForHealth.mockResolvedValue(true);
    healthMonitor.waitForReadiness.mockResolvedValue(true);

    expect(await ensureWorkerStarted(39201, import.meta.filename)).toBe('ready');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(processManager.cleanStalePidFile).not.toHaveBeenCalled();
  });

  it('never launches or reclaims when no worker is running', async () => {
    healthMonitor.isPortInUse.mockResolvedValue(true);

    expect(await ensureWorkerStarted(39202, import.meta.filename)).toBe('dead');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(portReclaim.reclaimGhostListeningPort).not.toHaveBeenCalled();
    expect(spawnGate.acquireSpawnLock).not.toHaveBeenCalled();
  });
});


describe('Windows default port reservations', () => {
  it('records a bind-tested fallback, spawns there, and lets the next client find it', async () => {
    resetMocks();
    const root = mkdtempSync(join(process.cwd(), '.amem405-test-'));
    const home = join(root, 'home');
    const env = { MEMINDEX_DATA_DIR: root };
    const usual = userWorkerPort('win32', home);
    healthMonitor.probePortBind.mockImplementation(async (port?: number) => port === usual
      ? { occupancy: 'unbindable', bindErrorCode: 'EACCES' } : { occupancy: 'free' });
    healthMonitor.waitForReadiness.mockResolvedValue(true);
    try {
      const result = await ensureWorkerStarted(usual, import.meta.filename, undefined, { platform: 'win32', home, env });
      expect(result).toBe('ready');
      const chosen = processManager.spawnDaemon.mock.calls[0][1];
      expect(chosen).toBeGreaterThanOrEqual(49000);
      expect(chosen).toBeLessThan(65536);
      expect(healthMonitor.probePortBind).toHaveBeenCalledWith(chosen);
      expect(defaultWorkerPort(env, home, 'win32')).toBe(chosen);
      expect(JSON.parse(readFileSync(join(root, 'state', 'worker-port.json'), 'utf8'))).toEqual({ port: chosen, defaultPort: usual });
      expect(existsSync(join(root, 'settings.json'))).toBe(false);
    } finally { removeTree(root, process.cwd()); }
  });
});

describe('readiness marker recording', () => {
  it('writes worker-last-ready on live-PID ready return and does not write it on warming', async () => {
    resetMocks();
    const dir = mkdtempSync(join(tmpdir(), 'memindex-ready-marker-'));
    const prevDir = process.env.MEMINDEX_DATA_DIR;
    process.env.MEMINDEX_DATA_DIR = dir;
    try {
      const markerPath = join(dir, 'state', 'worker-last-ready');
      processManager.cleanStalePidFile.mockReturnValue('alive');
      healthMonitor.waitForReadiness.mockResolvedValue(false);
      healthMonitor.waitForHealth.mockResolvedValue(true);

      expect(await ensureWorkerStarted(38777, import.meta.filename)).toBe('warming');
      expect(existsSync(markerPath)).toBe(false);

      healthMonitor.waitForReadiness.mockResolvedValue(true);
      expect(await ensureWorkerStarted(38777, import.meta.filename)).toBe('ready');
      expect(existsSync(markerPath)).toBe(true);
    } finally {
      if (prevDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
      else process.env.MEMINDEX_DATA_DIR = prevDir;
      removeTree(dir, tmpdir());
    }
  });
});
