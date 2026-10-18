import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../src/services/worker/http/routes/DataRoutes.js';
import { ChromaSync } from '../../src/services/sync/ChromaSync.js';
import { ChromaSyncState } from '../../src/services/sync/ChromaSyncState.js';
import { runExistingMemoryImportCommand } from '../../src/services/import/memory-import.js';
import { ImportSourceError } from '../../src/services/import/import-payload.js';
import { withWorkerAuth } from '../../src/shared/worker-auth.js';
import { buildOldPluginDatabase, fingerprintDir, makeTempDir, removeTempDir } from './fixtures.js';

let root: string;
let sourceDir: string;

beforeEach(() => {
  root = makeTempDir('memindex-import-command-test-');
  sourceDir = join(root, 'old-plugin');
  buildOldPluginDatabase(sourceDir, 66);
  mkdirSync(join(root, 'memindex'));
});

afterEach(() => {
  removeTempDir(root);
});

describe('POST /api/memory/import-existing (the worker runs the import)', () => {
  let store: SessionStore;
  let server: Server;
  let baseUrl: string;
  let backfill: ReturnType<typeof spyOn>;
  let markPending: ReturnType<typeof spyOn>;

  beforeEach(async () => {
    store = new SessionStore(join(root, 'memindex', 'memindex.db'));
    backfill = spyOn(ChromaSync, 'backfillAllProjects').mockImplementation(async () => true);
    markPending = spyOn(ChromaSyncState, 'markPending').mockImplementation(() => {});
    const app = express();
    app.use(express.json());
    const routes = new DataRoutes(
      {} as any,
      { getSessionStore: () => store, getChromaSync: () => ({}) } as any,
      {} as any, {} as any, {} as any, Date.now(),
    );
    routes.setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    backfill.mockRestore();
    markPending.mockRestore();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
  });

  const post = (body: unknown) => fetch(`${baseUrl}/api/memory/import-existing`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  it('imports and starts the search index catching up; a dry run does neither', async () => {
    const preview = await post({ from: sourceDir, dryRun: true });
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as any).observations.imported).toBe(3);
    expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 0 });
    expect(backfill).not.toHaveBeenCalled();
    expect(markPending).not.toHaveBeenCalled();

    const response = await post({ from: sourceDir });
    expect(response.status).toBe(200);
    const result = (await response.json()) as any;
    expect(result.observations).toEqual({ found: 3, imported: 3, alreadyPresent: 0, rejected: 0 });
    expect(result.backupPath).toStartWith(join(root, 'memindex', 'backups'));
    expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 3 });
    expect(backfill).toHaveBeenCalledTimes(1);
    expect(backfill.mock.calls[0][0]).toBe(store);
    // Every imported row is marked pending under the project the backfill files it by,
    // so live capture moving a watermark past them cannot hide them from search.
    const marked = (markPending.mock.calls as Array<[string, string, number[]]>)
      .map(([project, kind, ids]) => `${project}:${kind}:${ids.length}`).sort();
    expect(marked).toEqual([
      'alpha:observations:1', 'alpha:prompts:1', 'alpha:summaries:1',
      'beta:observations:1', 'beta:prompts:1', 'gamma:observations:1',
    ]);
    const zebraId = (store.db.query("SELECT id FROM observations WHERE project = 'alpha'").get() as { id: number }).id;
    expect(markPending.mock.calls).toContainEqual(['alpha', 'observations', [zebraId]]);

    const again = (await (await post({ from: sourceDir })).json()) as any;
    expect(again.observations.imported).toBe(0);
    expect(backfill).toHaveBeenCalledTimes(1);
    expect(markPending).toHaveBeenCalledTimes(6);
  });

  it('answers 422 with the plain message when the source is refused', async () => {
    const response = await post({ from: join(root, 'nowhere') });
    expect(response.status).toBe(422);
    expect(((await response.json()) as any).error).toContain('Nothing to import at');
  });
});

describe('memindex import from the command line', () => {
  const dbPath = () => join(root, 'memindex', 'memindex.db');

  for (const dryRun of [false, true]) {
    it(`preserves the offline fallback before the first secret exists (dryRun=${dryRun})`, async () => {
      const dataDir = join(root, 'memindex');
      expect(existsSync(join(dataDir, 'worker-secret'))).toBe(false);
      const request = async (_path: string, init: RequestInit) => {
        // Exercise the production auth preparation that precedes HTTP in workerHttpRequest.
        withWorkerAuth(init, dataDir);
        throw Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' });
      };
      const result = await runExistingMemoryImportCommand({ from: sourceDir, dryRun }, request, dbPath(), () => 'worker');
      expect(result).toMatchObject({ ranIn: 'cli', dryRun });
      expect(result.observations.imported).toBe(3);
      expect(existsSync(dbPath())).toBe(!dryRun);
    });
  }

  it('runs in this process only when no worker is listening, and leaves the index work recorded', async () => {
    const markPending = spyOn(ChromaSyncState, 'markPending').mockImplementation(() => {});
    try {
      const refused = mock(async () => { throw Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' }); });
      const result = await runExistingMemoryImportCommand({ from: sourceDir }, refused as any, dbPath());
      expect(result.ranIn).toBe('cli');
      expect(result.observations.imported).toBe(3);
      // The next worker start indexes these whatever live capture does to the watermarks first.
      expect(markPending.mock.calls.map(([project, kind]) => `${project}:${kind}`).sort()).toEqual([
        'alpha:observations', 'alpha:prompts', 'alpha:summaries', 'beta:observations', 'beta:prompts', 'gamma:observations',
      ]);
    } finally {
      markPending.mockRestore();
    }
  });

  it('previews offline against a copy, leaving the real database byte for byte as it was', async () => {
    const existing = new SessionStore(dbPath());
    existing.close();
    const before = fingerprintDir(join(root, 'memindex'));
    const refused = mock(async () => { throw Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' }); });
    const result = await runExistingMemoryImportCommand({ from: sourceDir, dryRun: true }, refused as any, dbPath());
    expect(result).toMatchObject({ ranIn: 'cli', dryRun: true, backupPath: null });
    expect(result.observations).toEqual({ found: 3, imported: 3, alreadyPresent: 0, rejected: 0 });
    expect(fingerprintDir(join(root, 'memindex'))).toEqual(before);
  });

  it('refuses a bad source offline without creating or opening MemIndex\'s database', async () => {
    const refused = mock(async () => { throw Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' }); });
    const error = await runExistingMemoryImportCommand({ from: join(root, 'nowhere') }, refused as any, dbPath()).catch(caught => caught);
    expect(error).toBeInstanceOf(ImportSourceError);
    expect(existsSync(dbPath())).toBe(false);
  });

  it('asks for a restart instead of importing beside a worker too old to have the route', async () => {
    const tooOld = mock(async () => new Response('Not found', { status: 404 }));
    const error = await runExistingMemoryImportCommand({ from: sourceDir }, tooOld as any, dbPath()).catch(caught => caught);
    expect(error).toBeInstanceOf(ImportSourceError);
    expect(error.message).toContain('npx memindex restart');
    const store = new SessionStore(dbPath());
    try {
      expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 0 });
    } finally {
      store.close();
    }
  });

  it('never runs a second import itself when the worker stops answering mid-way', async () => {
    const timedOut = mock(async () => { throw Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }); });
    await expect(runExistingMemoryImportCommand({ from: sourceDir }, timedOut as any, dbPath())).rejects.toThrow('may still be working');
    const store = new SessionStore(dbPath());
    try {
      expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 0 });
    } finally {
      store.close();
    }
  });

  it('refuses when this machine keeps its memory on a MemIndex server, before reading anything', async () => {
    const request = mock(async () => new Response('{}', { status: 200 }));
    const error = await runExistingMemoryImportCommand({ from: sourceDir }, request as any, dbPath(), () => 'server').catch(caught => caught);
    expect(error).toBeInstanceOf(ImportSourceError);
    expect(error.message).toContain('MemIndex server');
    expect(request).not.toHaveBeenCalled();
  });

  it('passes the worker\'s plain refusal through unchanged', async () => {
    const refusedSource = mock(async () => new Response(JSON.stringify({ error: 'No existing memory found at /x.' }), { status: 422 }));
    const error = await runExistingMemoryImportCommand({}, refusedSource as any, dbPath()).catch(caught => caught);
    expect(error).toBeInstanceOf(ImportSourceError);
    expect(error.message).toBe('No existing memory found at /x.');
  });

  it('uses the worker\'s answer when the worker ran it', async () => {
    const ran = mock(async (..._args: unknown[]) => new Response(JSON.stringify({ observations: { found: 3, imported: 3, alreadyPresent: 0, rejected: 0 } }), { status: 200 }));
    const result = await runExistingMemoryImportCommand({ from: sourceDir }, ran as any, dbPath());
    expect(result.ranIn).toBe('worker');
    expect(ran.mock.calls[0][0] as string).toBe('/api/memory/import-existing');
    expect(JSON.parse((ran.mock.calls[0] as any)[1].body)).toEqual({ from: sourceDir, dryRun: false });
  });
});
