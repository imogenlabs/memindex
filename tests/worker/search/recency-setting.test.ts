import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ChromaSearchStrategy } from '../../../src/services/worker/search/strategies/ChromaSearchStrategy.js';
import { parseSearchRecencyWindowMs } from '../../../src/services/worker/search/types.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

const DAY = 86_400_000;
let dir: string;
let store: SessionStore;
let saved: string | undefined;
let hits: Array<{ sqlite_id: number; doc_type: string; created_at_epoch: number }>;

beforeEach(() => {
  saved = process.env.MEMINDEX_SEARCH_RECENCY_DAYS;
  delete process.env.MEMINDEX_SEARCH_RECENCY_DAYS;
  dir = mkdtempSync(join(process.cwd(), '.amem140-recency-'));
  store = new SessionStore(join(dir, 'memory.db'));
  const session = store.createSDKSession('recency-content', 'recency-project', 'remember');
  store.ensureMemorySessionIdRegistered(session, 'recency-memory');
  hits = [10, 60, 120].map(days => {
    const epoch = Date.now() - days * DAY;
    const observation = store.storeObservation('recency-memory', 'recency-project', {
      type: 'discovery', title: `${days} days old`, subtitle: null, narrative: 'A remembered finding',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, epoch);
    return { sqlite_id: observation.id, doc_type: 'observation', created_at_epoch: epoch };
  });
});

afterEach(() => {
  store.close();
  removeTree(dir, process.cwd());
  if (saved === undefined) delete process.env.MEMINDEX_SEARCH_RECENCY_DAYS;
  else process.env.MEMINDEX_SEARCH_RECENCY_DAYS = saved;
});

async function search(overrides: Record<string, string> = {}) {
  const settingsPath = join(dir, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify(overrides));
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  const window = parseSearchRecencyWindowMs(settings.MEMINDEX_SEARCH_RECENCY_DAYS);
  expect(window).not.toBeNull();
  const chroma = { queryChroma: async () => ({
    ids: hits.map(hit => hit.sqlite_id), metadatas: hits, distances: hits.map(() => 0.1),
  }) };
  const strategy = new ChromaSearchStrategy(chroma as never, store, window!);
  const result = await strategy.search({ query: 'remembered finding', searchType: 'observations' });
  return result.results.observations.map(observation => observation.title).sort();
}

describe('MEMINDEX_SEARCH_RECENCY_DAYS filters hydrated search results', () => {
  it('defaults to 90 days', async () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_SEARCH_RECENCY_DAYS).toBe('90');
    expect(await search()).toEqual(['10 days old', '60 days old']);
  });

  it('uses a shorter configured window', async () => {
    expect(await search({ MEMINDEX_SEARCH_RECENCY_DAYS: '30' })).toEqual(['10 days old']);
  });

  it('keeps old matches when the configured window is disabled', async () => {
    expect(await search({ MEMINDEX_SEARCH_RECENCY_DAYS: '0' }))
      .toEqual(['10 days old', '120 days old', '60 days old']);
  });
});
