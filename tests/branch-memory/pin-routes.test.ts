import { afterEach, describe, expect, it } from 'bun:test';
import type { Request, Response } from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { PinRoutes } from '../../src/services/worker/http/routes/PinRoutes.js';
import { onContextInvalidation } from '../../src/shared/context-invalidation.js';

type Handler = (req: Request, res: Response, next: () => void) => void | Promise<void>;
let store: SessionStore | null = null;
afterEach(() => {
  store?.close();
  store = null;
});

function routes() {
  store = new SessionStore(':memory:');
  const handlers = new Map<string, Handler[]>();
  const register = (method: string) => (path: string, ...chain: Handler[]) => { handlers.set(`${method} ${path}`, chain); };
  new PinRoutes({ getSessionStore: () => store } as never).setupRoutes({
    post: register('POST'), get: register('GET'), delete: register('DELETE'),
  } as never);
  return async (key: string, input: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> }) => {
    let status = 200;
    let payload: any;
    const res = {
      status(code: number) { status = code; return res; },
      json(value: unknown) { payload = value; return res; },
    } as unknown as Response;
    const chain = handlers.get(key)!;
    const req = { body: input.body ?? {}, params: input.params ?? {}, query: input.query ?? {}, path: key } as unknown as Request;
    let index = 0;
    const next = async (): Promise<void> => {
      const handler = chain[index++];
      if (handler) await handler(req, res, next);
    };
    await next();
    await new Promise(resolve => setTimeout(resolve, 0));
    return { status, payload };
  };
}

function seedNote(): number {
  const open = store!;
  const session = open.createSDKSession('content-1', 'shop', 'prompt');
  open.ensureMemorySessionIdRegistered(session, 'memory-1');
  return open.storeObservation('memory-1', 'shop', {
    type: 'decision', title: 'Use idempotency keys', subtitle: null, facts: [], narrative: 'n', concepts: [], files_read: [], files_modified: [],
  }, 1, 0, 1_000).id;
}

describe('pin routes', () => {
  it('pin, list and unpin a note, telling the session-start cache each time', async () => {
    const call = routes();
    const id = seedNote();
    const invalidated: string[] = [];
    const stop = onContextInvalidation(event => invalidated.push(event.reason));

    const pinned = await call('POST /api/pins', { body: { observationId: id, branch: 'feature/payment', why: 'keep it' } });
    expect(pinned.payload).toMatchObject({ success: true, created: true, pin: { observationId: id, branch: 'feature/payment', why: 'keep it' } });

    const listed = await call('GET /api/pins', { query: { project: 'shop', branch: 'feature/payment' } });
    expect(listed.payload.pins.map((pin: { observationId: number }) => pin.observationId)).toEqual([id]);
    const elsewhere = await call('GET /api/pins', { query: { project: 'shop', branch: 'main' } });
    expect(elsewhere.payload.pins).toEqual([]);

    const removed = await call('DELETE /api/pins/:observationId', { params: { observationId: String(id) }, query: { branch: 'feature/payment' } });
    expect(removed.payload).toEqual({ success: true, removed: 1 });
    expect(invalidated).toEqual(['pin changed', 'pin changed']);
    stop();
  });

  it('removes pins only when told what to remove: a blank branch or no target is a 400 and deletes nothing', async () => {
    const call = routes();
    const id = seedNote();
    await call('POST /api/pins', { body: { observationId: id, branch: null } });
    await call('POST /api/pins', { body: { observationId: id, branch: 'feature/payment' } });
    const params = { observationId: String(id) };
    const count = () => (store!.db.query('SELECT COUNT(*) AS n FROM memory_pins').get() as { n: number }).n;

    expect((await call('DELETE /api/pins/:observationId', { params, query: {} })).status).toBe(400);
    expect((await call('DELETE /api/pins/:observationId', { params, query: { branch: '' } })).status).toBe(400);
    expect((await call('DELETE /api/pins/:observationId', { params, query: { branch: '   ' } })).status).toBe(400);
    expect((await call('DELETE /api/pins/:observationId', { params, query: { branch: 'a', all: 'true' } })).status).toBe(400);
    expect(count()).toBe(2);

    expect((await call('DELETE /api/pins/:observationId', { params, query: { projectWide: 'true' } })).payload).toEqual({ success: true, removed: 1 });
    expect(count()).toBe(1);
    expect((await call('DELETE /api/pins/:observationId', { params, query: { all: 'true' } })).payload).toEqual({ success: true, removed: 1 });
    expect(count()).toBe(0);
  });

  it('puts promoted pins back through the unpromote route', async () => {
    const call = routes();
    const id = seedNote();
    await call('POST /api/pins', { body: { observationId: id, branch: 'feature/payment' } });
    store!.db.run("UPDATE memory_pins SET original_branch = branch, branch = NULL");
    const restored = await call('POST /api/pins/unpromote', { body: { projects: ['shop'], branch: 'feature/payment' } });
    expect(restored.payload).toEqual({ success: true, restored: 1 });
    expect(store!.db.query('SELECT branch FROM memory_pins').get()).toEqual({ branch: 'feature/payment' });
  });

  it('answers 404 for a note that does not exist and 400 for a reason that is too long', async () => {
    const call = routes();
    const id = seedNote();
    expect((await call('POST /api/pins', { body: { observationId: 99999 } })).status).toBe(404);
    expect((await call('POST /api/pins', { body: { observationId: id, why: 'x'.repeat(201) } })).status).toBe(400);
    expect((await call('GET /api/pins', {})).status).toBe(400);
  });

  it('runs the backfill on request', async () => {
    const call = routes();
    seedNote();
    const result = await call('POST /api/branches/backfill', {});
    expect(result.payload).toMatchObject({ success: true, tagged: 0 });
  });
});
