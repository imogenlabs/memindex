import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { resolveDataDir } from '../../src/shared/paths.js';

function getStateDir(): string {
  return join(resolveDataDir(), 'state');
}

function getFailuresPath(): string {
  return join(getStateDir(), 'hook-failures.json');
}

function resetStateFile(): void {
  const failuresPath = getFailuresPath();
  if (existsSync(failuresPath)) {
    rmSync(failuresPath);
  }
}

async function importWorkerUtilsFresh() {
  return import(`../../src/shared/worker-utils.js?worker-utils-fail-loud=${Date.now()}-${Math.random()}`);
}

describe('recordWorkerUnreachable — per-process dedupe', () => {
  const originalTelemetry = process.env.MEMINDEX_TELEMETRY;
  let exitSpy: ReturnType<typeof spyOn>;
  let exitCalls: Array<number | undefined>;

  beforeEach(() => {
    process.env.MEMINDEX_TELEMETRY = '0';
    mkdirSync(getStateDir(), { recursive: true });
    resetStateFile();
    exitCalls = [];
    exitSpy = spyOn(process, 'exit').mockImplementation((code?: number) => {
      exitCalls.push(code);
      throw new Error(`process.exit(${code}) blocked`);
    });
  });

  afterEach(() => {
    exitSpy.mockRestore();
    if (originalTelemetry === undefined) {
      delete process.env.MEMINDEX_TELEMETRY;
    } else {
      process.env.MEMINDEX_TELEMETRY = originalTelemetry;
    }
  });

  it('increments the persisted counter once for two unreachable-worker calls in the same process', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    workerUtils.resetWorkerUnreachableState();

    const first = await workerUtils.recordWorkerUnreachable();
    const second = await workerUtils.recordWorkerUnreachable();

    expect(first).toBe(1);
    expect(second).toBe(1);
  });

  it('increments again after resetWorkerUnreachableState (new hook process)', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    workerUtils.resetWorkerUnreachableState();

    expect(await workerUtils.recordWorkerUnreachable()).toBe(1);

    workerUtils.resetWorkerUnreachableState();
    expect(await workerUtils.recordWorkerUnreachable()).toBe(2);
  });

  it('does not count deduped calls past the threshold and never exits', async () => {
    const workerUtils = await importWorkerUtilsFresh();

    for (let processNumber = 1; processNumber <= 3; processNumber++) {
      workerUtils.resetWorkerUnreachableState();
      expect(await workerUtils.recordWorkerUnreachable()).toBe(processNumber);
    }

    expect(await workerUtils.recordWorkerUnreachable()).toBe(3);
    expect(exitCalls).toHaveLength(0);
  });

  it('counts every call when no hook invocation scope is open', async () => {
    const workerUtils = await importWorkerUtilsFresh();

    expect(await workerUtils.recordWorkerUnreachable()).toBe(1);
    expect(await workerUtils.recordWorkerUnreachable()).toBe(2);
  });
});
