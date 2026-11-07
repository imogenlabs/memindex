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
import { identityProofFor } from '../helpers/worker-identity.js';

const realInfrastructureSnapshot = { ...realInfrastructure };
const realSupervisorSnapshot = { ...realSupervisor };
const realProcessManagerSnapshot = { ...realProcessManager };
const realHealthMonitorSnapshot = { ...realHealthMonitor };

const PLUGIN_VERSION = '13.4.0';
const STALE_VERSION = '13.3.0';
const STALE_PID = 4242;
const STANDBY_PID = 5353;
const STANDBY_PORT = 47123;

const fetchLog: Array<{ url: string; method: string }> = [];

let versionMatchResult: { matches: boolean; pluginVersion: string; workerVersion: string | null } = {
  matches: true,
  pluginVersion: PLUGIN_VERSION,
  workerVersion: PLUGIN_VERSION,
};

let ownedPidInfo: { pid: number; port: number; startedAt: string } | null = null;

let staleWorkerAlive = true;
let successorUp = false;
let successorVersion: string | null = null;
let standbyUp = false;
let standbyLaunch: 'healthy' | 'silent' = 'healthy';
let promoteFails = false;
let standbyProves = true;
let currentDataDir = '';

const spawnCalls: Array<{ command: string; args: string[]; standby: boolean }> = [];
const events: string[] = [];

function writeStandbyRecordFixture(): void {
  writeFileSync(join(currentDataDir, 'worker-standby.json'), JSON.stringify({
    pid: STANDBY_PID,
    port: STANDBY_PORT,
    version: successorVersion ?? PLUGIN_VERSION,
    startedAt: new Date().toISOString(),
  }));
}

const versionMatchCalls: Array<{ timeoutMs?: number }> = [];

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
        events.push(new URL(u).searchParams.has('challenge') ? 'standby-proof' : 'standby-health');
        return okResponse({ pid: STANDBY_PID, standby: true, version: successorVersion ?? PLUGIN_VERSION, ...(standbyProves ? identityProofFor(u) : {}) });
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
        ...identityProofFor(u),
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
    standbyProves = true;
    events.length = 0;
    ownedPidInfo = null;
    killCalls = [];
    killError = null;
    killSpy = spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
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
    expect(events.slice(0, 5)).toEqual(['spawn-standby', 'standby-health', 'kill-stale', 'standby-proof', 'promote']);
    const restartCalls = fetchLog.filter(c => c.url.includes('/api/admin/restart'));
    expect(restartCalls.length).toBe(0);
  });

  it('never sends the promote, and its secret, to a standby that cannot prove it holds the install secret', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
    standbyProves = false;

    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    await workerUtils.ensureWorkerRunning();

    expect(events).toContain('standby-proof');
    expect(events).not.toContain('promote');
    expect(fetchLog.filter(c => c.url.includes('/api/admin/promote'))).toEqual([]);
  });

  it('keeps the stale worker when the new bundle reports a stale version, does not retry that bundle, and retries after it changes', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
    successorVersion = STALE_VERSION;
    const firstHook = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: firstHook.getWorkerPort(), startedAt: new Date().toISOString() };

    expect(await firstHook.ensureWorkerRunning()).toBe(true);
    expect(spawnCalls.length).toBe(1);
    expect(killCalls).toEqual([{ pid: STANDBY_PID, signal: 'SIGKILL' }]);
    expect(staleWorkerAlive).toBe(true);

    const nextHook = await importWorkerUtilsFresh();
    expect(await nextHook.ensureWorkerRunning()).toBe(true);
    expect(spawnCalls.length).toBe(1);
    expect(killCalls.length).toBe(1);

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
    const sessionInitBudgetMs = 2500;
    const workerUtils = await importWorkerUtilsFresh();

    await workerUtils.executeWithWorkerFallback('/api/sessions/init', 'POST', {}, { timeoutMs: sessionInitBudgetMs });

    expect(versionMatchCalls.length).toBe(1);
    expect(versionMatchCalls[0].timeoutMs).toBeLessThanOrEqual(sessionInitBudgetMs);
  });

  it('returns the fallback within the budget when every worker request stalls (#3434)', async () => {
    global.fetch = mock((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation timed out.', 'TimeoutError')));
    })) as unknown as typeof fetch;
    const workerUtils = await importWorkerUtilsFresh();

    const startedAt = Date.now();
    const result = await workerUtils.executeWithWorkerFallback('/api/sessions/init', 'POST', {}, { timeoutMs: 400 });
    const elapsedMs = Date.now() - startedAt;

    expect(workerUtils.isWorkerFallback(result)).toBe(true);
    expect(elapsedMs).toBeLessThan(2_000);
  });

  describe('start-before-stop', () => {
    it('keeps the stale worker serving when the new worker never answers, logs why in plain words, and does not retry that bundle at once', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
      standbyLaunch = 'silent';
      const errorSpy = spyOn(logger, 'error');
      try {
        const workerUtils = await importWorkerUtilsFresh();
        ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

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
      expect(events.slice(0, 6)).toEqual(['spawn-standby', 'standby-health', 'kill-stale', 'standby-proof', 'promote', 'spawn-worker']);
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
      expect(events.slice(0, 4)).toEqual(['standby-health', 'kill-stale', 'standby-proof', 'promote']);
      expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
    });

    it('retires an old standby record whose process id now belongs to something else, and starts a fresh standby', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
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
      expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
      expect(events.slice(0, 5)).toEqual(['spawn-standby', 'standby-health', 'kill-stale', 'standby-proof', 'promote']);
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
      const nextHook = await importWorkerUtilsFresh();
      await nextHook.ensureWorkerRunning(1500);
      expect(spawnCalls.length).toBe(1);
      expect(killCalls.length).toBe(0);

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

  describe('an older plugin never replaces a newer worker', () => {
    const NEWER_WORKER = '13.5.0';

    function infoMessages(spy: ReturnType<typeof spyOn>): string[] {
      return spy.mock.calls.map(call => String(call[1]));
    }

    async function expectWorkerKept(pluginVersion: string, workerVersion: string): Promise<string[]> {
      versionMatchResult = { matches: false, pluginVersion, workerVersion };
      const infoSpy = spyOn(logger, 'info');
      try {
        const workerUtils = await importWorkerUtilsFresh();
        ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

        expect(await workerUtils.ensureWorkerRunning()).toBe(true);
        expect(spawnCalls.length).toBe(0);
        expect(killCalls.length).toBe(0);
        expect(staleWorkerAlive).toBe(true);
        expect(fetchLog.some(c => c.url.includes('/api/admin/promote'))).toBe(false);
        expect(existsSync(join(tempDataDir, 'worker-standby-attempt.json'))).toBe(false);
        const messages = infoMessages(infoSpy);
        expect(messages.some(m => m.includes('starting the new worker before stopping the old one'))).toBe(false);
        return messages;
      } finally {
        infoSpy.mockRestore();
      }
    }

    it('keeps the running worker when the plugin is older, and says so once per process', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: NEWER_WORKER };
      const infoSpy = spyOn(logger, 'info');
      try {
        const workerUtils = await importWorkerUtilsFresh();
        ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

        expect(await workerUtils.ensureWorkerRunning()).toBe(true);
        expect(await workerUtils.ensureWorkerRunning()).toBe(true);

        expect(spawnCalls.length).toBe(0);
        expect(killCalls.length).toBe(0);
        expect(staleWorkerAlive).toBe(true);
        expect(fetchLog.some(c => c.url.includes('/api/admin/promote'))).toBe(false);

        const messages = infoMessages(infoSpy);
        expect(messages.some(m => m.includes('starting the new worker before stopping the old one'))).toBe(false);
        const olderLines = infoSpy.mock.calls.filter(call => String(call[1]).includes('older than the running worker'));
        expect(olderLines.length).toBe(1);
        expect(olderLines[0][2]).toEqual({ pluginVersion: PLUGIN_VERSION, workerVersion: NEWER_WORKER });
      } finally {
        infoSpy.mockRestore();
      }
    });

    it('keeps a release worker when the plugin is its pre-release', async () => {
      const messages = await expectWorkerKept('13.5.0-beta.2', NEWER_WORKER);
      expect(messages.some(m => m.includes('older than the running worker'))).toBe(true);
    });

    it('orders numbered pre-releases by number, not as text', async () => {
      await expectWorkerKept('13.5.0-beta.9', '13.5.0-beta.10');
    });

    it('never replaces the worker when the plugin version cannot be read', async () => {
      await expectWorkerKept('not-a-version', NEWER_WORKER);
    });

    it('never replaces the worker when the worker version cannot be read', async () => {
      await expectWorkerKept(PLUGIN_VERSION, 'dev-build');
    });

    it('changes nothing when the two differ only in build metadata', async () => {
      await expectWorkerKept(`${PLUGIN_VERSION}+build.7`, PLUGIN_VERSION);
    });

    it('changes nothing when the versions are the same', async () => {
      versionMatchResult = { matches: true, pluginVersion: PLUGIN_VERSION, workerVersion: PLUGIN_VERSION };
      const workerUtils = await importWorkerUtilsFresh();
      ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

      expect(await workerUtils.ensureWorkerRunning()).toBe(true);
      expect(spawnCalls.length).toBe(0);
      expect(killCalls.length).toBe(0);
    });

    it('still hands over when the plugin is the release of the running pre-release', async () => {
      versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: `${PLUGIN_VERSION}-beta.3` };
      const workerUtils = await importWorkerUtilsFresh();
      ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

      expect(await workerUtils.ensureWorkerRunning()).toBe(true);
      expect(spawnCalls.map(c => c.standby)).toEqual([true]);
      expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
      expect(events.slice(0, 5)).toEqual(['spawn-standby', 'standby-health', 'kill-stale', 'standby-proof', 'promote']);
    });
  });
});
