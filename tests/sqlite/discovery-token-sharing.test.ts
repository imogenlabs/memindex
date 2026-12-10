import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import type { ParsedObservation, ParsedSummary } from '../../src/sdk/parser.js';

function obs(overrides: Partial<ParsedObservation> = {}): ParsedObservation {
  return {
    type: 'discovery',
    title: 'Sample observation',
    subtitle: null,
    facts: [],
    narrative: 'Details',
    concepts: [],
    files_read: [],
    files_modified: [],
    ...overrides,
  };
}

function summary(overrides: Partial<ParsedSummary> = {}): ParsedSummary {
  return {
    request: 'Request',
    investigated: 'Investigated',
    learned: 'Learned',
    completed: 'Completed',
    next_steps: 'Next steps',
    notes: null,
    ...overrides,
  };
}

describe('SessionStore turn discovery token sharing', () => {
  let store: SessionStore;

  beforeEach(() => {
    store = new SessionStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  function createSession(memoryId: string, project = 'project'): string {
    const dbId = store.createSDKSession(`content-${memoryId}`, project, 'initial prompt');
    store.updateMemorySessionId(dbId, memoryId);
    return memoryId;
  }

  it('counts a turn discovery tokens once across the observations it inserted', () => {
    const result = store.storeObservations(
      createSession('mem-share'),
      'project',
      [obs({ title: 'A', narrative: 'a' }), obs({ title: 'B', narrative: 'b' }), obs({ title: 'C', narrative: 'c' })],
      summary(),
      1,
      100,
    );

    const obsRows = store.db
      .prepare('SELECT discovery_tokens FROM observations WHERE memory_session_id = ? ORDER BY id')
      .all('mem-share') as Array<{ discovery_tokens: number }>;
    expect(obsRows.map(r => r.discovery_tokens)).toEqual([100, 0, 0]);

    const summaryRow = store.db
      .prepare('SELECT discovery_tokens FROM session_summaries WHERE id = ?')
      .get(result.summaryId) as { discovery_tokens: number };
    expect(summaryRow.discovery_tokens).toBe(100);
  });

  it('keeps an earlier turn row out of a later turn discovery tokens', () => {
    const mem = createSession('mem-share-dedup');
    const duplicate = obs({ title: 'Same', narrative: 'same' });

    const first = store.storeObservations(mem, 'project', [duplicate], null, 1, 500);
    const second = store.storeObservations(mem, 'project', [duplicate, obs({ title: 'New', narrative: 'new' })], null, 2, 80);

    const tokens = (id: number) =>
      (store.db.prepare('SELECT discovery_tokens FROM observations WHERE id = ?').get(id) as { discovery_tokens: number }).discovery_tokens;
    expect(tokens(first.observationIds[0])).toBe(500);
    expect(second.insertedObservationIds.length).toBe(1);
    expect(tokens(second.insertedObservationIds[0])).toBe(80);
  });

  it('updateDiscoveryTokens gives the total to the first existing, distinct row', () => {
    const result = store.storeObservations(
      createSession('mem-backfill-ids'),
      'project',
      [obs({ title: 'A', narrative: 'a' }), obs({ title: 'B', narrative: 'b' })],
      null,
      1,
      0,
    );

    store.updateDiscoveryTokens([...result.observationIds, ...result.observationIds, 999999], null, 101);

    const obsRows = store.db
      .prepare('SELECT discovery_tokens FROM observations WHERE memory_session_id = ? ORDER BY id')
      .all('mem-backfill-ids') as Array<{ discovery_tokens: number }>;
    expect(obsRows.map(r => r.discovery_tokens)).toEqual([101, 0]);
  });
});
