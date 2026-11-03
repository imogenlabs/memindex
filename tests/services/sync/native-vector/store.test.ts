import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeVectorStore } from '../../../../src/services/sync/native-vector/store.js';
import { setExtractorForTesting } from '../../../../src/services/sync/native-vector/embedder.js';
import { ChromaUnavailableError } from '../../../../src/services/worker/search/errors.js';
import { fakeExtractor } from './fake-extractor.js';

const COLLECTION = 'cm__memindex';

describe('built-in vector store', () => {
  let dir: string;
  let store: NativeVectorStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'native-vector-'));
    store = new NativeVectorStore(join(dir, 'vectors.db'));
    setExtractorForTesting(fakeExtractor());
  });

  afterEach(() => {
    store.close();
    setExtractorForTesting(undefined);
    rmSync(dir, { recursive: true, force: true });
  });

  async function seed() {
    await store.call('chroma_create_collection', { collection_name: COLLECTION });
    await store.call('chroma_add_documents', {
      collection_name: COLLECTION,
      ids: ['obs_1_narrative', 'obs_2_narrative', 'obs_3_narrative', 'obs_4_fact_0'],
      documents: [
        'the worker crashed because the sqlite database was locked',
        'react viewer renders the memory timeline with a dark theme',
        'sqlite database lock timeout raised during migration',
        'invoice export writes a csv file',
      ],
      metadatas: [
        { sqlite_id: 1, doc_type: 'observation', project: 'alpha', platform_source: 'claude', created_at_epoch: 100 },
        { sqlite_id: 2, doc_type: 'observation', project: 'alpha', platform_source: 'claude', created_at_epoch: 200 },
        { sqlite_id: 3, doc_type: 'session_summary', project: 'beta', merged_into_project: 'alpha', platform_source: 'codex', created_at_epoch: 300 },
        { sqlite_id: 4, doc_type: 'observation', project: 'beta', platform_source: 'claude', created_at_epoch: 400 },
      ],
    });
    store.markReady(COLLECTION);
  }

  async function search(query: string, extra: Record<string, unknown> = {}) {
    const result = await store.call('chroma_query_documents', {
      collection_name: COLLECTION, query_texts: [query], n_results: 10, include: ['metadatas', 'distances'], ...extra,
    }) as { ids: string[][]; distances: number[][]; metadatas: Array<Array<Record<string, unknown>>> };
    return { ids: result.ids[0], distances: result.distances[0], metadatas: result.metadatas[0] };
  }

  it('finds notes by meaning, closest first, with Chroma-shaped distances', async () => {
    await seed();
    const { ids, distances } = await search('sqlite database locked');
    expect(ids.slice(0, 2).sort()).toEqual(['obs_1_narrative', 'obs_3_narrative']);
    expect(ids).toHaveLength(4);
    expect([...distances].sort((a, b) => a - b)).toEqual(distances);
    expect(distances[0]).toBeGreaterThanOrEqual(0);
    expect(distances[0]).toBeLessThan(distances[3]);
  });

  it('answers nothing until the index is marked ready, so searches fall back to words', async () => {
    await seed();
    await store.call('chroma_delete_collection', { collection_name: COLLECTION });
    await store.call('chroma_create_collection', { collection_name: COLLECTION });
    await store.call('chroma_add_documents', {
      collection_name: COLLECTION, ids: ['obs_9_narrative'], documents: ['sqlite database locked'], metadatas: [{ sqlite_id: 9, doc_type: 'observation', project: 'alpha' }],
    });
    expect((await search('sqlite database locked')).ids).toEqual([]);
    store.markReady(COLLECTION);
    expect((await search('sqlite database locked')).ids).toEqual(['obs_9_narrative']);
  });

  it('applies the same metadata filters the search strategies send', async () => {
    await seed();
    const scoped = await search('sqlite database locked', {
      where: { $and: [{ doc_type: { $in: ['observation', 'session_summary'] } }, { $or: [{ project: 'alpha' }, { merged_into_project: 'alpha' }] }] },
    });
    expect(scoped.ids.sort()).toEqual(['obs_1_narrative', 'obs_2_narrative', 'obs_3_narrative']);

    const codexOnly = await search('sqlite', { where: { platform_source: 'codex' } });
    expect(codexOnly.ids).toEqual(['obs_3_narrative']);

    const recent = await search('sqlite', { where: { created_at_epoch: { $gte: 300 } } });
    expect(recent.ids.sort()).toEqual(['obs_3_narrative', 'obs_4_fact_0']);
  });

  it('limits results to n_results', async () => {
    await seed();
    expect((await search('sqlite', { n_results: 2 })).ids).toHaveLength(2);
  });

  it('adds are upserts and keep one row per id', async () => {
    await seed();
    await store.call('chroma_add_documents', {
      collection_name: COLLECTION, ids: ['obs_1_narrative'], documents: ['completely different words here'],
      metadatas: [{ sqlite_id: 1, doc_type: 'observation', project: 'alpha' }],
    });
    expect(await store.call('chroma_get_collection_count', { collection_name: COLLECTION })).toBe(4);
    expect((await search('completely different words')).ids[0]).toBe('obs_1_narrative');
  });

  it('reads documents back by id, by filter and by page', async () => {
    await seed();
    const byId = await store.call('chroma_get_documents', { collection_name: COLLECTION, ids: ['obs_2_narrative', 'missing'], include: [] }) as { ids: string[]; metadatas: unknown };
    expect(byId.ids).toEqual(['obs_2_narrative']);
    expect(byId.metadatas).toBeNull();

    const bySqliteId = await store.call('chroma_get_documents', { collection_name: COLLECTION, where: { sqlite_id: { $in: [3, 4] } }, include: ['metadatas'] }) as { ids: string[]; metadatas: Array<Record<string, unknown>> };
    expect(bySqliteId.ids.sort()).toEqual(['obs_3_narrative', 'obs_4_fact_0']);
    expect(bySqliteId.metadatas.map(meta => meta.doc_type).sort()).toEqual(['observation', 'session_summary']);

    const page1 = await store.call('chroma_get_documents', { collection_name: COLLECTION, where: { project: 'alpha' }, limit: 1, offset: 0, include: ['metadatas'] }) as { ids: string[] };
    const page2 = await store.call('chroma_get_documents', { collection_name: COLLECTION, where: { project: 'alpha' }, limit: 1, offset: 1, include: ['metadatas'] }) as { ids: string[] };
    const page3 = await store.call('chroma_get_documents', { collection_name: COLLECTION, where: { project: 'alpha' }, limit: 1, offset: 2, include: ['metadatas'] }) as { ids: string[] };
    expect([...page1.ids, ...page2.ids]).toEqual(['obs_1_narrative', 'obs_2_narrative']);
    expect(page3.ids).toEqual([]);
  });

  it('merges metadata updates without touching the vector', async () => {
    await seed();
    await store.call('chroma_update_documents', {
      collection_name: COLLECTION, ids: ['obs_2_narrative'], metadatas: [{ sqlite_id: 2, merged_into_project: 'gamma' }],
    });
    const moved = await search('react viewer', { where: { merged_into_project: 'gamma' } });
    expect(moved.ids).toEqual(['obs_2_narrative']);
    expect(moved.metadatas[0]).toMatchObject({ project: 'alpha', merged_into_project: 'gamma', doc_type: 'observation' });
    expect((await search('react viewer timeline dark theme')).ids[0]).toBe('obs_2_narrative');
  });

  it('deletes documents and whole collections', async () => {
    await seed();
    await store.call('chroma_delete_documents', { collection_name: COLLECTION, ids: ['obs_1_narrative', 'obs_4_fact_0'] });
    expect(await store.call('chroma_get_collection_count', { collection_name: COLLECTION })).toBe(2);
    await store.call('chroma_delete_collection', { collection_name: COLLECTION });
    expect(await store.call('chroma_get_collection_count', { collection_name: COLLECTION })).toBe(0);
    expect(await store.call('chroma_list_collections', {})).toEqual([]);
  });

  it('keeps vectors on disk across restarts', async () => {
    await seed();
    store.close();
    const reopened = new NativeVectorStore(join(dir, 'vectors.db'));
    try {
      const result = await reopened.call('chroma_query_documents', { collection_name: COLLECTION, query_texts: ['sqlite lock'], n_results: 1 }) as { ids: string[][] };
      expect(['obs_1_narrative', 'obs_3_narrative']).toContain(result.ids[0][0]);
    } finally {
      reopened.close();
    }
  });

  it('lets two searches over a large index run at the same time', async () => {
    await seed();
    const raw = new Database(join(dir, 'vectors.db'));
    const insert = raw.query("INSERT INTO vec_docs (collection, id, sqlite_id, doc_type, project, meta, vec) VALUES (?, ?, ?, 'observation', 'bulk', '{}', ?)");
    raw.transaction(() => {
      for (let i = 0; i < 41_000; i++) {
        const blob = new Int8Array(384).fill(-127);
        insert.run(COLLECTION, `obs_${100 + i}_fact_0`, 100 + i, new Uint8Array(blob.buffer));
      }
    })();
    raw.close();
    const [first, second] = await Promise.all([search('sqlite database locked', { n_results: 3 }), search('react viewer timeline', { n_results: 3 })]);
    expect(first.ids).toHaveLength(3);
    expect(second.ids).toHaveLength(3);
    expect(first.ids[0]).toMatch(/obs_(1|3)_narrative/);
    expect(second.ids[0]).toBe('obs_2_narrative');
  });

  it('returns every match when a lookup sets no limit', async () => {
    await seed();
    const raw = new Database(join(dir, 'vectors.db'));
    const insert = raw.query("INSERT INTO vec_docs (collection, id, sqlite_id, doc_type, project, meta, vec) VALUES (?, ?, ?, 'observation', 'bulk', '{}', ?)");
    raw.transaction(() => {
      for (let i = 0; i < 10_050; i++) insert.run(COLLECTION, `obs_${500 + i}_fact_0`, 500 + i, new Uint8Array(384));
    })();
    raw.close();
    const all = await store.call('chroma_get_documents', { collection_name: COLLECTION, where: { project: 'bulk' }, include: [] }) as { ids: string[] };
    expect(all.ids).toHaveLength(10_050);
  });

  it('fails the deep health probe when stored vectors cannot be read', async () => {
    await seed();
    const raw = new Database(join(dir, 'vectors.db'));
    raw.query("UPDATE vec_docs SET vec = X'0102' WHERE id = 'obs_1_narrative'").run();
    raw.close();
    await expect(store.probe(COLLECTION)).rejects.toThrow();
  });

  it('says whether the deep health probe can really search', async () => {
    await expect(store.probe(COLLECTION)).resolves.toEqual({ collections: 0, ready: false });
    await seed();
    await expect(store.probe(COLLECTION)).resolves.toEqual({ collections: 1, ready: true });
    setExtractorForTesting(null);
    await expect(store.probe(COLLECTION)).rejects.toBeInstanceOf(ChromaUnavailableError);
  });

  it('reports the model as unavailable instead of pretending to write', async () => {
    setExtractorForTesting(null);
    await store.call('chroma_create_collection', { collection_name: COLLECTION });
    store.markReady(COLLECTION);
    await expect(store.call('chroma_query_documents', { collection_name: COLLECTION, query_texts: ['x'], n_results: 1 })).rejects.toBeInstanceOf(ChromaUnavailableError);
    await expect(store.call('chroma_add_documents', { collection_name: COLLECTION, ids: ['a'], documents: ['b'], metadatas: [{}] })).rejects.toBeInstanceOf(ChromaUnavailableError);
    expect(await store.isHealthy()).toBe(false);
  });

  it('answers a search at once while the index is building, without waiting for the model', async () => {
    setExtractorForTesting(null);
    await store.call('chroma_create_collection', { collection_name: COLLECTION });
    const result = await store.call('chroma_query_documents', { collection_name: COLLECTION, query_texts: ['x'], n_results: 1 }) as { ids: string[][] };
    expect(result.ids).toEqual([[]]);
  });

  it('saves the notes it can read and then reports the ones it cannot, so they are tried again', async () => {
    setExtractorForTesting(fakeExtractor({ failOn: text => text.includes('poison') }));
    await expect(store.call('chroma_add_documents', {
      collection_name: COLLECTION, ids: ['a', 'b', 'c'], documents: ['fine one', 'poison pill', 'fine two'],
      metadatas: [{ sqlite_id: 1 }, { sqlite_id: 2 }, { sqlite_id: 3 }],
    })).rejects.toThrow('could not read 1 of 3');
    const saved = await store.call('chroma_get_documents', { collection_name: COLLECTION, include: [] }) as { ids: string[] };
    expect(saved.ids.sort()).toEqual(['a', 'c']);
  });

  it('rejects tools it does not implement', async () => {
    await expect(store.call('chroma_peek_collection', {})).rejects.toThrow('does not support');
  });
});
