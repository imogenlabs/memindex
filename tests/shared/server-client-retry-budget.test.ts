import { expect, test, spyOn } from 'bun:test';
import * as worker from '../../src/shared/worker-utils.js';
import { ServerClient } from '../../src/services/hooks/server-client.js';

for (const elapsed of [80, 150]) test(`branch compatibility retry spends only the original request budget (first request ${elapsed}ms)`, async () => {
  let now = 1000;
  const time = spyOn(Date, 'now').mockImplementation(() => now);
  const budgets: number[] = [];
  const transport = spyOn(worker, 'fetchWithTimeout').mockImplementation(async (_url, _init, timeout) => {
    budgets.push(timeout!);
    if (budgets.length === 1) { now += elapsed; return new Response('Unrecognized key branch', { status: 400 }); }
    throw Object.assign(new Error('fixture timeout'), { name: 'TimeoutError' });
  });
  try {
    const client = new ServerClient({ serverBaseUrl: 'http://fixture.invalid', apiKey: 'fixture-key' });
    await expect(client.recordEvent({ projectId: 'fixture', sourceType: 'hook', eventType: 'tool_use', occurredAtEpoch: 1000, branch: 'feature', payload: {} }, { timeoutMs: 120 })).rejects.toMatchObject({ kind: 'timeout' });
    expect(budgets).toEqual(elapsed === 80 ? [120, 40] : [120]);
  } finally { transport.mockRestore(); time.mockRestore(); }
});
