import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { CorpusBuilder } from '../../../../src/services/worker/knowledge/CorpusBuilder.js';
import { CorpusStore } from '../../../../src/services/worker/knowledge/CorpusStore.js';
import { CorpusRoutes } from '../../../../src/services/worker/http/routes/CorpusRoutes.js';
import { removeTree } from '../../../../src/shared/safe-remove.js';

let root: string;
let store: SessionStore;
let corpusStore: CorpusStore;
let server: Server;
let endpoint: string;

beforeEach(async () => {
  root = mkdtempSync(join(process.cwd(), '.tmp-corpus-routes-'));
  store = new SessionStore(join(root, 'memory.db'));
  const session = store.createSDKSession('corpus-content', 'route-project', 'remember a decision');
  store.updateMemorySessionId(session, 'corpus-memory');
  store.storeObservation('corpus-memory', 'route-project', {
    type: 'decision', title: 'Use SQLite for local memory', subtitle: null,
    narrative: 'A persistent source observation', facts: [], concepts: [], files_read: [], files_modified: [],
  }, 1, 0);
  const ids = store.db.query('SELECT id FROM observations').all() as { id: number }[];
  corpusStore = new CorpusStore();
  Object.defineProperty(corpusStore, 'corporaDir', { value: join(root, 'corpora') });
  mkdirSync(join(root, 'corpora'));
  const builder = new CorpusBuilder(store, {
    search: async () => ({ results: { observations: ids } }),
  } as any, corpusStore);
  await builder.build('decisions', 'Project decisions', { project: 'route-project' });
  await builder.build('retained', 'An unrelated corpus', { project: 'route-project' });
  const app = express();
  new CorpusRoutes(corpusStore, builder, {} as any).setupRoutes(app);
  server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  store?.close();
  if (root) removeTree(root, process.cwd());
});

describe('GET and DELETE /api/corpus/:name', () => {
  it('returns persisted corpus metadata without sending its observations or changing the file', async () => {
    const corpus = corpusStore.read('decisions')!;
    corpus.api_history = [{ role: 'user', content: 'A private follow-up question' }];
    corpusStore.write(corpus);
    const file = join(root, 'corpora', 'decisions.corpus.json');
    const before = readFileSync(file, 'utf8');
    const response = await fetch(`${endpoint}/api/corpus/decisions`);
    expect(response.status).toBe(200);
    const { observations, api_history, ...metadata } = JSON.parse(before);
    expect(observations).toHaveLength(1);
    expect(api_history).toHaveLength(1);
    expect(await response.json()).toEqual(metadata);
    expect(metadata.stats.observation_count).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('deletes the requested corpus on disk while preserving the database and other corpora', async () => {
    const retainedFile = join(root, 'corpora', 'retained.corpus.json');
    const retainedBefore = readFileSync(retainedFile, 'utf8');
    const observationsBefore = store.db.query('SELECT * FROM observations').all();
    const response = await fetch(`${endpoint}/api/corpus/decisions`, { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(existsSync(join(root, 'corpora', 'decisions.corpus.json'))).toBe(false);
    expect(corpusStore.read('decisions')).toBeNull();
    expect(readFileSync(retainedFile, 'utf8')).toBe(retainedBefore);
    expect(store.db.query('SELECT * FROM observations').all()).toEqual(observationsBefore);
    const missing = await fetch(`${endpoint}/api/corpus/decisions`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      error: 'Corpus "decisions" not found', fix: 'Check the corpus name or build a new one', available: ['retained'],
    });
  });

  for (const method of ['GET', 'DELETE']) {
    it(`${method} reports an unknown corpus without altering existing ones`, async () => {
      const before = corpusStore.list();
      const response = await fetch(`${endpoint}/api/corpus/missing`, { method });
      expect(response.status).toBe(404);
      const body = await response.json() as { available: string[] };
      expect({ ...body, available: [...body.available].sort() }).toEqual({
        error: 'Corpus "missing" not found', fix: 'Check the corpus name or build a new one',
        available: ['decisions', 'retained'],
      });
      expect(corpusStore.list()).toEqual(before);
    });
  }
});
