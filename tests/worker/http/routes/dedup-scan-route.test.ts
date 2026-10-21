import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DedupRoutes } from '../../../../src/services/worker/http/routes/DedupRoutes.js';
import { computeTitleNormKey } from '../../../../src/services/sqlite/dedup-store.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';

let root: string;
let store: SessionStore;
let server: Server;
let endpoint: string;
let previousEnv: Record<string, string | undefined>;
const env = {
  MEMINDEX_DEDUP_ENABLED: 'false', MEMINDEX_DEDUP_COSINE_THRESHOLD: '0.8',
  MEMINDEX_DEDUP_IDF_VETO_DF: '10', MEMINDEX_DEDUP_MIN_SHARED_TOKENS: '2',
};

beforeEach(async () => {
  previousEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  root = mkdtempSync(join(process.cwd(), '.amem140-dedup-route-'));
  store = new SessionStore(join(root, 'memory.db'));
  const session = store.createSDKSession('scan-content', 'scan-project', 'seed pre-dedup history');
  store.updateMemorySessionId(session, 'scan-memory');
  let timestamp = Date.now();
  for (const title of ['build the worker service module', 'worker build the service module', 'unrelated storage decision']) {
    store.storeObservation('scan-memory', 'scan-project', {
      type: 'discovery', title, subtitle: null, narrative: `Recorded: ${title}`,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, timestamp++);
  }
  // Legacy observations predate title keys; seed that persisted state explicitly.
  store.db.run('UPDATE observations SET title_norm_key = NULL');
  const app = express();
  new DedupRoutes({ getSessionStore: () => store } as any).setupRoutes(app);
  server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  store?.close();
  if (root) removeTree(root, process.cwd());
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

const count = (table: string) => (store.db.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;

describe('POST /api/dedup/scan', () => {
  it('backfills persisted legacy rows, creates review candidates, and stays idempotent', async () => {
    expect(count('token_df')).toBe(0);
    expect(count('observation_dedup_candidates')).toBe(0);
    expect(store.db.query('SELECT title_norm_key FROM observations').all()).toEqual([
      { title_norm_key: null }, { title_norm_key: null }, { title_norm_key: null },
    ]);
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const response = await fetch(`${endpoint}/api/dedup/scan`, { method: 'POST' });
    expect(response.status).toBe(200);
    const body = await response.json() as { scanned: Array<{ project: string; docs: number; candidates: number }> };
    expect(body.scanned).toHaveLength(1);
    expect(body.scanned[0]).toMatchObject({ project: 'scan-project', docs: 3 });
    expect(body.scanned[0].candidates).toBeGreaterThanOrEqual(1);
    expect(count('observations')).toBe(3);
    expect(count('token_df')).toBeGreaterThan(0);
    expect(store.db.query('SELECT doc_count FROM dedup_meta WHERE project = ?').get('scan-project')).toEqual({ doc_count: 3 });
    for (const row of store.db.query('SELECT title, title_norm_key FROM observations').all() as { title: string; title_norm_key: string }[]) {
      expect(row.title_norm_key).toBe(computeTitleNormKey('scan-project', 'claude', row.title));
    }
    const candidates = store.listDedupCandidates('scan-project');
    expect(candidates.length).toBe(body.scanned[0].candidates);
    expect(candidates[0]).toMatchObject({ method: 'idf_cosine', status: 'pending' });
    const before = store.db.query('SELECT * FROM observation_dedup_candidates ORDER BY id').all();
    const again = await fetch(`${endpoint}/api/dedup/scan`, { method: 'POST' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ scanned: [{ project: 'scan-project', docs: 3, candidates: 0 }] });
    expect(store.db.query('SELECT * FROM observation_dedup_candidates ORDER BY id').all()).toEqual(before);
  });

  it('rejects a disabled scan and leaves observations and the IDF model untouched', async () => {
    const before = store.db.query('SELECT * FROM observations').all();
    const response = await fetch(`${endpoint}/api/dedup/scan`, { method: 'POST' });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'dedup_disabled', message: 'Set MEMINDEX_DEDUP_ENABLED=true before running a dedup scan.',
    });
    expect(store.db.query('SELECT * FROM observations').all()).toEqual(before);
    expect(count('token_df')).toBe(0);
    expect(count('observation_dedup_candidates')).toBe(0);
  });
});
