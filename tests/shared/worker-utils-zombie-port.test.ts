import { describe, it, expect, beforeEach, afterEach, afterAll, mock } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { createServer, type AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import * as realInfrastructure from '../../src/services/infrastructure/index.js';
import * as realSupervisor from '../../src/supervisor/index.js';
import * as realSpawn from '../../src/shared/spawn.js';
import * as realHookIo from '../../src/shared/hook-io.js';
import * as realCliTelemetry from '../../src/services/telemetry/cli-telemetry.js';
import * as realHealthMonitor from '../../src/services/infrastructure/HealthMonitor.js';
import * as realPortReclaim from '../../src/shared/port-reclaim.js';

const realInfrastructureSnapshot = { ...realInfrastructure };
const realHealthMonitorSnapshot = { ...realHealthMonitor };
const realPortReclaimSnapshot = { ...realPortReclaim };
const realSupervisorSnapshot = { ...realSupervisor };
const realSpawnSnapshot = { ...realSpawn };
const realHookIoSnapshot = { ...realHookIo };
const realCliTelemetrySnapshot = { ...realCliTelemetry };

const spawnCalls: Array<{ command: string; args: string[] }> = [];
let portOccupied = true;
let healthSequence: boolean[] = [];

const portProbes = {
  checkVersionMatch: () => Promise.resolve({ matches: true, pluginVersion: '13.16.0', workerVersion: '13.16.0' }),
  isPortInUse: () => Promise.resolve(portOccupied),
  classifyPortOccupancy: () => Promise.resolve('free'),
};

mock.module('../../src/services/infrastructure/index.js', () => portProbes);

mock.module('../../src/services/infrastructure/HealthMonitor.js', () => ({
  ...realHealthMonitorSnapshot,
  ...portProbes,
}));

mock.module('../../src/shared/port-reclaim.js', () => ({
  ...realPortReclaimSnapshot,
  reclaimGhostListeningPort: () => Promise.resolve({ reclaimed: false, reason: 'owner-alive', killedPids: [] }),
}));

mock.module('../../src/supervisor/index.js', () => ({
  validateWorkerPidFile: () => 'missing',
  readOwnedWorkerPidInfo: () => null,
}));

mock.module('../../src/shared/spawn.js', () => ({
  spawnHidden: (command: string, args: string[]) => {
    spawnCalls.push({ command, args });
    return { pid: 5151, unref: () => {}, on: () => {} };
  },
}));

const failLoudDiagnostics: string[] = [];
const failures: unknown[] = [];
mock.module('../../src/shared/hook-io.js', () => ({
  emitDiagnostic: (line: string) => {
    failLoudDiagnostics.push(line);
  },
}));

mock.module('../../src/services/telemetry/cli-telemetry.js', () => ({
  captureCliEvent: async (event: string, props: unknown) => { if (event === 'hook_failed') failures.push(props); },
}));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function importWorkerUtilsFresh() {
  return import(`../../src/shared/worker-utils.js?worker-utils-zombie-port=${Date.now()}-${Math.random()}`);
}

function nextHealthy(): boolean {
  if (healthSequence.length === 0) return false;
  return healthSequence.length === 1 ? healthSequence[0] : healthSequence.shift()!;
}

function installFetchMock(): void {
  global.fetch = mock(() => {
    if (!nextHealthy()) {
      return Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1'));
    }
    const body = { version: '13.16.0', ready: true, status: 'ok' };
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify(body)),
      json: () => Promise.resolve(body),
    } as unknown as Response);
  }) as unknown as typeof fetch;
}

describe('ensureWorkerRunning — occupied port with no owned PID file', () => {
  const originalFetch = global.fetch;
  const originalDataDir = process.env.MEMINDEX_DATA_DIR;
  const originalWorkerPort = process.env.MEMINDEX_WORKER_PORT;
  const originalWorkerScript = process.env.MEMINDEX_WORKER_SCRIPT_PATH;
  let tempDataDir: string;

  beforeEach(async () => {
    tempDataDir = mkdtempSync(join(tmpdir(), 'memindex-zombie-port-'));
    process.env.MEMINDEX_DATA_DIR = tempDataDir;
    const workerScript = join(tempDataDir, 'worker-service.cjs');
    writeFileSync(workerScript, '');
    process.env.MEMINDEX_WORKER_SCRIPT_PATH = workerScript;
    process.env.MEMINDEX_WORKER_PORT = String(await freePort());
    spawnCalls.length = 0;
    failures.length = 0;
    failLoudDiagnostics.length = 0;
    portOccupied = true;
    healthSequence = [false];
    installFetchMock();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalDataDir === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = originalDataDir;
    }
    if (originalWorkerPort === undefined) {
      delete process.env.MEMINDEX_WORKER_PORT;
    } else {
      process.env.MEMINDEX_WORKER_PORT = originalWorkerPort;
    }
    if (originalWorkerScript === undefined) {
      delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
    } else {
      process.env.MEMINDEX_WORKER_SCRIPT_PATH = originalWorkerScript;
    }
    rmSync(tempDataDir, { recursive: true, force: true });
    mock.restore();
  });

  afterAll(() => {
    mock.module('../../src/services/infrastructure/index.js', () => realInfrastructureSnapshot);
    mock.module('../../src/supervisor/index.js', () => realSupervisorSnapshot);
    mock.module('../../src/shared/spawn.js', () => realSpawnSnapshot);
    mock.module('../../src/shared/hook-io.js', () => realHookIoSnapshot);
    mock.module('../../src/services/telemetry/cli-telemetry.js', () => realCliTelemetrySnapshot);
    mock.module('../../src/services/infrastructure/HealthMonitor.js', () => realHealthMonitorSnapshot);
    mock.module('../../src/shared/port-reclaim.js', () => realPortReclaimSnapshot);
  });

  it('waits for a warming worker that has bound the port but not yet written its PID file', async () => {
    healthSequence = [false, false, true];

    const workerUtils = await importWorkerUtilsFresh();
    expect(workerUtils.getWorkerPort()).toBe(Number(process.env.MEMINDEX_WORKER_PORT));
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(true);
  }, 30000);

  it('gives up without spawning again when the port stays occupied and unreachable', async () => {
    healthSequence = [false];

    const workerUtils = await importWorkerUtilsFresh();
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(false);
  }, 30000);

  it('surfaces the port and its remediation on the fail-loud channel, not only in the log', async () => {
    healthSequence = [false];

    const workerUtils = await importWorkerUtilsFresh();
    expect(await workerUtils.ensureWorkerRunning()).toBe(false);

    await workerUtils.recordWorkerUnreachable();
    await workerUtils.recordWorkerUnreachable();
    await workerUtils.recordWorkerUnreachable();

    const diagnostic = failLoudDiagnostics.find(line => line.includes('consecutive hooks'));
    expect(diagnostic).toBeDefined();
    expect(diagnostic).not.toContain('reboot');
    expect(diagnostic).toContain('memindex doctor');
    expect(failures).toEqual([expect.objectContaining({ worker_failure_reason: 'port_occupied_unknown' })]);
    expect(diagnostic).toContain(String(workerUtils.getWorkerPort()));
    expect(diagnostic).toContain('MEMINDEX_WORKER_PORT');

    const notice = await workerUtils.consumeWorkerOutageNotice('session-zombie-port');
    expect(notice).toContain(String(workerUtils.getWorkerPort()));
    expect(notice).toContain('MEMINDEX_WORKER_PORT');
    // A restart cannot bind a stuck port, so the agent is not told to run one.
    expect(notice).not.toContain('npx memindex restart');
  }, 30000);

  it('preserves the stuck-port diagnosis for a later hook process consuming the persisted outage', async () => {
    healthSequence = [false];

    const firstHook = await importWorkerUtilsFresh();
    expect(await firstHook.ensureWorkerRunning()).toBe(false);

    await firstHook.recordWorkerUnreachable();
    await firstHook.recordWorkerUnreachable();
    await firstHook.recordWorkerUnreachable();

    const laterHook = await importWorkerUtilsFresh();
    const notice = await laterHook.consumeWorkerOutageNotice('session-later-hook');
    expect(notice).toContain(String(firstHook.getWorkerPort()));
    expect(notice).toContain('MEMINDEX_WORKER_PORT');
    expect(notice).not.toContain('npx memindex restart');
  }, 30000);

  it('discards a persisted port diagnosis when MEMINDEX_WORKER_PORT changes to a different port', async () => {
    healthSequence = [false];

    const firstHook = await importWorkerUtilsFresh();
    const oldPort = firstHook.getWorkerPort();
    expect(await firstHook.ensureWorkerRunning()).toBe(false);

    await firstHook.recordWorkerUnreachable();
    await firstHook.recordWorkerUnreachable();
    await firstHook.recordWorkerUnreachable();

    process.env.MEMINDEX_WORKER_PORT = String(oldPort === 65535 ? 1 : oldPort + 1);
    const laterHook = await importWorkerUtilsFresh();
    await laterHook.recordWorkerUnreachable();

    const notice = await laterHook.consumeWorkerOutageNotice('session-changed-port');
    expect(notice).toContain('npx memindex restart');
    expect(notice).not.toContain(String(oldPort));
  }, 30000);

  it('treats an invalid configured port as no matching diagnosis instead of throwing', async () => {
    healthSequence = [false];

    const firstHook = await importWorkerUtilsFresh();
    expect(await firstHook.ensureWorkerRunning()).toBe(false);

    await firstHook.recordWorkerUnreachable();
    await firstHook.recordWorkerUnreachable();
    await firstHook.recordWorkerUnreachable();

    process.env.MEMINDEX_WORKER_PORT = 'abc';
    const laterHook = await importWorkerUtilsFresh();
    await expect(laterHook.recordWorkerUnreachable()).resolves.toBe(4);

    const notice = await laterHook.consumeWorkerOutageNotice('session-invalid-port');
    expect(notice).toContain('npx memindex restart');
  }, 30000);
});
