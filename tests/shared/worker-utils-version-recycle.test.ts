import { describe, it, expect, beforeEach, afterEach, afterAll, mock, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import * as realInfrastructure from '../../src/services/infrastructure/index.js';
import * as realSupervisor from '../../src/supervisor/index.js';
import * as realProcessManager from '../../src/services/infrastructure/ProcessManager.js';
import * as realHealthMonitor from '../../src/services/infrastructure/HealthMonitor.js';
import { logger } from '../../src/utils/logger.js';

const realInfrastructureSnapshot = { ...realInfrastructure };
const realSupervisorSnapshot = { ...realSupervisor };
const realProcessManagerSnapshot = { ...realProcessManager };
const realHealthMonitorSnapshot = { ...realHealthMonitor };

// On version mismatch the hook must NOT delegate the recycle to the running
// worker (the old design POSTed /api/admin/restart and the dying worker
// spawned its own successor — but that handoff runs the STALE install's
// resolver, so a ≤13.11.0 worker respawns its own version forever, #3378).
// The hook starts the resolved script itself, first as a standby on a free
// port (AMEM-78); only once the standby answers its health check with the
// right version does it SIGKILL the stale worker and promote the standby.

const PLUGIN_VERSION = '13.4.0';
const STALE_VERSION = '13.3.0';
const STALE_PID = 4242;
const STANDBY_PID = 5353;
const STANDBY_PORT = 47123;

// Record every HTTP call so we can assert no /api/admin/restart is issued.
const fetchLog: Array<{ url: string; method: string }> = [];

// Controls what checkVersionMatch reports for a given test.
let versionMatchResult: { matches: boolean; pluginVersion: string; workerVersion: string | null } = {
  matches: true,
  pluginVersion: PLUGIN_VERSION,
  workerVersion: PLUGIN_VERSION,
};

// What the supervisor's PID-file reader reports (null = unidentifiable).
let ownedPidInfo: { pid: number; port: number; startedAt: string } | null = null;

// Simulated process states driving the fetch mock: the stale worker serves
// the worker port until it is killed; the successor serves it after spawn or
// promotion. A standby serves STANDBY_PORT once it is up.
let staleWorkerAlive = true;
let successorUp = false;
let successorVersion: string | null = null;
let standbyUp = false;
// 'healthy': a standby launch comes up and writes its record; 'silent': it never answers.
let standbyLaunch: 'healthy' | 'silent' = 'healthy';
let promoteFails = false;
let currentDataDir = '';

// Records every spawn attempt (lazy-spawn seam: spawnDetachedWorkerDaemon).
const spawnCalls: Array<{ command: string; args: string[]; standby: boolean }> = [];
// The order things happened in, across spawn, health, kill and promote.
const events: string[] = [];

function writeStandbyRecordFixture(): void {
  writeFileSync(join(currentDataDir, 'worker-standby.json'), JSON.stringify({
    pid: STANDBY_PID,
    port: STANDBY_PORT,
    version: successorVersion ?? PLUGIN_VERSION,
    startedAt: new Date().toISOString(),
  }));
}

// Every checkVersionMatch call, so the hook budget plumbing can be asserted:
// the version probe must inherit the caller's remaining budget (#3434).
const versionMatchCalls: Array<{ timeoutMs?: number }> = [];

// Shared by the barrel mock and the HealthMonitor mock below, so the call is
// recorded whichever module binding worker-utils ends up using.
const recordingCheckVersionMatch = (_port: number, _expectedVersion: string | null, timeoutMs?: number) => {
  versionMatchCalls.push({ timeoutMs });
  return Promise.resolve(versionMatchResult);
};

mock.module('../../src/services/infrastructure/index.js', () => ({
  checkVersionMatch: recordingCheckVersionMatch,
  isPortInUse: () => Promise.resolve(false),
}));

mock.module('../../src/supervisor/index.js', () => ({
  validateWorkerPidFile: () => 'alive',
  readOwnedWorkerPidInfo: () => ownedPidInfo,
}));

mock.module('../../src/services/infrastructure/ProcessManager.js', () => ({
  ...realProcessManagerSnapshot,
  spawnDetachedWorkerDaemon: (runtimePath: string, scriptPath: string, env: NodeJS.ProcessEnv) => {
    const standby = env.MEMINDEX_WORKER_STANDBY === '1';
    spawnCalls.push({ command: runtimePath, args: [scriptPath, '--daemon'], standby });
    events.push(standby ? 'spawn-standby' : 'spawn-worker');
    if (!standby) {
      successorUp = true;
    } else if (standbyLaunch === 'healthy') {
      standbyUp = true;
      writeStandbyRecordFixture();
    }
    return 0;
  },
}));

// Port release is decided by a bind probe (classifyPortOccupancy), not by a
// refused HTTP connect — a connect probe cannot tell "free" from "orphaned
// listener still holding the port", which is what wedged Windows on
// 2026-07-26 (#3416). Stubbed so these tests never bind the real worker port;
// the killed stale worker's port reports free.
// The infrastructure barrel re-exports HealthMonitor's bindings, so the
// barrel's stubs are repeated here or this mock would put the real ones back.
mock.module('../../src/services/infrastructure/HealthMonitor.js', () => ({
  ...realHealthMonitorSnapshot,
  checkVersionMatch: recordingCheckVersionMatch,
  isPortInUse: () => Promise.resolve(false),
  classifyPortOccupancy: () => Promise.resolve('free'),
}));

async function importWorkerUtilsFresh() {
  return import(`../../src/shared/worker-utils.js?worker-utils-version-recycle=${Date.now()}-${Math.random()}`);
}

function okResponse(body: Record<string, unknown>): Promise<Response> {
  return Promise.resolve({
    ok: true,
    status: 200,
    text: () => Promise.resolve(JSON.stringify(body)),
    json: () => Promise.resolve(body),
  } as unknown as Response);
}

function installFetchMock(): void {
  fetchLog.length = 0;
  global.fetch = mock((url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === 'string' ? url : url.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    fetchLog.push({ url: u, method });

    if (u.includes(`:${STANDBY_PORT}/`)) {
      if (!standbyUp) return Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1'));
      if (u.includes('/api/health')) {
        events.push('standby-health');
        return okResponse({ pid: STANDBY_PID, standby: true, version: successorVersion ?? PLUGIN_VERSION });
      }
      if (u.includes('/api/admin/promote') && method === 'POST') {
        events.push('promote');
        if (promoteFails) {
          standbyUp = false;
          return Promise.resolve({
            ok: false,
            status: 500,
            json: () => Promise.resolve({ message: 'address already in use' }),
          } as unknown as Response);
        }
        if (staleWorkerAlive) {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: () => Promise.resolve({ message: 'promoted while the old worker still held the port' }),
          } as unknown as Response);
        }
        standbyUp = false;
        successorUp = true;
        return okResponse({ status: 'promoted' });
      }
      return okResponse({});
    }

    const portServed = staleWorkerAlive || successorUp;
    if (!portServed) {
      return Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1'));
    }
    if (u.includes('/api/health')) {
      return okResponse({
        version: staleWorkerAlive ? versionMatchResult.workerVersion : (successorVersion ?? versionMatchResult.pluginVersion),
      });
    }
    return okResponse({});
  }) as unknown as typeof fetch;
}

describe('ensureWorkerRunning — stale-worker recycle on version mismatch', () => {
  const originalFetch = global.fetch;
  const originalDataDir = process.env.MEMINDEX_DATA_DIR;
  const originalScriptPath = process.env.MEMINDEX_WORKER_SCRIPT_PATH;
  let scriptPath: string;
  let tempDataDir: string;
  const originalStandbyWait = process.env.MEMINDEX_WORKER_STANDBY_WAIT_MS;
  let killSpy: ReturnType<typeof spyOn>;
  let killCalls: Array<{ pid: number; signal: string | number | undefined }>;
  let killError: NodeJS.ErrnoException | null;

  beforeEach(() => {
    // The lazy-spawn goes through the spawn gate (worker-spawn-gate.ts),
    // which writes <DATA_DIR>/spawn.lock — point DATA_DIR at a temp dir so
    // the test never touches the real ~/.memindex lock.
    tempDataDir = mkdtempSync(join(tmpdir(), 'memindex-version-recycle-'));
    getOrCreateWorkerSecret(tempDataDir);
    currentDataDir = tempDataDir;
    process.env.MEMINDEX_DATA_DIR = tempDataDir;
    process.env.MEMINDEX_WORKER_STANDBY_WAIT_MS = '1500';
    scriptPath = join(tempDataDir, 'worker-service.cjs');
    writeFileSync(scriptPath, '// stale worker bundle\n');
    process.env.MEMINDEX_WORKER_SCRIPT_PATH = scriptPath;
    installFetchMock();
    spawnCalls.length = 0;
    versionMatchCalls.length = 0;
    staleWorkerAlive = true;
    successorUp = false;
    successorVersion = null;
    standbyUp = false;
    standbyLaunch = 'healthy';
    promoteFails = false;
    events.length = 0;
    ownedPidInfo = null;
    killCalls = [];
    killError = null;
    killSpy = spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      // Liveness probes (signal 0) only ask; they never stop anything.
      if (signal === 0) {
        if (pid === STANDBY_PID && !standbyUp) {
          throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
        }
        return true;
      }
      killCalls.push({ pid, signal });
      if (pid === STANDBY_PID) {
        events.push('kill-standby');
        standbyUp = false;
        return true;
      }
      events.push('kill-stale');
      staleWorkerAlive = false;
      successorUp = false;
      if (killError !== null) throw killError;
      return true;
    }) as typeof process.kill);
  });

  afterEach(() => {
    killSpy.mockRestore();
    global.fetch = originalFetch;
    if (originalDataDir === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = originalDataDir;
    }
    if (originalScriptPath === undefined) delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
    else process.env.MEMINDEX_WORKER_SCRIPT_PATH = originalScriptPath;
    if (originalStandbyWait === undefined) delete process.env.MEMINDEX_WORKER_STANDBY_WAIT_MS;
    else process.env.MEMINDEX_WORKER_STANDBY_WAIT_MS = originalStandbyWait;
    rmSync(tempDataDir, { recursive: true, force: true });
    mock.restore();
  });

  afterAll(() => {
    mock.module('../../src/services/infrastructure/index.js', () => realInfrastructureSnapshot);
    mock.module('../../src/supervisor/index.js', () => realSupervisorSnapshot);
    mock.module('../../src/services/infrastructure/ProcessManager.js', () => realProcessManagerSnapshot);
    mock.module('../../src/services/infrastructure/HealthMonitor.js', () => realHealthMonitorSnapshot);
  });

  it('starts the new worker, sees it healthy, THEN SIGKILLs the stale one and promotes it — never POSTs /api/admin/restart', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };

    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(true);
    expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
    expect(spawnCalls.length).toBe(1);
    expect(spawnCalls[0].args).toContain('--daemon');
    expect(spawnCalls[0].standby).toBe(true);
    // AC1: the new worker answered its health check before the old one was stopped.
    expect(events.slice(0, 4)).toEqual(['spawn-standby', 'standby-health', 'kill-stale', 'promote']);
    const restartCalls = fetchLog.filter(c => c.url.includes('/api/admin/restart'));
    expect(restartCalls.length).toBe(0);
  });

  it('keeps the stale worker when the new bundle reports a stale version, does not retry that bundle, and retries after it changes', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
    successorVersion = STALE_VERSION;
    const firstHook = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: firstHook.getWorkerPort(), startedAt: new Date().toISOString() };

    expect(await firstHook.ensureWorkerRunning()).toBe(true);
    expect(spawnCalls.length).toBe(1);
    // The mislabelled standby is stopped; the running worker is never touched.
    expect(killCalls).toEqual([{ pid: STANDBY_PID, signal: 'SIGKILL' }]);
    expect(staleWorkerAlive).toBe(true);

    // A new hook has no module-local memory of the unsuccessful attempt.
    const nextHook = await importWorkerUtilsFresh();
    expect(await nextHook.ensureWorkerRunning()).toBe(true);
    expect(spawnCalls.length).toBe(1);
    expect(killCalls.length).toBe(1);

    // Rebuilding the install must let the next hook replace the stale worker.
    writeFileSync(scriptPath, '// rebuilt worker bundle with corrected version\n');
    successorVersion = PLUGIN_VERSION;
    const afterRebuild = await importWorkerUtilsFresh();
    expect(await afterRebuild.ensureWorkerRunning()).toBe(true);
    expect(spawnCalls.length).toBe(2);
  });

  it('does NOT kill or spawn when versions match', async () => {
    versionMatchResult = { matches: true, pluginVersion: PLUGIN_VERSION, workerVersion: PLUGIN_VERSION };

    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(true);
    expect(killCalls.length).toBe(0);
    expect(spawnCalls.length).toBe(0);
    const restartCalls = fetchLog.filter(c => c.url.includes('/api/admin/restart'));
    expect(restartCalls.length).toBe(0);
  });

  it('returns false without killing anything when the PID file does not identify the stale worker', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
    ownedPidInfo = null;

    const workerUtils = await importWorkerUtilsFresh();
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(false);
    expect(killCalls.length).toBe(0);
    expect(spawnCalls.length).toBe(0);
  });

  it('proceeds to lazy-spawn when the stale worker already exited (ESRCH on kill)', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
    const esrch: NodeJS.ErrnoException = new Error('kill ESRCH');
    esrch.code = 'ESRCH';
    killError = esrch;

    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(true);
    expect(spawnCalls.length).toBe(1);
  });

  it('spends the caller budget on the version probe, not the standalone health timeout (#3434)', async () => {
    versionMatchResult = { matches: true, pluginVersion: PLUGIN_VERSION, workerVersion: PLUGIN_VERSION };
    // Must be below the standalone health timeout (3000 ms) so the assertion can
    // tell the caller's budget from the default, and large enough that a slow
    // runner cannot spend it before the version probe starts: under 100 ms left,
    // ensureWorkerRunning skips the probe and this test sees zero calls (AMEM-22).
    const sessionInitBudgetMs = 2500;
    const workerUtils = await importWorkerUtilsFresh();

    await workerUtils.executeWithWorkerFallback('/api/sessions/init', 'POST', {}, { timeoutMs: sessionInitBudgetMs });

    expect(versionMatchCalls.length).toBe(1);
    expect(versionMatchCalls[0].timeoutMs).toBeLessThanOrEqual(sessionInitBudgetMs);
  });

  it('returns the fallback within the budget when every worker request stalls (#3434)', async () => {
    // A bound-but-wedged worker: connections open, nothing ever answers. Each
    // request only ends when its AbortSignal fires.
    global.fetch = mock((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation timed out.', 'TimeoutError')));
    })) as unknown as typeof fetch;
    const workerUtils = await importWorkerUtilsFresh();

    const startedAt = Date.now();
    const result = await workerUtils.executeWithWorkerFallback('/api/sessions/init', 'POST', {}, { timeoutMs: 400 });
    const elapsedMs = Date.now() - startedAt;

    expect(workerUtils.isWorkerFallback(result)).toBe(true);
    // Unbudgeted, this path spends one full health timeout and then the
    // ~15 s cold-boot port wait before giving up.
    expect(elapsedMs).toBeLessThan(2_000);
  });

  describe('start-before-stop (AMEM-78)', () => {
    it('keeps the stale worker serving when the new worker never answers, logs why in plain words, and does not retry that bundle at once', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
      standbyLaunch = 'silent';
      const errorSpy = spyOn(logger, 'error');
      try {
        const workerUtils = await importWorkerUtilsFresh();
        ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

        // AC2: the old worker keeps serving, so the hook still gets a worker.
        expect(await workerUtils.ensureWorkerRunning()).toBe(true);
        expect(killCalls.length).toBe(0);
        expect(staleWorkerAlive).toBe(true);
        expect(spawnCalls.map(c => c.standby)).toEqual([true]);
        expect(fetchLog.some(c => c.url.includes('/api/admin/promote'))).toBe(false);

        const messages = errorSpy.mock.calls.map(call => String(call[1]));
        const failure = messages.find(m => m.includes('did not start'));
        expect(failure).toBeDefined();
        expect(failure).toContain(`version ${PLUGIN_VERSION}`);
        expect(failure).toContain(`version ${STALE_VERSION}`);
        expect(failure).toContain('keeps serving');
        expect(failure).toContain('did not answer its health check');

        const saved = JSON.parse(readFileSync(join(tempDataDir, 'worker-standby-failure.json'), 'utf-8'));
        expect(saved.reason).toContain('did not answer');

        const nextHook = await importWorkerUtilsFresh();
        expect(await nextHook.ensureWorkerRunning()).toBe(true);
        expect(spawnCalls.length).toBe(1);
        expect(killCalls.length).toBe(0);
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('starts a worker the usual way when the new worker cannot take over the port after the old one stopped', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
      promoteFails = true;

      const workerUtils = await importWorkerUtilsFresh();
      ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

      expect(await workerUtils.ensureWorkerRunning()).toBe(true);
      expect(events.slice(0, 5)).toEqual(['spawn-standby', 'standby-health', 'kill-stale', 'promote', 'spawn-worker']);
      expect(spawnCalls.map(c => c.standby)).toEqual([true, false]);
      expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
    });

    it('promotes a standby an earlier hook left waiting instead of starting a second one', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
      standbyUp = true;
      writeStandbyRecordFixture();

      const workerUtils = await importWorkerUtilsFresh();
      ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

      expect(await workerUtils.ensureWorkerRunning()).toBe(true);
      expect(spawnCalls.length).toBe(0);
      expect(events.slice(0, 3)).toEqual(['standby-health', 'kill-stale', 'promote']);
      expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
    });

    it('retires an old standby record whose process id now belongs to something else, and starts a fresh standby', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
      // A live process answers to this id (the kill mock says alive), but it is
      // not a standby: nothing answers on the recorded port, and the record is
      // older than any standby lives.
      writeFileSync(join(tempDataDir, 'worker-standby.json'), JSON.stringify({
        pid: 7777,
        port: STANDBY_PORT + 1,
        version: PLUGIN_VERSION,
        startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      }));

      const workerUtils = await importWorkerUtilsFresh();
      ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

      expect(await workerUtils.ensureWorkerRunning()).toBe(true);
      expect(spawnCalls.map(c => c.standby)).toEqual([true]);
      // The reused id is never signalled; only the old worker is stopped.
      expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
      expect(events.slice(0, 4)).toEqual(['spawn-standby', 'standby-health', 'kill-stale', 'promote']);
    });

    it('leaves the stale worker alone and records no failure when the hook budget ends before the new worker answers', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
      standbyLaunch = 'silent';
      process.env.MEMINDEX_WORKER_STANDBY_WAIT_MS = '10000';

      const workerUtils = await importWorkerUtilsFresh();
      ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

      const startedAt = Date.now();
      await workerUtils.ensureWorkerRunning(1500);
      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(killCalls.length).toBe(0);
      expect(staleWorkerAlive).toBe(true);
      expect(existsSync(join(tempDataDir, 'worker-standby-failure.json'))).toBe(false);
      // The next short hook waits on that launch instead of starting the bundle again.
      const nextHook = await importWorkerUtilsFresh();
      await nextHook.ensureWorkerRunning(1500);
      expect(spawnCalls.length).toBe(1);
      expect(killCalls.length).toBe(0);

      // Once the whole wait has passed with no answer, a hook records the
      // failure and holds the bundle back instead of launching it again.
      const attemptPath = join(tempDataDir, 'worker-standby-attempt.json');
      const attempt = JSON.parse(readFileSync(attemptPath, 'utf-8'));
      writeFileSync(attemptPath, JSON.stringify({ ...attempt, launchedAtMs: Date.now() - 60_000 }));
      const laterHook = await importWorkerUtilsFresh();
      expect(await laterHook.ensureWorkerRunning()).toBe(true);
      expect(spawnCalls.length).toBe(1);
      expect(killCalls.length).toBe(0);
      expect(existsSync(join(tempDataDir, 'worker-standby-failure.json'))).toBe(true);
      expect(existsSync(attemptPath)).toBe(false);
    });

    it('never starts a new worker when the running one cannot be identified to stop', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
      ownedPidInfo = null;

      const workerUtils = await importWorkerUtilsFresh();
      expect(await workerUtils.ensureWorkerRunning()).toBe(false);
      expect(spawnCalls.length).toBe(0);
      expect(killCalls.length).toBe(0);
    });
  });
});
