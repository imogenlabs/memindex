import { describe, it, expect, beforeEach, afterEach, afterAll, mock, spyOn } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import * as realInfrastructure from '../../src/services/infrastructure/index.js';
import * as realHealthMonitor from '../../src/services/infrastructure/HealthMonitor.js';
import * as realSupervisor from '../../src/supervisor/index.js';
import * as realProcessManager from '../../src/services/infrastructure/ProcessManager.js';
import * as realPortReclaim from '../../src/shared/port-reclaim.js';
import * as realSpawnGate from '../../src/shared/worker-spawn-gate.js';
import { logger } from '../../src/utils/logger.js';
import { identityProofFor } from '../helpers/worker-identity.js';

const realInfrastructureSnapshot = { ...realInfrastructure };
const realHealthMonitorSnapshot = { ...realHealthMonitor };
const realSupervisorSnapshot = { ...realSupervisor };
const realProcessManagerSnapshot = { ...realProcessManager };
const realPortReclaimSnapshot = { ...realPortReclaim };
const realSpawnGateSnapshot = { ...realSpawnGate };
const STANDBY_PID = 5454;
const STANDBY_PORT = 47666;
let standbyAnswers = false;
const standbyVersion = '13.15.2';
const spawnCalls: string[] = [];
const daemonCalls: Array<{ scriptPath: string; env: NodeJS.ProcessEnv }> = [];
let spawnedPid: number | undefined = 4343;
const classifierTimeouts: number[] = [];
type Occupancy = 'free' | 'occupied' | 'unbindable' | 'indeterminate';
let occupancy: Occupancy = 'occupied';
let classifierResults: Occupancy[] = [];
let versionMatch = { matches: true, pluginVersion: '13.15.2', workerVersion: '13.15.2' };
let versionCheckCalls = 0;
let ownedPidInfo: { pid: number; port: number; startedAt: string } | null = null;
let spawnLockResult = true;
const reclaimCalls: number[] = [];
const reclaimDeadlines: Array<number | null | undefined> = [];
let reclaimResult: { reclaimed: boolean; reason?: string; killedPids: number[] } = {
  reclaimed: false,
  reason: 'not-supported',
  killedPids: [],
};

mock.module('../../src/services/infrastructure/index.js', () => ({
  checkVersionMatch: () => {
    versionCheckCalls += 1;
    return Promise.resolve(versionMatch);
  },
}));
mock.module('../../src/services/infrastructure/HealthMonitor.js', () => ({
  ...realHealthMonitorSnapshot,
  checkVersionMatch: () => {
    versionCheckCalls += 1;
    return Promise.resolve(versionMatch);
  },
  classifyPortOccupancy: (_port: number, timeoutMs: number) => {
    classifierTimeouts.push(timeoutMs);
    return Promise.resolve(classifierResults.shift() ?? occupancy);
  },
}));
mock.module('../../src/supervisor/index.js', () => ({
  validateWorkerPidFile: () => 'missing',
  readOwnedWorkerPidInfo: () => ownedPidInfo,
}));
mock.module('../../src/services/infrastructure/ProcessManager.js', () => ({
  ...realProcessManagerSnapshot,
  spawnDetachedWorkerDaemon: (runtimePath: string, scriptPath: string, env: NodeJS.ProcessEnv) => {
    spawnCalls.push(runtimePath);
    daemonCalls.push({ scriptPath, env });
    if (env?.MEMINDEX_WORKER_STANDBY === '1' && standbyAnswers) {
      writeFileSync(join(process.env.MEMINDEX_DATA_DIR!, 'worker-standby.json'), JSON.stringify({
        pid: STANDBY_PID, port: STANDBY_PORT, version: standbyVersion, startedAt: new Date().toISOString(),
      }));
    }
    return spawnedPid;
  },
}));
mock.module('../../src/shared/port-reclaim.js', () => ({
  ...realPortReclaimSnapshot,
  reclaimGhostListeningPort: (port: number, deps?: { deadlineAt?: number | null }) => {
    reclaimCalls.push(port);
    reclaimDeadlines.push(deps?.deadlineAt);
    return Promise.resolve(reclaimResult);
  },
}));
mock.module('../../src/shared/worker-spawn-gate.js', () => ({
  acquireSpawnLock: () => spawnLockResult,
  releaseSpawnLock: () => {},
}));

async function importWorkerUtilsFresh() {
  return import(`../../src/shared/worker-utils.js?unhealthy-port=${Date.now()}-${Math.random()}`);
}

describe('ensureWorkerRunning — unhealthy port guard', () => {
  const originalFetch = global.fetch;
  const originalDataDir = process.env.MEMINDEX_DATA_DIR;
  const originalScript = process.env.MEMINDEX_WORKER_SCRIPT_PATH;
  const originalDevSource = process.env.MEMINDEX_DEV_HOOK_SOURCE;
  let dataDir: string;
  let scriptPath: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'memindex-unhealthy-port-'));
    getOrCreateWorkerSecret(dataDir);
    scriptPath = join(dataDir, 'worker-service.cjs');
    writeFileSync(scriptPath, '');
    process.env.MEMINDEX_DATA_DIR = dataDir;
    process.env.MEMINDEX_WORKER_SCRIPT_PATH = scriptPath;
    spawnCalls.length = 0;
    daemonCalls.length = 0;
    spawnedPid = 4343;
    reclaimDeadlines.length = 0;
    classifierTimeouts.length = 0;
    classifierResults = [];
    occupancy = 'occupied';
    versionMatch = { matches: true, pluginVersion: '13.15.2', workerVersion: '13.15.2' };
    versionCheckCalls = 0;
    ownedPidInfo = null;
    spawnLockResult = true;
    standbyAnswers = false;
    reclaimCalls.length = 0;
    reclaimResult = { reclaimed: false, reason: 'not-supported', killedPids: [] };
    global.fetch = mock(() => Promise.resolve({ ok: false, status: 503, text: () => Promise.resolve('') } as unknown as Response));
  });

  afterEach(() => {
    global.fetch = originalFetch;
    rmSync(dataDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
    else process.env.MEMINDEX_DATA_DIR = originalDataDir;
    if (originalScript === undefined) delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
    else process.env.MEMINDEX_WORKER_SCRIPT_PATH = originalScript;
    if (originalDevSource === undefined) delete process.env.MEMINDEX_DEV_HOOK_SOURCE;
    else process.env.MEMINDEX_DEV_HOOK_SOURCE = originalDevSource;
    mock.restore();
  });

  afterAll(() => {
    mock.module('../../src/services/infrastructure/index.js', () => realInfrastructureSnapshot);
    mock.module('../../src/services/infrastructure/HealthMonitor.js', () => realHealthMonitorSnapshot);
    mock.module('../../src/supervisor/index.js', () => realSupervisorSnapshot);
    mock.module('../../src/services/infrastructure/ProcessManager.js', () => realProcessManagerSnapshot);
    mock.module('../../src/shared/port-reclaim.js', () => realPortReclaimSnapshot);
    mock.module('../../src/shared/worker-spawn-gate.js', () => realSpawnGateSnapshot);
  });

  it('wedged listener returns fallback without spawn', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    const result = await workerUtils.ensureWorkerRunning();
    expect(result).toBe(false);
    expect(spawnCalls).toHaveLength(0);
  });

  it('proven-free bind reaches the existing spawn gate once', async () => {
    occupancy = 'free';
    let healthCalls = 0;
    global.fetch = mock(() => {
      healthCalls += 1;
      return Promise.resolve({ ok: healthCalls > 1, status: healthCalls > 1 ? 200 : 503, text: () => Promise.resolve('') } as unknown as Response);
    });
    const workerUtils = await importWorkerUtilsFresh();
    const result = await workerUtils.ensureWorkerRunning();
    expect(result).toBe(true);
    expect(spawnCalls).toHaveLength(1);
  });

  it('waits for an active spawn lock without binding the worker port', async () => {
    spawnLockResult = false;
    let healthCalls = 0;
    global.fetch = mock(() => {
      healthCalls += 1;
      return Promise.resolve({ ok: healthCalls > 1, status: healthCalls > 1 ? 200 : 503, text: () => Promise.resolve('') } as unknown as Response);
    });
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning()).toBe(true);
    expect(classifierTimeouts).toHaveLength(0);
    expect(spawnCalls).toHaveLength(0);
  });

  it('passes positive remaining time to the health and bind probes', async () => {
    const timeoutSpy = spyOn(AbortSignal, 'timeout').mockImplementation((timeoutMs: number) => {
      expect(timeoutMs).toBeGreaterThan(0);
      expect(timeoutMs).toBeLessThanOrEqual(5000);
      return {} as AbortSignal;
    });
    classifierResults = ['indeterminate'];
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning()).toBe(false);
    expect(classifierTimeouts[0]).toBeGreaterThan(0);
    expect(classifierTimeouts[0]).toBeLessThanOrEqual(5000);
    expect(timeoutSpy).toHaveBeenCalled();
    timeoutSpy.mockRestore();
  });

  it('does not start a bind probe after the deadline expires', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    let nowCalls = 0;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => {
      nowCalls += 1;
      return nowCalls <= 2 ? 1000 : 6001;
    });
    expect(await workerUtils.ensureWorkerRunning()).toBe(false);
    expect(classifierTimeouts).toHaveLength(0);
    expect(spawnCalls).toHaveLength(0);
    nowSpy.mockRestore();
  });

  it('does not suppress verified stale-worker recycling when the port wait consumes the deadline', async () => {
    versionMatch = { matches: false, pluginVersion: '13.15.2', workerVersion: '13.14.0' };
    occupancy = 'free';
    delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
    // Resolve this checkout's worker, with its version, as the expected build.
    process.env.MEMINDEX_DEV_HOOK_SOURCE = '1';
    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: 4242, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    let nowCalls = 0;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => {
      nowCalls += 1;
      return nowCalls <= 2 ? 1000 : 7000;
    });
    const killSpy = spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      expect(pid).toBe(4242);
      expect(signal).toBe('SIGKILL');
      return true;
    }) as typeof process.kill);
    standbyAnswers = true;
    let promoted = false;
    let healthCalls = 0;
    global.fetch = mock((url: string, init?: RequestInit) => {
      if (url.includes(`:${STANDBY_PORT}/`)) {
        if (url.includes('/api/admin/promote') && init?.method === 'POST') promoted = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(''),
          json: () => Promise.resolve({ pid: STANDBY_PID, standby: true, version: standbyVersion, ...identityProofFor(url) }),
        } as unknown as Response);
      }
      if (url.includes('/api/health')) {
        healthCalls += 1;
        if (healthCalls <= 2) {
          return Promise.resolve({
            ok: true,
            status: 200,
            text: () => Promise.resolve(''),
            json: () => Promise.resolve({ version: '13.14.0' }),
          } as unknown as Response);
        }
        if (healthCalls === 3) {
          return Promise.reject(new Error('connect ECONNREFUSED'));
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(''),
          json: () => Promise.resolve({ version: '13.15.2' }),
        } as unknown as Response);
      }
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('') } as unknown as Response);
    }) as unknown as typeof fetch;
    const result = await workerUtils.ensureWorkerRunning();
    expect(result).toBe(true);
    expect(versionCheckCalls).toBe(1);
    expect(killSpy).toHaveBeenCalledTimes(1);
    expect(spawnCalls).toHaveLength(1);
    expect(promoted).toBe(true);
    nowSpy.mockRestore();
    killSpy.mockRestore();
  });

  it('indeterminate bind does not spawn, and does not try to reclaim either', async () => {
    occupancy = 'indeterminate';
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning()).toBe(false);
    expect(spawnCalls).toHaveLength(0);
    expect(reclaimCalls).toHaveLength(0);
  });

  it('occupied port: reclaims exactly once and spawns when the reclaim freed it', async () => {
    occupancy = 'occupied';
    reclaimResult = { reclaimed: true, killedPids: [3001] };
    let healthCalls = 0;
    global.fetch = mock(() => {
      healthCalls += 1;
      return Promise.resolve({ ok: healthCalls > 1, status: healthCalls > 1 ? 200 : 503, text: () => Promise.resolve('') } as unknown as Response);
    });
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning()).toBe(true);
    expect(reclaimCalls).toEqual([workerUtils.getWorkerPort()]);
    expect(spawnCalls).toHaveLength(1);
  });

  it('occupied port the reclaim cannot free: no spawn, one reclaim, and the orphaned port is diagnosed', async () => {
    occupancy = 'occupied';
    reclaimResult = { reclaimed: false, reason: 'owner-alive', killedPids: [] };
    ownedPidInfo = null;
    const workerUtils = await importWorkerUtilsFresh();
    const warnSpy = spyOn(logger, 'warn');
    try {
      expect(await workerUtils.ensureWorkerRunning()).toBe(false);
      expect(reclaimCalls).toHaveLength(1);
      expect(spawnCalls).toHaveLength(0);
      const gateWarning = warnSpy.mock.calls.find(([, message]) => String(message).includes('skipping lazy-spawn'));
      expect(gateWarning?.[2]).toMatchObject({ reclaimReason: 'owner-alive', fix: expect.any(String) });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('does not call the port orphaned when our own PID file claims the listener', async () => {
    occupancy = 'occupied';
    reclaimResult = { reclaimed: false, reason: 'owner-booting', killedPids: [] };
    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: 5151, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    const warnSpy = spyOn(logger, 'warn');
    try {
      expect(await workerUtils.ensureWorkerRunning()).toBe(false);
      const gateWarning = warnSpy.mock.calls.find(([, message]) => String(message).includes('skipping lazy-spawn'));
      expect(gateWarning?.[2]).toMatchObject({ reclaimReason: 'owner-booting' });
      expect((gateWarning?.[2] as Record<string, unknown>).fix).toBeUndefined();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('unbindable port (EACCES / EADDRNOTAVAIL): no spawn, no reclaim, and the error names the fix', async () => {
    occupancy = 'unbindable';
    const workerUtils = await importWorkerUtilsFresh();
    const errorSpy = spyOn(logger, 'error');
    try {
      expect(await workerUtils.ensureWorkerRunning()).toBe(false);
      expect(spawnCalls).toHaveLength(0);
      expect(reclaimCalls).toHaveLength(0);
      const gateError = errorSpy.mock.calls.find(([, message]) => String(message).includes('cannot be bound'));
      expect(gateError?.[2]).toMatchObject({ fix: expect.stringContaining('MEMINDEX_WORKER_PORT') });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('passes the hook deadline into the port reclaim, and none for an unbudgeted caller', async () => {
    occupancy = 'occupied';
    reclaimResult = { reclaimed: false, reason: 'out-of-budget', killedPids: [] };
    const workerUtils = await importWorkerUtilsFresh();
    const before = Date.now();
    expect(await workerUtils.ensureWorkerRunning(7000)).toBe(false);
    expect(reclaimDeadlines).toHaveLength(1);
    expect(reclaimDeadlines[0]).toBeGreaterThan(before);
    expect(reclaimDeadlines[0]).toBeLessThanOrEqual(Date.now() + 7000);

    const unbudgeted = await importWorkerUtilsFresh();
    expect(await unbudgeted.ensureWorkerRunning()).toBe(false);
    expect(reclaimDeadlines[1]).toBeNull();
  });

  it('starts the worker once when the hook has a time budget', async () => {
    occupancy = 'free';
    let healthCalls = 0;
    global.fetch = mock(() => {
      healthCalls += 1;
      return Promise.resolve({ ok: healthCalls > 1, status: healthCalls > 1 ? 200 : 503, text: () => Promise.resolve('') } as unknown as Response);
    });
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning(7000)).toBe(true);
    expect(spawnCalls).toHaveLength(1);
  });

  it('hands an out-of-budget reclaim to one detached daemon across hook processes', async () => {
    reclaimResult = { reclaimed: false, reason: 'out-of-budget', killedPids: [] };
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning(7000)).toBe(false);
    expect(spawnCalls).toHaveLength(1);
    expect(daemonCalls[0].scriptPath).toBe(scriptPath);
    expect(daemonCalls[0].env.MEMINDEX_WORKER_PORT).toBe(String(workerUtils.getWorkerPort()));
    const marker = join(dataDir, 'reclaim-handoff.json');
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject({ daemonPid: 4343 });
    const nextHook = await importWorkerUtilsFresh();
    expect(await nextHook.ensureWorkerRunning(7000)).toBe(false);
    expect(spawnCalls).toHaveLength(1);
  });

  it('bounds an in-flight reclaim handoff even while its daemon is alive', async () => {
    reclaimResult = { reclaimed: false, reason: 'out-of-budget', killedPids: [] };
    const marker = join(dataDir, 'reclaim-handoff.json');
    writeFileSync(marker, JSON.stringify({ daemonPid: process.pid }));
    const recent = new Date(Date.now() - 31_000);
    utimesSync(marker, recent, recent);
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning(7000)).toBe(false);
    expect(spawnCalls).toHaveLength(0);
    const expired = new Date(Date.now() - 121_000);
    utimesSync(marker, expired, expired);
    const nextHook = await importWorkerUtilsFresh();
    expect(await nextHook.ensureWorkerRunning(7000)).toBe(false);
    expect(spawnCalls).toHaveLength(1);
  });

  it('clears a reclaim handoff marker when no daemon was started', async () => {
    reclaimResult = { reclaimed: false, reason: 'out-of-budget', killedPids: [] };
    spawnedPid = undefined;
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning(7000)).toBe(false);
    expect(spawnCalls).toHaveLength(1);
    expect(existsSync(join(dataDir, 'reclaim-handoff.json'))).toBe(false);
    spawnedPid = 4343;
    const nextHook = await importWorkerUtilsFresh();
    expect(await nextHook.ensureWorkerRunning(7000)).toBe(false);
    expect(spawnCalls).toHaveLength(2);
  });

  it('does not launch a reclaim daemon when its marker cannot be recorded', async () => {
    reclaimResult = { reclaimed: false, reason: 'out-of-budget', killedPids: [] };
    mkdirSync(join(dataDir, 'reclaim-handoff.json'));
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning(7000)).toBe(false);
    expect(spawnCalls).toHaveLength(0);
  });

  it('caches the failed fallback for later calls in the same hook process', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerAliveOnce()).toBe(false);
    occupancy = 'free';
    expect(await workerUtils.ensureWorkerAliveOnce()).toBe(false);
    expect(spawnCalls).toHaveLength(0);
  });
});
