import { describe, expect, it } from 'bun:test';
import {
  requireWorkerStopped,
  workerShutdownFailure,
} from '../src/npx-cli/commands/install.js';
import { createInstallSummary } from '../src/npx-cli/install/error-reporter.js';
import * as shutdownHelper from '../src/services/install/shutdown-helper.js';

describe('installer waits out the worker shutdown budget', () => {
  it('exports WORKER_EXIT_WAIT_MS covering drain, force-stop, cascade, and poll interval', () => {
    const waitMs = (shutdownHelper as Record<string, unknown>).WORKER_EXIT_WAIT_MS as number | undefined;
    expect(typeof waitMs).toBe('number');
    expect(waitMs!).toBeGreaterThanOrEqual(process.platform === 'win32' ? 35500 : 25500);
  });

  it('passes WORKER_EXIT_WAIT_MS to stopWorker and states that wait in the abort message', async () => {
    const seenTimeouts: Array<number | undefined> = [];
    const summary = createInstallSummary();
    await requireWorkerStopped(38700, 'pre-overwrite', summary, {
      stopWorker: async (_port, timeoutMs) => {
        seenTimeouts.push(timeoutMs);
        return { workerWasRunning: true, stopped: true };
      },
      readOwnedWorker: () => null,
    });

    const waitMs = (shutdownHelper as Record<string, unknown>).WORKER_EXIT_WAIT_MS as number;
    expect(seenTimeouts).toEqual([waitMs]);

    const expectedSeconds = `${waitMs / 1000} seconds`;
    const withPid = workerShutdownFailure({ kind: 'worker-still-running', pid: 4242 }, 38700);
    expect(withPid.cause).toContain(expectedSeconds);
    expect(withPid.remediation).toContain('npx memindex update');

    const withoutPid = workerShutdownFailure({ kind: 'worker-still-running', pid: null }, 38700);
    expect(withoutPid.cause).toContain(expectedSeconds);
    expect(withoutPid.remediation).toContain('npx memindex update');
  });
});

it('refuses non-decimal ports before stopping any working worker', async () => {
  let stopped = false;
  await expect(requireWorkerStopped('+38701', 'pre-overwrite', createInstallSummary(), {
    stopWorker: async () => { stopped = true; return { stopped: true, workerWasRunning: true }; },
    readOwnedWorker: () => null,
  })).rejects.toThrow('MEMINDEX_WORKER_PORT');
  expect(stopped).toBe(false);
});
