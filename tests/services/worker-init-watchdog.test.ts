import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { WorkerService } from '../../src/services/worker-service.js';
import { logger } from '../../src/utils/logger.js';

// The init watchdog (#6908): one warn a minute while background init has not
// settled, naming the boot phase and the elapsed time, so a wedged init leaves
// a diagnosable log instead of a worker that serves /health and /api/ready
// pings forever while every /api route answers the gate's 503. Diagnostics
// only: the watchdog never fails or restarts the worker.

let warns: ReturnType<typeof spyOn>;

beforeEach(() => {
  warns = spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  mock.restore();
});

describe('Background init watchdog', () => {
  it('warns with the boot phase while init runs, and stops on its own once init settles', async () => {
    const worker: any = new WorkerService();
    worker.startInitWatchdog(10);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(warns).toHaveBeenCalled();
    expect(warns.mock.calls[0][0]).toBe('WORKER');
    expect(warns.mock.calls[0][1]).toBe('Background initialization still running');
    expect(warns.mock.calls[0][2]).toMatchObject({ phase: 'starting' });
    expect(warns.mock.calls.at(-1)[2].elapsedMs).toBeGreaterThan(0);

    // Shutdown (and initializeBackground's finally via stopInitWatchdog) ends
    // the warnings and clears the timer.
    worker.isShuttingDown = true;
    const warnsAtShutdown = warns.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(warns.mock.calls.length).toBe(warnsAtShutdown);
    expect(worker.initWatchdogTimer).toBeNull();
  });

  it('keeps warning after initializationCompleteFlag flips until stopInitWatchdog settles it', async () => {
    const worker: any = new WorkerService();
    worker.initializationCompleteFlag = true;
    worker.startInitWatchdog(10);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(warns).toHaveBeenCalled();
    expect(worker.initWatchdogTimer).not.toBeNull();
    worker.stopInitWatchdog();
    expect(worker.initWatchdogTimer).toBeNull();
  });

  it('restarts cleanly: a second start replaces the first timer instead of doubling the warnings', () => {
    const worker: any = new WorkerService();
    const callbacks = new Map<number, () => void>();
    let nextId = 1;
    const setIntervalSpy = spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
      const id = nextId++;
      callbacks.set(id, fn);
      return id as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    const clearIntervalSpy = spyOn(globalThis, 'clearInterval').mockImplementation(((id: unknown) => {
      callbacks.delete(id as number);
    }) as typeof clearInterval);

    worker.startInitWatchdog(10);
    worker.startInitWatchdog(10);

    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(callbacks.size).toBe(1);

    for (const cb of callbacks.values()) cb();
    for (const cb of callbacks.values()) cb();
    expect(warns).toHaveBeenCalledTimes(2);

    worker.stopInitWatchdog();
    expect(callbacks.size).toBe(0);
    expect(worker.initWatchdogTimer).toBeNull();
  });
});
