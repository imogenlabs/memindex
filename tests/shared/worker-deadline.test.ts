import { expect, test, spyOn } from 'bun:test';
import { executeWithWorkerFallback, isWorkerFallback } from '../../src/shared/worker-utils.js';

test('an exhausted shared hook deadline skips worker startup and requests', async () => {
  let requests = 0;
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => { requests++; throw new Error('must not contact worker'); });
  try {
    const result = await executeWithWorkerFallback('/api/context/inject', 'GET', undefined, {
      timeoutMs: 1000, workerStartupTimeoutMs: 1000, deadlineEpochMs: Date.now() - 1,
    });
    expect(isWorkerFallback(result)).toBe(true);
    expect(result).toMatchObject({ reason: 'worker_budget_exhausted' });
    expect(requests).toBe(0);
  } finally { fetch.mockRestore(); }
});
