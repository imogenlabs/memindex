import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'events';
import type { Application, Request, Response } from 'express';
import { SSEBroadcaster } from '../../../../src/services/worker/SSEBroadcaster.js';
import { ViewerRoutes } from '../../../../src/services/worker/http/routes/ViewerRoutes.js';
import type { DatabaseManager } from '../../../../src/services/worker/DatabaseManager.js';
import type { SessionManager } from '../../../../src/services/worker/SessionManager.js';

function harness() {
  const broadcaster = new SSEBroadcaster();
  let stream!: (req: Request, res: Response) => void;
  const catalog = { projects: ['project'], sources: ['claude-code'], projectsBySource: {} };
  const state = { queueDepth: 0 };
  const routes = new ViewerRoutes(broadcaster, {
    getSessionStore: () => ({ getProjectCatalog: () => catalog }),
  } as unknown as DatabaseManager, {
    getTotalQueueDepth: () => state.queueDepth,
    isAnySessionProcessing: async () => state.queueDepth > 0,
    getTotalActiveWork: async () => state.queueDepth,
  } as unknown as SessionManager);
  routes.setupRoutes({
    use() {},
    get(route: string, handler: (req: Request, res: Response) => void) {
      if (route === '/stream') stream = handler;
    },
  } as unknown as Application);
  return {
    broadcaster,
    state,
    connect() {
      const res = new EventEmitter() as EventEmitter & {
        frames: Array<{ type: string; queueDepth?: number; isProcessing?: boolean }>;
        setHeader(): void;
        write(chunk: string): boolean;
        end(): void;
        destroy(): void;
      };
      res.frames = [];
      res.setHeader = () => {};
      res.write = (chunk: string) => {
        if (chunk.startsWith('data: ')) res.frames.push(JSON.parse(chunk.slice(6)));
        return true;
      };
      res.end = () => {};
      res.destroy = () => { res.emit('close'); };
      stream({ headers: {}, method: 'GET', path: '/stream' } as Request, res as unknown as Response);
      return res;
    },
    close() {},
  };
}

const settled = () => new Promise<void>(resolve => setImmediate(resolve));

describe('viewer connection snapshots', () => {
  it('sends the initial depth synchronously before subsequent live updates', async () => {
    const h = harness();
    try {
      h.state.queueDepth = 3;
      const first = h.connect();
      expect(first.frames.at(-1)).toMatchObject({ type: 'processing_status', queueDepth: 3, isProcessing: true });
      h.state.queueDepth = 0;
      h.broadcaster.broadcast({ type: 'processing_status', isProcessing: false, queueDepth: 0 });
      await settled();
      expect(first.frames.at(-1)?.queueDepth).toBe(0);
      expect(first.frames.map(frame => frame.type)).toEqual(['connected', 'initial_load', 'processing_status', 'processing_status']);
      first.destroy();
      h.broadcaster.broadcast({ type: 'processing_status', isProcessing: true, queueDepth: 9 });
      expect(first.frames.at(-1)?.queueDepth).toBe(0);
    } finally { h.close(); }
  });
});
