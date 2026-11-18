import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

describe('work-state read ordering', () => {
  it('keeps append order when entries share a timestamp', () => {
    const store = new SessionStore(':memory:');
    try {
      store.appendWorkStateEntry({ project: 'app', listName: 'tasks', fields: { label: 'first' }, createdAtEpoch: 1_000 });
      store.appendWorkStateEntry({ project: 'app', listName: 'tasks', fields: { label: 'second' }, createdAtEpoch: 1_000 });
      expect(store.getWorkStateEntries(['app']).map(entry => entry.fields.label)).toEqual(['first', 'second']);
    } finally {
      store.close();
    }
  });
});
