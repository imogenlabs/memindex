import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import { join } from 'path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { buildOldPluginDatabase, makeTempDir, removeTempDir } from '../../../import/fixtures.js';

// AMEM-70: GET /api/export, which the viewer's Export button downloads.
// A fixture database in a temp folder, served by the real route.

let root: string;
let store: SessionStore;
let server: Server;
let base: string;

beforeEach(async () => {
  root = makeTempDir('memindex-export-route-');
  store = new SessionStore(buildOldPluginDatabase(join(root, 'memindex'), 66));
  const routes = new DataRoutes(
    {} as any,
    { getSessionStore: () => store, getChromaSync: () => null } as any,
    {} as any,
    {} as any,
    {} as any,
    Date.now(),
  );
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  store.close();
  removeTempDir(root);
});

function linesOf(text: string): Array<{ kind?: string; counts?: Record<string, number>; project?: string | null }> {
  return text.split('\n').filter(line => line !== '').map(line => JSON.parse(line));
}

describe('GET /api/export', () => {
  it('streams every row as a download, the header counting them', async () => {
    const response = await fetch(`${base}/api/export`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="memindex-export-all-\d{4}-\d{2}-\d{2}\.memindex\.jsonl"$/);
    expect(JSON.parse(response.headers.get('x-memindex-export-counts')!)).toEqual({ sessions: 3, prompts: 2, observations: 3, summaries: 1 });
    const [header, ...rows] = linesOf(await response.text());
    expect(header).toMatchObject({ format: 'memindex-export', version: 1, project: null, counts: { sessions: 3, prompts: 2, observations: 3, summaries: 1 } });
    const tally = (kind: string) => rows.filter(row => row.kind === kind).length;
    expect([tally('session'), tally('prompt'), tally('observation'), tally('summary')]).toEqual([3, 2, 3, 1]);
  });

  it('exports the project chosen in the viewer', async () => {
    const response = await fetch(`${base}/api/export?project=alpha`);
    expect(response.headers.get('content-disposition')).toContain('memindex-export-alpha-');
    const [header] = linesOf(await response.text());
    expect(header).toMatchObject({ project: 'alpha', counts: { sessions: 1, prompts: 1, observations: 1, summaries: 1 } });
  });

  it('does not hold up the worker\'s own writes while it reads', async () => {
    const response = await fetch(`${base}/api/export`);
    store.db.run(`UPDATE sdk_sessions SET custom_title = 'renamed' WHERE content_session_id = 'content-a'`);
    expect((await response.text()).length).toBeGreaterThan(0);
    expect(store.db.query(`SELECT custom_title FROM sdk_sessions WHERE content_session_id = 'content-a'`).get())
      .toEqual({ custom_title: 'renamed' });
  });
});
