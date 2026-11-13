import { expect, it, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import { Server } from '../../src/services/server/Server.js';

it('counts only finished responses as liveness progress', () => {
  const server = new Server({
    getInitializationComplete: () => true, getMcpReady: () => true,
    onShutdown: mock(async () => {}), onRestart: mock(async () => {}),
    workerPath: '/test/worker.cjs',
    getAiStatus: () => ({ provider: 'disabled', authMethod: 'none', lastInteraction: null }),
  });
  const first = new EventEmitter();
  (server as any).trackRequestActivity(first);
  expect((server as any).getLastResponseFinishedAt?.() ?? null).toBeNull();
  first.emit('close');
  expect((server as any).getLastResponseFinishedAt?.() ?? null).toBeNull();
  const second = new EventEmitter();
  (server as any).trackRequestActivity(second);
  const before = Date.now();
  second.emit('finish');
  expect((server as any).getLastResponseFinishedAt?.() ?? null).toBeGreaterThanOrEqual(before);
  expect(server.getInFlightRequestCount()).toBe(0);
});
