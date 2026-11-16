import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { ChromaSearchStrategy } from '../../../../src/services/worker/search/strategies/ChromaSearchStrategy.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';

const project = 'canonical-date-fixture';
const inside = Date.parse('2025-01-01T12:00:00Z');
const outside = Date.parse('2024-01-01T12:00:00Z');

describe('semantic search dates use canonical SQLite rows', () => {
  let store: SessionStore;
  let strategy: ChromaSearchStrategy;
  let chroma: any;
  let metadatas: Array<Record<string, unknown>>;
  const expected = { observations: [] as number[], sessions: [] as number[], prompts: [] as number[] };

  beforeEach(() => {
    store = new SessionStore(':memory:');
    const session = store.createSDKSession('date-host', project, 'prompt');
    store.updateMemorySessionId(session, 'date-memory');
    const ids: number[] = [];
    metadatas = [];
    for (const [index, epoch] of [outside, inside].entries()) {
      const observation = store.storeObservation('date-memory', project, {
        type: 'discovery', title: `Date observation ${index}`, subtitle: null, narrative: 'canonical row',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, index + 1, 0, epoch).id;
      const summary = store.storeSummary('date-memory', project, {
        request: `Date summary ${index}`, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
      }, index + 1, 0, epoch).id;
      const prompt = store.saveUserPrompt('date-host', index + 1, `Date prompt ${index}`, session);
      store.db.prepare('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?').run(epoch, prompt);
      for (const [id, kind] of [[observation, 'observation'], [summary, 'session_summary'], [prompt, 'user_prompt']] as const) {
        ids.push(id);
        // Simulate stale metadata: wrong for old rows and absent for current rows.
        metadatas.push({ sqlite_id: id, doc_type: kind, ...(index === 0 ? { created_at_epoch: inside } : {}) });
      }
      if (index === 1) {
        expected.observations = [observation]; expected.sessions = [summary]; expected.prompts = [prompt];
      }
    }
    chroma = { queryChroma: async (_query: string, _limit: number, where?: Record<string, any>) => {
      const docType = where?.doc_type ?? where?.$and?.find((filter: Record<string, unknown>) => filter.doc_type)?.doc_type;
      const matches = metadatas.map((meta, index) => ({ meta, id: ids[index] }))
        .filter(item => !docType || item.meta.doc_type === docType);
      return { ids: matches.map(item => item.id), metadatas: matches.map(item => item.meta), distances: matches.map(() => 0.1) };
    } };
    strategy = new ChromaSearchStrategy(chroma, store);
  });

  afterEach(() => store.close());

  for (const orderBy of ['relevance', 'date_asc', 'date_desc'] as const) {
    it(`applies date-only bounds before ${orderBy} pagination despite stale vector timestamps`, async () => {
      const result = await strategy.search({ query: 'canonical', project, dateRange: { start: '2025-01-01', end: '2025-01-01' }, orderBy, limit: 1 });
      for (const category of ['observations', 'sessions', 'prompts'] as const) {
        expect(result.results[category].map(row => row.id)).toEqual(expected[category]);
      }
    });
  }

  function manager(recencyWindowMs?: number): SearchManager {
    return new SearchManager(new SessionSearch(store.db), store, chroma, new FormattingService(), new TimelineService(), recencyWindowMs);
  }

  for (const timestamp of ['stale', 'absent'] as const) {
    for (const orderBy of ['relevance', 'date_asc', 'date_desc'] as const) {
      it(`SearchManager.search filters all canonical categories before ${orderBy} pagination with ${timestamp} timestamps`, async () => {
        if (timestamp === 'stale') {
          for (const meta of metadatas.slice(3)) meta.created_at_epoch = outside;
        }
        // No seeded row contains this query, so FTS supplementation cannot mask missing semantic matches.
        const result = await manager().search({ query: 'vectoronlyneedle', project, format: 'json',
          dateRange: { start: '2025-01-01', end: '2025-01-01' }, orderBy, limit: 1 });
        for (const category of ['observations', 'sessions', 'prompts'] as const) {
          expect(result[category].map((row: { id: number }) => row.id)).toEqual(expected[category]);
        }
      });
    }

    it(`SearchManager.searchObservations hydrates canonical dates with ${timestamp} timestamps`, async () => {
      if (timestamp === 'stale') {
        for (const meta of metadatas.slice(3)) meta.created_at_epoch = outside;
      }
      ModeManager.getInstance().loadMode('code');
      const result = await manager().searchObservations({ query: 'vectoronlyneedle', project,
        dateRange: { start: '2025-01-01', end: '2025-01-01' }, limit: 1 });
      const text = result.content[0].text;
      expect(text).toContain('Found 1 observation(s)');
      expect(text).toContain('Date observation 1');
      expect(text).not.toContain('Date observation 0');
    });
  }

  it('SearchManager keeps default recency filtering when there is no explicit date range', async () => {
    for (const meta of metadatas) meta.created_at_epoch = Date.now() - 2 * 86_400_000;
    const search = manager(86_400_000);
    const result = await search.search({ query: 'vectoronlyneedle', project, format: 'json' });
    expect(result.totalResults).toBe(0);
    const observations = await search.searchObservations({ query: 'vectoronlyneedle', project });
    expect(observations.content[0].text).toContain('No observations found');
  });
});
