import { describe, expect, it, spyOn } from 'bun:test';
import { requireWorkerStopped, restartStoppedWorker } from '../../src/npx-cli/commands/install.js';
import { createInstallSummary } from '../../src/npx-cli/install/error-reporter.js';

function launcher() {
  const calls: Array<{ args: string[]; options: Record<string, unknown> }> = [];
  const launch = ((_file: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ args, options });
    return { on() {}, unref() {} };
  }) as unknown as Parameters<typeof restartStoppedWorker>[1];
  return { calls, launch };
}

describe('setup that does not finish', () => {
  it('starts the worker it stopped, once, detached from the closing terminal', async () => {
    const said = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const summary = createInstallSummary();
      await requireWorkerStopped(38701, 'pre-overwrite', summary, {
        stopWorker: async () => ({ stopped: true, workerWasRunning: true }) as never,
      });
      const { calls, launch } = launcher();
      restartStoppedWorker(summary, launch);
      restartStoppedWorker(summary, launch);
      expect(calls).toHaveLength(1);
      expect(calls[0].args.at(-1)).toBe('start');
      expect(calls[0].options).toMatchObject({ detached: true, stdio: 'ignore' });
      expect(said.mock.calls.flat().join('\n')).toContain('MemIndex is starting again');
    } finally {
      said.mockRestore();
    }
  });

  it('counts the worker as stopped when another program took its port', async () => {
    const summary = createInstallSummary();
    await requireWorkerStopped(38701, 'pre-overwrite', summary, {
      stopWorker: async () => ({ stopped: false, workerWasRunning: true, blocker: { kind: 'port-rebound' } }) as never,
      readOwnedWorker: () => null,
    });
    expect(summary.workerStopped).toBe(true);
  });

  it('starts nothing when no worker was running before', async () => {
    const summary = createInstallSummary();
    await requireWorkerStopped(38701, 'pre-overwrite', summary, {
      stopWorker: async () => ({ stopped: true, workerWasRunning: false }) as never,
    });
    const { calls, launch } = launcher();
    restartStoppedWorker(summary, launch);
    expect(calls).toHaveLength(0);
  });
});
