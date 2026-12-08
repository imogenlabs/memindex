import { afterEach, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { onContextInvalidation } from '../../../../src/shared/context-invalidation.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'move-route-review-'));
  cleanups.push(() => removeTree(root, tmpdir()));
  const old = process.env.MEMINDEX_DATA_DIR;
  process.env.MEMINDEX_DATA_DIR = root;
  cleanups.push(() => { if (old === undefined) delete process.env.MEMINDEX_DATA_DIR; else process.env.MEMINDEX_DATA_DIR = old; });
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'false' }));
  const store = new SessionStore(join(root, 'memindex.db'));
  cleanups.push(() => store.close());
  const id = store.createSDKSession('content', 'a', 'hello');
  store.ensureMemorySessionIdRegistered(id, 'memory');
  let notifications = 0;
  const invalidations: string[] = [];
  cleanups.push(onContextInvalidation(event => invalidations.push(event.reason)));
  let active = false;
  const routes = new DataRoutes({} as any, {
    getSessionStore: () => store,
    getCloudSync: () => ({ notify: () => { notifications++; } }),
  } as any, { getSession: (sessionId: number) => active && sessionId === id ? {} : undefined } as any,
  {} as any, {} as any, 0);
  function post(body: Record<string, unknown>) {
    return new Promise<{ status: number; body: any }>(resolve => {
      let status = 200;
      const res = { headersSent: false, status(code: number) { status = code; return this; },
        json(value: unknown) { resolve({ status, body: value }); } };
      (routes as any).handleProjectMoveSessions({ body, headers: {}, get: () => undefined }, res);
    });
  }
  return { post, store, invalidations, notifications: () => notifications, active: () => { active = true; } };
}

it('keeps caches and cloud sync untouched for an implicit preview', async () => {
  const f = fixture();
  const result = await f.post({ from: 'a', to: 'b', sessionIds: ['memory'] });
  expect(result.status).toBe(200);
  expect(result.body.dryRun).toBe(true);
  expect(result.body.totals.sessionsMoved).toBe(1);
  expect(f.invalidations).toEqual([]);
  expect(f.notifications()).toBe(0);
});

it('invalidates context and wakes cloud sync only after a committed move', async () => {
  const f = fixture();
  expect((await f.post({ from: 'a', to: 'b', sessionIds: ['memory'], dryRun: false })).status).toBe(200);
  expect(f.invalidations).toEqual(['project-session-move']);
  expect(f.notifications()).toBe(1);
  await f.post({ from: 'a', to: 'b', sessionIds: ['memory'], dryRun: false });
  expect(f.invalidations).toHaveLength(1);
  expect(f.notifications()).toBe(1);
});

it('refuses to move a selected active session before any project writes', async () => {
  const f = fixture();
  f.active();
  const result = await f.post({ from: 'a', to: 'b', sessionIds: ['memory'], dryRun: false });
  expect(result.status).toBe(409);
  expect(result.body.error).toContain('active');
  expect(f.store.db.query('SELECT project FROM sdk_sessions').all()).toEqual([{ project: 'a' }]);
  expect(f.notifications()).toBe(0);
  expect(f.invalidations).toEqual([]);
});
