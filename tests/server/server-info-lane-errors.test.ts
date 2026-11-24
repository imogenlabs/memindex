import { afterEach, describe, expect, it } from 'bun:test';
import { ServerService } from '../../src/server/runtime/ServerService.js';
import { ActiveServerQueueManager } from '../../src/server/runtime/ActiveServerQueueManager.js';
import { DisabledServerGenerationWorkerManager, type ServerServiceGraph } from '../../src/server/runtime/types.js';
import type { ServerJobQueue } from '../../src/server/jobs/ServerJobQueue.js';
import type { ServerGenerationJobKind, ServerGenerationJobPayload } from '../../src/server/jobs/types.js';

const failingCounts = 'connect ECONNREFUSED 10.9.8.7:6379';

function createGraph(): ServerServiceGraph {
  const makeQueue = (name: string, failCounts: boolean) => ({
    name,
    add: async () => {},
    remove: async () => {},
    getJob: async () => null,
    getCounts: failCounts
      ? async () => { throw new Error(failingCounts); }
      : async () => ({ waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 }),
    getLifecycleCounters: () => ({ stalled: 0 }),
    start: () => {},
    isStarted: () => false,
    close: async () => {},
  }) as unknown as ServerJobQueue<ServerGenerationJobPayload>;
  const queues = new Map<ServerGenerationJobKind, ServerJobQueue<ServerGenerationJobPayload>>([
    ['event', makeQueue('test-event', true)],
    ['summary', makeQueue('test-summary', false)],
  ]);
  return {
    runtime: 'server-beta',
    postgres: {
      pool: {
        end: async () => {},
        query: async () => { throw new Error('stub pool: query not supported in this test'); },
      } as ServerServiceGraph['postgres']['pool'],
      bootstrap: { initialized: true, schemaVersion: 1, appliedAt: new Date(0).toISOString() },
    },
    authMode: 'local-dev',
    queueManager: new ActiveServerQueueManager({
      engine: 'bullmq', mode: 'managed', url: null,
      host: '127.0.0.1', port: 6379, prefix: 'memindex-test',
      connection: { host: '127.0.0.1', port: 6379, lazyConnect: true },
    }, queues),
    generationWorkerManager: new DisabledServerGenerationWorkerManager('test'),
  };
}

describe('server queue lane failure visibility', () => {
  let service: ServerService | undefined;
  afterEach(async () => { await service?.stop(); });

  async function start(): Promise<string> {
    service = new ServerService({ graph: createGraph(), port: 0, host: '127.0.0.1', persistRuntimeState: false });
    await service.start();
    return `http://127.0.0.1:${service.getRuntimeState().port}`;
  }

  it('leaves the raw lane failure reason out of the sign-in-free info lanes', async () => {
    const base = await start();
    const info = await fetch(`${base}/v1/info`);
    expect(info.status).toBe(200);
    const body = await info.json();
    expect(body.boundaries.queueManager.status).toBe('active');
    expect(body.queueLanes).toHaveLength(2);
    const failedLane = body.queueLanes.find((lane: { kind: string }) => lane.kind === 'event');
    expect(failedLane.unavailable).toBe(true);
    expect(failedLane.unavailableReason).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED');
  });

  it('keeps the lane failure reason on the loopback-only doctor route', async () => {
    const base = await start();
    const response = await fetch(`${base}/api/admin/doctor`);
    expect(response.status).toBe(200);
    const doctor = await response.json();
    const failedLane = doctor.health.queue.lanes.find((lane: { kind: string }) => lane.kind === 'event');
    expect(failedLane.unavailable).toBe(true);
    expect(failedLane.unavailableReason).toBe(failingCounts);
  });

  it('keeps the lane failure reason out of the public health route', async () => {
    const base = await start();
    const response = await fetch(`${base}/api/health`);
    expect(response.status).toBe(200);
    const health = await response.json();
    const failedLane = health.queue.lanes.find((lane: { kind: string }) => lane.kind === 'event');
    expect(failedLane.unavailable).toBe(true);
    expect(failedLane.unavailableReason).toBeUndefined();
    expect(JSON.stringify(health)).not.toContain('ECONNREFUSED');
  });
});
