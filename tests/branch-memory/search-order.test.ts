import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

let store: SessionStore | null = null;
afterEach(() => {
  store?.close();
  store = null;
});

describe('searchObservations with an explicit order', () => {
  it('keeps the requested date order instead of ranking the current branch first', async () => {
    store = new SessionStore(':memory:');
    const session = store.createSDKSession('c', 'shop', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'm');
    const add = (title: string, epoch: number, branch: string) => store!.storeObservation('m', 'shop', {
      type: 'decision', title, subtitle: null, facts: [], narrative: 'retry policy', concepts: [], files_read: [], files_modified: [],
    }, 1, 0, epoch, undefined, { branch });
    add('Older note on main', 1_000_000, 'main');
    add('Newer note on feat-x', 2_000_000, 'feat/x');

    const manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService());
    const result = await manager.searchObservations({ query: 'retry', project: 'shop', branch: 'feat/x', orderBy: 'date_asc', format: 'json' });
    const text = JSON.stringify(result);
    expect(text.indexOf('Older note on main')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Older note on main')).toBeLessThan(text.indexOf('Newer note on feat-x'));
  });
});
