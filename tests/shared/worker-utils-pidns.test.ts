import { describe, it, expect, afterEach, afterAll, mock } from 'bun:test';
import * as realInfrastructure from '../../src/services/infrastructure/index.js';
import * as realSupervisor from '../../src/supervisor/index.js';
import * as realProcessManager from '../../src/services/infrastructure/ProcessManager.js';
import * as realSpawn from '../../src/shared/spawn.js';

const realInfrastructureSnapshot = { ...realInfrastructure };
const realSupervisorSnapshot = { ...realSupervisor };
const realSpawnSnapshot = { ...realSpawn };

let validateWorkerPidFileResult: 'missing' | 'alive' | 'stale' | 'invalid' = 'stale';
let validateWorkerPidFileCalls = 0;

mock.module('../../src/services/infrastructure/index.js', () => ({
  checkVersionMatch: () => Promise.resolve({ matches: true, pluginVersion: '13.4.0', workerVersion: '13.4.0' }),
  isPortInUse: () => Promise.resolve(false),
}));

mock.module('../../src/supervisor/index.js', () => ({
  validateWorkerPidFile: () => {
    validateWorkerPidFileCalls += 1;
    return validateWorkerPidFileResult;
  },
  readOwnedWorkerPidInfo: () => null,
}));

mock.module('../../src/services/infrastructure/ProcessManager.js', () => ({
  resolveWorkerRuntimePath: () => null,
}));

afterAll(() => {
  mock.module('../../src/services/infrastructure/index.js', () => realInfrastructureSnapshot);
  mock.module('../../src/supervisor/index.js', () => realSupervisorSnapshot);
  mock.module('../../src/services/infrastructure/ProcessManager.js', () => realProcessManager);
  mock.module('../../src/shared/spawn.js', () => realSpawnSnapshot);
});

async function importWorkerUtilsFresh() {
  return import(`../../src/shared/worker-utils.js?worker-utils-pidns=${Date.now()}-${Math.random()}`);
}

function okResponse(body: Record<string, unknown>): Response {
  return {
    ok: true,
    status: 200,
    text: () => Promise.resolve(JSON.stringify(body)),
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

function failResponse(): Response {
  return { ok: false, status: 503, text: () => Promise.resolve(''), json: () => Promise.resolve({}) } as unknown as Response;
}

describe('isWorkerPortAlive (via ensureWorkerRunning) — healthy port, pid file never consulted (I-4, #4249)', () => {
  const originalFetch = global.fetch;
  let spawnCalled = false;

  afterEach(() => {
    global.fetch = originalFetch;
    mock.module('../../src/shared/spawn.js', () => realSpawnSnapshot);
    validateWorkerPidFileResult = 'stale';
    validateWorkerPidFileCalls = 0;
  });

  it.each(['stale', 'missing', 'alive', 'invalid'] as const)('treats the worker as alive without reading the pid file (%s) once the health endpoint answered ok', async (pidStatus) => {
    validateWorkerPidFileResult = pidStatus;
    validateWorkerPidFileCalls = 0;
    global.fetch = mock((url: string | URL | Request) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.includes('/api/health')) return Promise.resolve(okResponse({ version: '13.4.0' }));
      if (u.includes('/api/readiness')) return Promise.resolve(okResponse({}));
      return Promise.resolve(failResponse());
    }) as unknown as typeof fetch;

    spawnCalled = false;
    mock.module('../../src/shared/spawn.js', () => ({
      spawnHidden: (...args: unknown[]) => {
        spawnCalled = true;
        return { pid: 9999, unref: () => {}, on: () => {} };
      },
    }));

    const workerUtils = await importWorkerUtilsFresh();
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(true);
    expect(spawnCalled).toBe(false);
    expect(validateWorkerPidFileCalls).toBe(0);
  });

});
