import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { Request, Response } from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';

describe('DataRoutes memory delete APIs', () => {
  let db: Database;
  let store: SessionStore;
  let handlers: Map<string, (req: Request, res: Response) => void>;
  let broadcasts: Array<Record<string, unknown>>;

  beforeEach(() => {
    db = new Database(':memory:');
    store = new SessionStore(db);
    db.prepare(`
      INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
      VALUES ('content-delete', 'memory-delete', 'project-delete',
              '2026-07-20T00:00:00.000Z', 1752969600000, 'completed')
    `).run();
    db.prepare(`
      INSERT INTO observations
        (memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES ('memory-delete', 'project-delete', 'discovery', 'delete me',
              '2026-07-20T00:00:00.000Z', 1752969600000)
    `).run();
    db.prepare(`
      INSERT INTO session_summaries
        (memory_session_id, project, request, created_at, created_at_epoch)
      VALUES ('memory-delete', 'project-delete', 'delete summary',
              '2026-07-20T00:00:00.000Z', 1752969600000)
    `).run();
    db.prepare(`
      INSERT INTO user_prompts
        (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (1, 'content-delete', 1, 'delete prompt',
              '2026-07-20T00:00:00.000Z', 1752969600000)
    `).run();

    broadcasts = [];
    const routes = new DataRoutes(
      {} as any,
      { getSessionStore: () => store, getCloudSync: () => null, getChromaSync: () => null } as any,
      {} as any,
      { broadcast: (event: Record<string, unknown>) => { broadcasts.push(event); } } as any,
      {} as any,
      Date.now(),
    );
    handlers = new Map();
    routes.setupRoutes({
      get: mock(() => {}),
      post: mock(() => {}),
      delete: mock((path: string, handler: (req: Request, res: Response) => void) => {
        handlers.set(path, handler);
      }),
    } as any);
  });

  afterEach(() => {
    db.close();
  });

  it('deletes observations, summaries, and prompts through registered production routes', () => {
    const cases = [
      ['/api/observation/:id', 'observation', 'observations'],
      ['/api/summary/:id', 'summary', 'session_summaries'],
      ['/api/prompt/:id', 'prompt', 'user_prompts'],
    ] as const;

    for (const [path, kind, table] of cases) {
      let status = 200;
      let responseBody: any;
      const response = {
        status(code: number) { status = code; return this; },
        json(value: unknown) { responseBody = value; return this; },
      } as unknown as Response;
      handlers.get(path)!({ params: { id: '1' }, path } as unknown as Request, response);

      expect(status).toBe(200);
      expect(responseBody).toMatchObject({ success: true, id: '1', kind });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }

    expect(broadcasts).toEqual([
      { type: 'item_deleted', itemType: 'observation', id: 1 },
      { type: 'item_deleted', itemType: 'summary', id: 1 },
      { type: 'item_deleted', itemType: 'prompt', id: 1 },
    ]);
  });

  it('does not delete a memory that was copied from another device', () => {
    db.prepare("UPDATE observations SET origin_device_id = 'other-device' WHERE id = 1").run();
    let status = 200;
    const response = {
      status(code: number) { status = code; return this; },
      json() { return this; },
    } as unknown as Response;
    handlers.get('/api/observation/:id')!({ params: { id: '1' }, path: '/api/observation/:id' } as unknown as Request, response);
    expect(status).toBe(404);
    expect(db.prepare('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 1 });
  });

  it('broadcasts nothing for invalid or missing rows', () => {
    const call = (path: string, id: string) => {
      let status = 200;
      const response = {
        status(code: number) { status = code; return this; },
        json() { return this; },
      } as unknown as Response;
      handlers.get(path)!({ params: { id }, path } as unknown as Request, response);
      return status;
    };

    expect(call('/api/observation/:id', '01')).toBe(400);
    expect(call('/api/observation/:id', '18446744073709551616')).toBe(400);
    expect(call('/api/summary/:id', '999')).toBe(404);
    expect(broadcasts).toEqual([]);
  });
});
