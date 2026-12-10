import { expect, test } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';

test('an exhausted semantic budget returns recent keyword evidence in the requested scope', async () => {
  const store = new SessionStore(':memory:');
  try {
    const session = store.createSDKSession('budget-content', 'scope', 'test', undefined, 'codex');
    store.ensureMemorySessionIdRegistered(session, 'budget-memory');
    const save = (title: string, epoch: number) => store.storeObservation('budget-memory', 'scope', {
      type: 'discovery', title, subtitle: null, narrative: 'Authentication evidence', facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, epoch).id;
    const recent = save('Authentication recent', Date.now());
    save('Authentication old', Date.now() - 200 * 86400000);
    const search = new SessionSearch(store.db);
    const manager = new SearchManager(search, store, { queryChroma: () => new Promise(() => {}) } as any, {} as any, {} as any);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        manager.search({ query: 'Authentication', type: 'observations', project: 'scope', platformSource: 'codex', format: 'json' },
          undefined, { recencyWindow: true, chromaDeadlineMs: Date.now() - 1 }),
        new Promise(resolve => { timer = setTimeout(() => resolve('caller timed out'), 100); }),
      ]);
      expect(result).not.toBe('caller timed out');
      expect((result as any).observations.map((row: any) => row.id)).toEqual([recent]);
    } finally { if (timer) clearTimeout(timer); }
  } finally { store.close(); }
});
