import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

let store: SessionStore;
let search: SessionSearch;
let sequence: number;

function observation(title: string, narrative = title) {
  const key = `bounded-${sequence++}`;
  const id = store.createSDKSession(key, 'bounded', 'prompt');
  store.ensureMemorySessionIdRegistered(id, `${key}-memory`);
  return store.storeObservation(`${key}-memory`, 'bounded', {
    type: 'discovery', title, subtitle: null, narrative, facts: [], concepts: [], files_read: [], files_modified: [],
  }, 1);
}

function summary(request: string) {
  const key = `summary-${sequence++}`;
  const id = store.createSDKSession(key, 'bounded', 'prompt');
  store.ensureMemorySessionIdRegistered(id, `${key}-memory`);
  store.importSessionSummary({
    memory_session_id: `${key}-memory`, project: 'bounded', request,
    investigated: null, learned: null, completed: null, next_steps: null, notes: null,
    files_read: null, files_edited: null, prompt_number: 1, discovery_tokens: 0,
    created_at: '2026-01-01T00:00:00.000Z', created_at_epoch: 1767225600000,
  });
}

const words = (count: number) => Array.from({ length: count }, (_, index) => `a${String(index).padStart(2, '0')}`);
const titles = (query: string) => search.searchObservations(query, { project: 'bounded', limit: 500 }).map(row => row.title).sort();

beforeEach(() => {
  store = new SessionStore(':memory:');
  search = new SessionSearch(store.db);
  sequence = 0;
});
afterEach(() => { store.close(); });

describe('bounded any-term SQLite search', () => {
  it('excludes broad common terms from a long question and still finds its rare final word', () => {
    for (let index = 0; index < 200; index++) observation(`noise ${index}`, index % 4 === 0 ? 'common frequent' : 'common');
    observation('rare result', 'common zebrafish');
    const question = `${'common frequent '.repeat(40)}${words(120).map(word => `absent${word}`).join(' ')} zebrafish`;
    expect(titles(question)).toEqual(['rare result']);
  });

  it('drops common short-question words while retaining words below the thirty-percent threshold', () => {
    for (let index = 0; index < 20; index++) observation(`noise ${index}`, index < 5 ? 'common frequent' : 'common');
    observation('rare result', 'zebrafish');
    expect(titles('common frequent zebrafish missing')).toEqual(['noise 0', 'noise 1', 'noise 2', 'noise 3', 'noise 4', 'rare result']);
  });

  for (const [bucket, count, cap] of [['short', 45, 40], ['medium', 70, 60], ['long', 50, 40]] as const) {
    it(`caps qualifying ${bucket} question terms without dropping the retained matches`, () => {
      const terms = words(count);
      for (const word of terms) observation(word);
      for (let index = 0; index < 200; index++) observation(`padding ${index}`);
      const query = terms.join(' ') + (bucket === 'long' ? ` ${'missingword '.repeat(60)}` : '');
      expect(titles(query)).toEqual(terms.slice(0, cap));
    });
  }

  it('deduplicates case variants before capping when vocabulary lookup is unavailable', () => {
    const terms = words(61);
    for (const word of terms) observation(word);
    const run = store.db.run.bind(store.db);
    const blockedVocab = spyOn(store.db, 'run').mockImplementation((sql: string, ...bindings: any[]) => {
      if (sql.includes('USING fts5vocab')) throw new Error('No temporary vocabulary available');
      return run(sql, ...bindings);
    });
    try {
      expect(titles(terms.flatMap(word => [word, word.toUpperCase()]).join(' '))).toEqual(terms.slice(0, 40));
    } finally {
      blockedVocab.mockRestore();
    }
  });

  it('keeps exact one/two-word searches and short natural-language recall', () => {
    observation('Payment retry');
    observation('Payment authorization');
    expect(titles('payment')).toEqual(['Payment authorization', 'Payment retry']);
    expect(titles('payment retry')).toEqual(['Payment retry']);
    expect(titles('payment missing')).toEqual([]);
    expect(titles('when did the payment retry change')).toEqual(['Payment retry']);
  });

  it('keeps rare recall in a one-row store and leaves the persistent schema unchanged', () => {
    observation('zebrafish');
    expect(titles(`${'please describe the findings '.repeat(30)}zebrafish`)).toEqual(['zebrafish']);
    expect(store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%vocab%'").all()).toEqual([]);
  });

  it('filters common terms independently for session-summary search', () => {
    for (let index = 0; index < 60; index++) summary(`common memo ${index}`);
    summary('zebrafish result');
    const query = `${'common '.repeat(100)}zebrafish`;
    expect(search.searchSessions(query, { project: 'bounded', limit: 500 }).map(row => row.request)).toEqual(['zebrafish result']);
  });
});
