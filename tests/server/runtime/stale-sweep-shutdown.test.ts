// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'bun:test';
import { setImmediate } from 'node:timers/promises';
import { ActiveServerGenerationWorkerManager } from '../../../src/server/runtime/ActiveServerGenerationWorkerManager.js';
import { ServerService } from '../../../src/server/runtime/ServerService.js';
import type { ServerServiceGraph } from '../../../src/server/runtime/types.js';

it('drains stale reclaim before closing storage, including repeated close calls', async () => {
  let release!: () => void;
  let announce!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { announce = resolve; });
  const steps: string[] = [];
  const pool = { async query() {
    announce();
    await blocked;
    steps.push('reclaim-finished');
    return { rows: [] };
  }, async end() { steps.push('pool-closed'); } };
  const lane = { observe() {}, getLockDurationMs: () => 300_000 };
  const queues = { start() {}, getQueue: () => lane, async close() { steps.push('queues-closed'); } };
  const manager = new ActiveServerGenerationWorkerManager({ pool: pool as never, queueManager: queues as never });
  const service = new ServerService({ persistRuntimeState: false, port: 0, graph: {
    runtime: 'server-beta', authMode: 'api-key', postgres: { pool, bootstrap: { initialized: true } },
    queueManager: queues, generationWorkerManager: manager,
  } as unknown as ServerServiceGraph });
  manager.start();
  await started;
  let closed = false;
  const stopping = service.stop().then(() => { closed = true; });
  const repeated = manager.close();
  await setImmediate();
  const closedBeforeDrain = closed;
  release();
  await Promise.all([stopping, repeated]);
  expect(closedBeforeDrain).toBe(false);
  expect(steps.indexOf('reclaim-finished')).toBeLessThan(steps.indexOf('pool-closed'));
  await manager.close();
});

it('drains queued outbox reconciliation before closing storage', async () => {
  let release!: () => void;
  let announce!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { announce = resolve; });
  const steps: string[] = [];
  const pool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes('pg_try_advisory_xact_lock')) {
            announce();
            await blocked;
            steps.push('reconcile-finished');
            return { rows: [{ got: true }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
    async end() { steps.push('pool-closed'); },
  };
  const lane = { observe() {}, getLockDurationMs: () => 300_000 };
  const queues = { start() {}, getQueue: () => lane, async close() {} };
  const manager = new ActiveServerGenerationWorkerManager({ pool: pool as never, queueManager: queues as never });
  const service = new ServerService({ persistRuntimeState: false, port: 0, graph: {
    runtime: 'server-beta', authMode: 'api-key', postgres: { pool, bootstrap: { initialized: true } },
    queueManager: queues, generationWorkerManager: manager,
  } as unknown as ServerServiceGraph });
  manager.start();
  await started;
  const stopping = service.stop();
  const repeated = manager.close();
  await setImmediate();
  const closedBeforeDrain = steps.includes('pool-closed');
  release();
  await Promise.all([stopping, repeated]);
  expect(closedBeforeDrain).toBe(false);
  expect(steps.indexOf('reconcile-finished')).toBeGreaterThanOrEqual(0);
  expect(steps.indexOf('reconcile-finished')).toBeLessThan(steps.indexOf('pool-closed'));
});
