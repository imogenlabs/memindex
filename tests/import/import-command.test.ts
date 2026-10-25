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
import { buildSourceDatabase, fingerprintDir, makeTempDir, removeTempDir, SOURCE_DB_FILENAME } from './fixtures.js';

let root: string;
let sourceDir: string;
let sourceFile: string;

beforeEach(() => {
  root = makeTempDir('memindex-import-command-test-');
  sourceDir = join(root, 'source');
  sourceFile = join(sourceDir, SOURCE_DB_FILENAME);
  buildSourceDatabase(sourceDir, 66);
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
    const preview = await post({ from: sourceFile, dryRun: true });
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as any).observations.imported).toBe(3);
    expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 0 });
    expect(backfill).not.toHaveBeenCalled();
    expect(markPending).not.toHaveBeenCalled();

    const response = await post({ from: sourceFile });
    expect(response.status).toBe(200);
    const result = (await response.json()) as any;
    expect(result.observations).toEqual({ found: 3, imported: 3, alreadyPresent: 0, rejected: 0 });
    expect(result.backupPath).toStartWith(join(root, 'memindex', 'backups'));
    expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 3 });
    expect(backfill).toHaveBeenCalledTimes(1);
    expect(backfill.mock.calls[0][0]).toBe(store);
    const marked = (markPending.mock.calls as Array<[string, string, number[]]>)
      .map(([project, kind, ids]) => `${project}:${kind}:${ids.length}`).sort();
    expect(marked).toEqual([
      'alpha:observations:1', 'alpha:prompts:1', 'alpha:summaries:1',
      'beta:observations:1', 'beta:prompts:1', 'gamma:observations:1',
    ]);
    const zebraId = (store.db.query("SELECT id FROM observations WHERE project = 'alpha'").get() as { id: number }).id;
    expect(markPending.mock.calls).toContainEqual(['alpha', 'observations', [zebraId]]);

    const again = (await (await post({ from: sourceFile })).json()) as any;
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
        withWorkerAuth(init, dataDir);
        throw Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' });
      };
      const result = await runExistingMemoryImportCommand({ from: sourceFile, dryRun }, request, dbPath(), () => 'worker');
      expect(result).toMatchObject({ ranIn: 'cli', dryRun });
      expect(result.observations.imported).toBe(3);
      expect(existsSync(dbPath())).toBe(!dryRun);
    });
  }

  it('runs in this process only when no worker is listening, and leaves the index work recorded', async () => {
    const markPending = spyOn(ChromaSyncState, 'markPending').mockImplementation(() => {});
    try {
      const refused = mock(async () => { throw Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' }); });
      const result = await runExistingMemoryImportCommand({ from: sourceFile }, refused as any, dbPath());
      expect(result.ranIn).toBe('cli');
      expect(result.observations.imported).toBe(3);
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
    const result = await runExistingMemoryImportCommand({ from: sourceFile, dryRun: true }, refused as any, dbPath());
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
    const error = await runExistingMemoryImportCommand({ from: sourceFile }, tooOld as any, dbPath()).catch(caught => caught);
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
    await expect(runExistingMemoryImportCommand({ from: sourceFile }, timedOut as any, dbPath())).rejects.toThrow('may still be working');
    const store = new SessionStore(dbPath());
    try {
      expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 0 });
    } finally {
      store.close();
    }
  });

  it('on a server machine without a server key, says what is missing and sends nothing to the worker', async () => {
    const request = mock(async () => new Response('{}', { status: 200 }));
    const error = await runExistingMemoryImportCommand({ from: sourceFile }, request as any, dbPath(), () => 'server').catch(caught => caught);
    expect(error).toBeInstanceOf(ImportSourceError);
    expect(error.message).toContain('server address, key or project is missing');
    expect(request).not.toHaveBeenCalled();
  });

  it('passes the worker\'s plain refusal through unchanged', async () => {
    const refusedSource = mock(async () => new Response(JSON.stringify({ error: 'Nothing to import at /x.' }), { status: 422 }));
    const error = await runExistingMemoryImportCommand({ from: sourceFile }, refusedSource as any, dbPath()).catch(caught => caught);
    expect(error).toBeInstanceOf(ImportSourceError);
    expect(error.message).toBe('Nothing to import at /x.');
  });

  it('uses the worker\'s answer when the worker ran it', async () => {
    const ran = mock(async (..._args: unknown[]) => new Response(JSON.stringify({ observations: { found: 3, imported: 3, alreadyPresent: 0, rejected: 0 } }), { status: 200 }));
    const result = await runExistingMemoryImportCommand({ from: sourceFile }, ran as any, dbPath());
    expect(result.ranIn).toBe('worker');
    expect(ran.mock.calls[0][0] as string).toBe('/api/memory/import-existing');
    expect(JSON.parse((ran.mock.calls[0] as any)[1].body)).toEqual({ from: sourceFile, dryRun: false });
  });
});
