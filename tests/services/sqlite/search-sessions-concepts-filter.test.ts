import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';

describe('SessionSearch.searchSessions ignores concepts filter', () => {
  let store: SessionStore;
  let search: SessionSearch;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    const sdkId = store.createSDKSession('sess-concepts', 'proj-concepts', 'work on auth', undefined, 'claude');
    store.ensureMemorySessionIdRegistered(sdkId, 'mem-concepts');
    store.storeSummary(
      'mem-concepts',
      'proj-concepts',
      {
        request: 'Fix login redirect loop',
        investigated: 'Checked session cookies',
        learned: 'Cookies need SameSite=Lax',
        completed: 'Updated cookie flags',
        next_steps: 'Monitor production',
        notes: null,
      },
      1,
      100,
    );
  });

  afterEach(() => {
    store.close();
  });

  it('does not throw SQL error when concepts is passed to searchSessions with query, without query, or via substring fallback', () => {
    expect(search.searchSessions('login', { project: 'proj-concepts', concepts: ['security'] })).toHaveLength(1);
    expect(search.searchSessions(undefined, { project: 'proj-concepts', concepts: ['security'] })).toHaveLength(1);
    expect(search.searchSessions('SameSite=Lax', { project: 'proj-concepts', concepts: ['security'] })).toHaveLength(1);
  });
});
