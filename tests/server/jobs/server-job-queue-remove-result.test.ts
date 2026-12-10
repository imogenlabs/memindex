import { describe, expect, it } from 'bun:test';
import type { QueueOptions } from 'bullmq';
import { ServerJobQueue } from '../../../src/server/jobs/ServerJobQueue.js';
import type { RedisQueueConfig } from '../../../src/server/queue/redis-config.js';

const fakeConfig: RedisQueueConfig = {
  engine: 'bullmq',
  mode: 'managed',
  url: 'redis://test/0',
  host: 'test',
  port: 6379,
  prefix: 'memindex-test',
  connection: { host: 'test', port: 6379, lazyConnect: true },
};

describe('ServerJobQueue.remove return value', () => {
  it('returns false when BullMQ keeps a locked job (remove resolves to 0) and true when removed', async () => {
    const outcomes: Record<string, number> = {
      'locked-job': 0,
      'removed-job': 1,
    };
    const queue = new ServerJobQueue({
      lane: 'event',
      config: fakeConfig,
      queueFactory: ((_name: string, _options: QueueOptions) => ({
        add: async () => { throw new Error('unused'); },
        getJob: async () => null,
        getJobCounts: async () => ({ waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 }),
        remove: async (id: string) => outcomes[id] ?? 0,
        close: async () => {},
      })) as any,
    });

    expect(await queue.remove('locked-job')).toBe(false);
    expect(await queue.remove('removed-job')).toBe(true);
  });
});
