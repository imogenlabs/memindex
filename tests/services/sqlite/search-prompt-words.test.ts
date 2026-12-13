import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';

describe('searchUserPrompts with several words', () => {
  let store: SessionStore;
  let search: SessionSearch;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    const sdkId = store.createSDKSession('sess', 'prompt-words', 'first', undefined, 'claude');
    store.ensureMemorySessionIdRegistered(sdkId, 'mem');
    store.saveUserPrompt('sess', 1, 'My rule: invoices over $5,000 need finance approval before we pay.', sdkId);
    store.saveUserPrompt('sess', 2, 'Priya joined the design team on Monday.', sdkId);
    store.saveUserPrompt('sess', 3, 'Lunch was fine, nothing to report.', sdkId);
  });

  afterEach(() => {
    store.close();
  });

  it('finds a prompt when the query words are not one contiguous phrase', () => {
    const rows = search.searchUserPrompts('invoice approval rule', {});
    expect(rows.map(row => row.prompt_text)).toEqual([
      'My rule: invoices over $5,000 need finance approval before we pay.',
    ].map(text => text));
  });

  it('puts the prompt matching more words first', () => {
    const rows = search.searchUserPrompts('Priya design team finance', { orderBy: 'relevance' });
    expect(rows[0].prompt_text).toContain('Priya joined the design team');
  });

  it('falls back to any-term matching in date order only when no prompt matches every term', () => {
    const fallback = search.searchUserPrompts('Priya design team finance', { orderBy: 'date_desc' });
    expect(fallback).toHaveLength(2);
    expect(search.searchUserPrompts('invoice approval rule', { orderBy: 'date_desc', offset: 1 })).toEqual([]);
  });

  it('keeps the plain substring match for a single word', () => {
    expect(search.searchUserPrompts('lunch', {})).toHaveLength(1);
  });

  it('treats a percent sign in the query as a literal character', () => {
    expect(search.searchUserPrompts('100%', {})).toEqual([]);
  });
});
