import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager, type SearchTelemetryEnvelope } from '../../../src/services/worker/SearchManager.js';

// #6539: with Chroma on, a relevance-ordered search read the keyword (FTS5)
// leg only for a category Chroma left empty. Chroma has no distance cutoff,
// so it fills every page, and an observation holding the exact identifier
// of the query was lost whenever the embedding ranked it below the page.
// The server's hybrid search fuses both legs by reciprocal rank; the worker
// now does the same.

const DAY = 24 * 60 * 60 * 1000;
const IDENTIFIER = 'supplementEmptyCategories';

describe('worker relevance search fuses Chroma with keyword matches', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let decoyIds: number[];
  let targetId: number;

  function storeObservation(title: string, narrative: string, ageDays: number, prompt: number): number {
    return store.storeObservation('memory-1', 'app', {
      type: 'discovery', title, subtitle: null, facts: [], narrative,
      concepts: [], files_read: [], files_modified: [],
    }, prompt, 0, Date.now() - ageDays * DAY, undefined, { skipTitleDedup: true }).id;
  }

  function setup(targetAgeDays: number): void {
    const sessionDbId = store.createSDKSession('content-1', 'app', 'search work');
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-1');
    decoyIds = Array.from({ length: 30 }, (_, index) => storeObservation(
      `Search ranking note ${index}`,
      `Notes on how the worker ranks search results, part ${index}.`,
      1 + index / 100,
      index + 1,
    ));
    targetId = storeObservation(
      'Empty categories are refilled from SQLite',
      `${IDENTIFIER} reads FTS5 only for a category Chroma left empty.`,
      targetAgeDays,
      100,
    );
  }

  // Chroma's order for the query: every decoy first, the identifier's own
  // observation last, as an embedding that splits the identifier ranks it.
  function chroma() {
    const ranking = [...decoyIds, targetId];
    return {
      async queryChroma(_query: string, limit: number) {
        const ids = ranking.slice(0, limit);
        const rows = store.getObservationsByIds(ids, {});
        const epochById = new Map(rows.map(row => [row.id, row.created_at_epoch]));
        return {
          ids,
          distances: ids.map((_, index) => 0.2 + index / 100),
          metadatas: ids.map(id => ({
            sqlite_id: id, doc_type: 'observation', project: 'app', created_at_epoch: epochById.get(id),
          })),
        };
      },
    };
  }

  function manager(): SearchManager {
    return new SearchManager(search, store, chroma() as any, {} as any, {} as any);
  }

  const args = { query: IDENTIFIER, type: 'observations', project: 'app', format: 'json', limit: 10 };

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
  });

  afterEach(() => {
    store.close();
  });

  it('returns an exact identifier match that Chroma ranks below the page', async () => {
    setup(2);
    const telemetry: SearchTelemetryEnvelope = {};
    const result = await manager().search(args, telemetry);

    expect(result.observations.map((row: { id: number }) => row.id)).toContain(targetId);
    expect(result.observations).toHaveLength(10);
    expect(telemetry.search_strategy).toBe('hybrid');
    expect(telemetry.fallback_reason).toBe('none');
  });

  it('ranks a row both legs find above rows only Chroma finds', async () => {
    setup(2);
    // The keyword leg finds only the target; Chroma ranks it second.
    const ranking = [decoyIds[0], targetId, ...decoyIds.slice(1)];
    const chromaSync = {
      async queryChroma(_query: string, limit: number) {
        const ids = ranking.slice(0, limit);
        const rows = store.getObservationsByIds(ids, {});
        const epochById = new Map(rows.map(row => [row.id, row.created_at_epoch]));
        return {
          ids,
          distances: ids.map(() => 0.2),
          metadatas: ids.map(id => ({
            sqlite_id: id, doc_type: 'observation', project: 'app', created_at_epoch: epochById.get(id),
          })),
        };
      },
    };
    const searchManager = new SearchManager(search, store, chromaSync as any, {} as any, {} as any);

    const result = await searchManager.search(args);

    expect(result.observations[0].id).toBe(targetId);
  });

  it('lets a typed search reach a keyword match older than the recency window', async () => {
    setup(200);
    const result = await manager().search(args);

    expect(result.observations.map((row: { id: number }) => row.id)).toContain(targetId);
  });

  it('keeps the recency window on the keyword leg for per-prompt injection', async () => {
    setup(200);
    const result = await manager().search(args, undefined, { keywordRecencyWindow: true });

    expect(result.observations.map((row: { id: number }) => row.id)).not.toContain(targetId);
    expect(result.observations).toHaveLength(10);
  });

  it('keeps date-ordered search on the date union', async () => {
    // The newest row, which Chroma ranks last: the date union finds it, as before.
    setup(0.5);
    const result = await manager().search({ ...args, orderBy: 'date_desc' });
    const epochs = result.observations.map((row: { created_at_epoch: number }) => row.created_at_epoch);

    expect(result.observations[0].id).toBe(targetId);
    expect(epochs).toEqual([...epochs].sort((a, b) => b - a));
  });

  it('pages the fused order without repeating a row', async () => {
    setup(2);
    const first = await manager().search({ ...args, limit: 5 });
    const second = await manager().search({ ...args, limit: 5, offset: 5 });
    const ids = [...first.observations, ...second.observations].map((row: { id: number }) => row.id);

    expect(new Set(ids).size).toBe(10);
  });

  it('keeps fused pages stable without duplicates when a filter causes Chroma to expand on page 2', async () => {
    const sessionDbId = store.createSDKSession('content-2', 'app', 'filtered pagination');
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-2');
    const ranking: number[] = [];
    // First 100 Chroma hits: 6 bugfixes (enough for page 1 limit=5) + 94 filtered-out discoveries.
    for (let i = 0; i < 6; i++) {
      ranking.push(store.storeObservation('memory-2', 'app', {
        type: 'bugfix', title: `Bugfix early ${i}`, subtitle: null, facts: [],
        narrative: `Early bugfix note ${i}.`, concepts: [], files_read: [], files_modified: [],
      }, i + 1, 0, Date.now() - (i + 1) * DAY, undefined, { skipTitleDedup: true }).id);
    }
    for (let i = 0; i < 94; i++) {
      ranking.push(store.storeObservation('memory-2', 'app', {
        type: 'discovery', title: `Filtered out ${i}`, subtitle: null, facts: [],
        narrative: `Filtered discovery ${i}.`, concepts: [], files_read: [], files_modified: [],
      }, 20 + i, 0, Date.now() - (2 + i / 100) * DAY, undefined, { skipTitleDedup: true }).id);
    }
    // 6 keyword-only bugfixes (not in Chroma) with strong keyword scores so lateSharedId is keyword rank 7 (below page 1).
    for (let i = 0; i < 6; i++) {
      store.storeObservation('memory-2', 'app', {
        type: 'bugfix', title: `${IDENTIFIER} keyword hit ${i}`, subtitle: null, facts: [],
        narrative: `${IDENTIFIER} ${IDENTIFIER} ${IDENTIFIER} strong keyword match ${i}.`,
        concepts: [], files_read: [], files_modified: [],
      }, 150 + i, 0, Date.now() - (1 + i / 100) * DAY, undefined, { skipTitleDedup: true });
    }
    // Hit 101+: a bugfix that also matches the keyword query, plus more bugfixes.
    const lateSharedId = store.storeObservation('memory-2', 'app', {
      type: 'bugfix', title: 'Late shared bugfix', subtitle: null, facts: [],
      narrative: `${IDENTIFIER} matched in both legs beyond the first 100 raw Chroma hits.`,
      concepts: [], files_read: [], files_modified: [],
    }, 200, 0, Date.now() - 2 * DAY, undefined, { skipTitleDedup: true }).id;
    ranking.push(lateSharedId);
    for (let i = 0; i < 10; i++) {
      ranking.push(store.storeObservation('memory-2', 'app', {
        type: 'bugfix', title: `Bugfix late ${i}`, subtitle: null, facts: [],
        narrative: `Late bugfix note ${i}.`, concepts: [], files_read: [], files_modified: [],
      }, 210 + i, 0, Date.now() - (3 + i / 100) * DAY, undefined, { skipTitleDedup: true }).id);
    }

    const chromaSync = {
      async queryChroma(_query: string, limit: number) {
        const ids = ranking.slice(0, limit);
        const rows = store.getObservationsByIds(ids, {});
        const epochById = new Map(rows.map(row => [row.id, row.created_at_epoch]));
        return {
          ids,
          distances: ids.map((_, index) => 0.1 + index / 1000),
          metadatas: ids.map(id => ({
            sqlite_id: id, doc_type: 'observation', project: 'app', created_at_epoch: epochById.get(id),
          })),
        };
      },
    };
    const searchManager = new SearchManager(search, store, chromaSync as any, {} as any, {} as any);

    const first = await searchManager.search({ ...args, obs_type: 'bugfix', limit: 5, offset: 0 });
    const second = await searchManager.search({ ...args, obs_type: 'bugfix', limit: 5, offset: 5 });
    const third = await searchManager.search({ ...args, obs_type: 'bugfix', limit: 5, offset: 10 });
    const ids = [...first.observations, ...second.observations].map((row: { id: number }) => row.id);
    const allIds = [...ids, ...third.observations.map((row: { id: number }) => row.id)];

    expect(new Set(ids).size).toBe(10);
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(allIds).toContain(lateSharedId);
  });

  it('skips full-table substring LIKE scans on the fused keyword leg when FTS5 has no matches', async () => {
    setup(2);
    let substringCalls = 0;
    const origSubstring = (search as any).searchObservationsBySubstring.bind(search);
    (search as any).searchObservationsBySubstring = (...callArgs: unknown[]) => {
      substringCalls += 1;
      return origSubstring(...callArgs);
    };

    const result = await manager().search({ ...args, query: 'unmatchedsemanticphrase' });

    expect(result.observations).toHaveLength(10);
    expect(substringCalls).toBe(0);
  });

  it('keeps page boundaries stable when offset + limit exceeds the 100-row voting prefix', async () => {
    const sessionDbId = store.createSDKSession('content-deep', 'app', 'deep paging');
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-deep');
    const now = Date.now();
    const semanticOnly: number[] = [];
    for (let i = 0; i < 100; i++) {
      semanticOnly.push(store.storeObservation('memory-deep', 'app', {
        type: 'discovery', title: `Semantic only ${i}`, subtitle: null, facts: [],
        narrative: `Purely semantic observation ${i}.`, concepts: [], files_read: [], files_modified: [],
      }, i + 1, 0, now - (i + 1) * 1000, undefined, { skipTitleDedup: true }).id);
    }
    for (let i = 0; i < 100; i++) {
      store.storeObservation('memory-deep', 'app', {
        type: 'discovery', title: `${IDENTIFIER} ${IDENTIFIER} keyword ${i}`, subtitle: null, facts: [],
        narrative: `${IDENTIFIER} ${IDENTIFIER} keyword match ${i}.`, concepts: [], files_read: [], files_modified: [],
      }, 200 + i, 0, now - (200 + i) * 1000, undefined, { skipTitleDedup: true });
    }
    const lateSharedId = store.storeObservation('memory-deep', 'app', {
      type: 'discovery', title: 'Late shared row', subtitle: null, facts: [],
      narrative: `Mentions ${IDENTIFIER} once at the end.`, concepts: [], files_read: [], files_modified: [],
    }, 400, 0, now - 400 * 1000, undefined, { skipTitleDedup: true }).id;

    const ranking = [...semanticOnly, lateSharedId];
    const chromaSync = {
      async queryChroma(_query: string, limit: number) {
        const ids = ranking.slice(0, limit);
        const rows = store.getObservationsByIds(ids, {});
        const epochById = new Map(rows.map(row => [row.id, row.created_at_epoch]));
        return {
          ids,
          distances: ids.map((_, index) => 0.1 + index / 1000),
          metadatas: ids.map(id => ({
            sqlite_id: id, doc_type: 'observation', project: 'app', created_at_epoch: epochById.get(id),
          })),
        };
      },
    };
    const searchManager = new SearchManager(search, store, chromaSync as any, {} as any, {} as any);

    const page1 = await searchManager.search({ ...args, limit: 100, offset: 0 });
    const page2 = await searchManager.search({ ...args, limit: 100, offset: 100 });
    const page3 = await searchManager.search({ ...args, limit: 10, offset: 200 });
    const page1Ids = page1.observations.map((row: { id: number }) => row.id);
    const page2Ids = page2.observations.map((row: { id: number }) => row.id);
    const page3Ids = page3.observations.map((row: { id: number }) => row.id);
    const overlap = page2Ids.filter((id: number) => page1Ids.includes(id));

    expect(page1Ids).toHaveLength(100);
    expect(overlap).toEqual([]);
    expect(page3Ids).toContain(lateSharedId);
  });
});
