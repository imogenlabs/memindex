import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { LATEST_SCHEMA_VERSION } from '../../src/services/sqlite/connection.js';

function obs(overrides: Partial<Parameters<SessionStore['storeObservations']>[2][number]> = {}) {
  return {
    type: 'discovery',
    title: 'Test Observation',
    subtitle: 'Test Subtitle',
    facts: ['fact1'],
    narrative: 'Test narrative content',
    concepts: ['concept1'],
    files_read: [],
    files_modified: [],
    ...overrides,
  };
}

function summary(overrides: Partial<NonNullable<Parameters<SessionStore['storeObservations']>[3]>> = {}) {
  return {
    request: 'req',
    investigated: 'inv',
    learned: 'learn',
    completed: 'done',
    next_steps: 'next',
    notes: 'notes' as string | null,
    ...overrides,
  };
}

describe('SessionStore.storeObservations', () => {
  let store: SessionStore;

  beforeEach(() => {
    store = new SessionStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  function session(memorySessionId: string): string {
    const id = store.createSDKSession(`content-${memorySessionId}`, 'project', 'prompt');
    store.updateMemorySessionId(id, memorySessionId);
    return memorySessionId;
  }

  it('stores N observations atomically with null summaryId when no summary', () => {
    const inputs = [
      obs({ title: 'A', narrative: 'a' }),
      obs({ title: 'B', narrative: 'b' }),
      obs({ title: 'C', narrative: 'c' }),
    ];

    const result = store.storeObservations(session('mem-tx'), 'project', inputs, null, undefined, 0, 1700000000000);

    expect(result.observationIds.length).toBe(3);
    expect(result.summaryId).toBeNull();
    expect(result.createdAtEpoch).toBe(1700000000000);
  });

  it('shares one timestamp across the whole batch', () => {
    const inputs = [obs({ title: 'A', narrative: 'a' }), obs({ title: 'B', narrative: 'b' })];
    store.storeObservations(session('mem-ts'), 'project', inputs, null, undefined, 0, 1700000000000);

    const epochs = store.db.prepare('SELECT DISTINCT created_at_epoch FROM observations').all() as Array<{ created_at_epoch: number }>;
    expect(epochs.length).toBe(1);
    expect(epochs[0].created_at_epoch).toBe(1700000000000);
  });

  it('stores observations + summary together with a retrievable summary', () => {
    const result = store.storeObservations(
      session('mem-with-summary'),
      'project',
      [obs({ title: 'A', narrative: 'a' })],
      summary({ request: 'do the thing' })
    );

    expect(result.summaryId).not.toBeNull();
    expect(store.getSummaryForSession('mem-with-summary')?.request).toBe('do the thing');
  });

  it('handles an empty observations array', () => {
    const result = store.storeObservations(session('mem-empty'), 'project', [], null);
    expect(result.observationIds.length).toBe(0);
    expect(result.summaryId).toBeNull();
  });

  it('handles summary-only (no observations)', () => {
    const result = store.storeObservations(session('mem-summary-only'), 'project', [], summary());
    expect(result.observationIds.length).toBe(0);
    expect(result.summaryId).not.toBeNull();
  });

  it('commits tool-use identity with a summary-only or empty result', () => {
    const summarySession = session('mem-summary-terminal');
    const emptySession = session('mem-empty-terminal');
    const identity = (contentSessionId: string, toolUseId: string) => ({
      platformSource: 'claude', contentSessionId, toolUseIds: [toolUseId],
    });
    store.storeObservations(summarySession, 'project', [], summary(), undefined, 0, undefined, undefined, {
      committedToolUses: identity('content-mem-summary-terminal', 'toolu_summary'),
    });
    store.storeObservations(emptySession, 'project', [], null, undefined, 0, undefined, undefined, {
      committedToolUses: identity('content-mem-empty-terminal', 'toolu_empty'),
    });
    expect(store.hasCommittedToolUse('claude', 'content-mem-summary-terminal', 'toolu_summary')).toBe(true);
    expect(store.hasCommittedToolUse('claude', 'content-mem-empty-terminal', 'toolu_empty')).toBe(true);
    expect(store.hasCommittedToolUse('codex', 'content-mem-empty-terminal', 'toolu_empty')).toBe(false);
  });

  it('rolls back observations when a terminal marker cannot be written', () => {
    const memorySessionId = session('mem-marker-rollback');
    store.db.run(`
      CREATE TRIGGER reject_terminal_marker BEFORE INSERT ON committed_observation_tool_uses
      BEGIN SELECT RAISE(ABORT, 'marker write failed'); END
    `);
    expect(() => store.storeObservations(memorySessionId, 'project', [obs()], null,
      undefined, 0, undefined, undefined, {
        committedToolUses: {
          platformSource: 'claude', contentSessionId: 'content-mem-marker-rollback',
          toolUseIds: ['toolu_rollback'],
        },
      })).toThrow('marker write failed');
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM observations WHERE memory_session_id = ?')
      .get(memorySessionId) as { n: number }).n).toBe(0);
    expect(store.hasCommittedToolUse('claude', 'content-mem-marker-rollback', 'toolu_rollback')).toBe(false);
  });

  it('recreates the terminal ledger when opening a prior schema', () => {
    const db = store.db;
    db.run('DROP TABLE committed_observation_tool_uses');
    db.run('DELETE FROM schema_versions WHERE version = 70');
    db.run('PRAGMA user_version = 69');
    store = new SessionStore(db);
    store.markCommittedToolUses({
      platformSource: 'claude', contentSessionId: 'prior-session', toolUseIds: ['toolu_prior'],
    });
    expect(store.hasCommittedToolUse('claude', 'prior-session', 'toolu_prior')).toBe(true);
    expect((db.prepare('SELECT MAX(version) AS version FROM schema_versions').get() as { version: number }).version).toBe(LATEST_SCHEMA_VERSION);
  });

  it('applies promptNumber to every observation in the batch', () => {
    store.storeObservations(
      session('mem-prompt'),
      'project',
      [obs({ title: 'A', narrative: 'a' }), obs({ title: 'B', narrative: 'b' })],
      null,
      7
    );

    const rows = store.db.prepare('SELECT prompt_number FROM observations WHERE memory_session_id = ?').all('mem-prompt') as Array<{ prompt_number: number }>;
    expect(rows.length).toBe(2);
    expect(rows.every(r => r.prompt_number === 7)).toBe(true);
  });

  it('updateDiscoveryTokens back-patches observations and the summary', () => {
    const result = store.storeObservations(
      session('mem-backfill'),
      'project',
      [obs({ title: 'A', narrative: 'a' }), obs({ title: 'B', narrative: 'b' })],
      summary(),
      1,
      0
    );

    store.updateDiscoveryTokens(result.observationIds, result.summaryId, 4096);

    const obsRows = store.db.prepare('SELECT discovery_tokens FROM observations WHERE memory_session_id = ?').all('mem-backfill') as Array<{ discovery_tokens: number }>;
    expect(obsRows.length).toBe(2);
    expect(obsRows.every(r => r.discovery_tokens === 4096)).toBe(true);

    const summaryRow = store.db.prepare('SELECT discovery_tokens FROM session_summaries WHERE id = ?').get(result.summaryId) as { discovery_tokens: number };
    expect(summaryRow.discovery_tokens).toBe(4096);
  });

  it('updateDiscoveryTokens is a no-op with no rows to patch', () => {
    expect(() => store.updateDiscoveryTokens([], null, 4096)).not.toThrow();
  });

  it('insertedObservationIds excludes a row deduplicated onto an earlier turn', () => {
    const mem = session('mem-dedup-insert');
    const duplicate = obs({ title: 'Same', narrative: 'same' });

    const first = store.storeObservations(mem, 'project', [duplicate], null, 1);
    expect(first.insertedObservationIds).toEqual(first.observationIds);

    const second = store.storeObservations(mem, 'project', [duplicate], null, 2);
    expect(second.observationIds).toEqual(first.observationIds);
    expect(second.insertedObservationIds).toEqual([]);
  });
  it('prepares a turn\'s statements once, not on every stored turn', () => {
    const mem = session('mem-cached-statements');
    let toolUse = 0;
    const turn = (promptNumber: number, observations: ReturnType<typeof obs>[]) => {
      const stored = store.storeObservations(
        mem, 'project', observations, summary(), promptNumber, 0,
        undefined, undefined, {
          committedToolUses: { platformSource: 'claude', contentSessionId: 'content-mem-cached-statements', toolUseIds: [`toolu_${++toolUse}`] },
        });
      store.updateDiscoveryTokens(stored.observationIds, stored.summaryId, 100 + toolUse);
      return stored;
    };
    // Two stops cover insert, exact retry, same-title merge, files, receipt and usage updates.
    const stops = (promptNumber: number, title: string) => {
      turn(promptNumber, [obs({ title, narrative: title, files_read: ['a.ts'] }), obs({ title: `${title} tuple`, narrative: 'a\x00b' })]);
      turn(promptNumber, [obs({ title, narrative: title, files_read: ['a.ts'] }), obs({ title: `${title} tuple`, narrative: 'a\x00b' }), obs({ title, narrative: `${title} again` })]);
    };
    // The statements the cache owns. reinforceObservation (reinforcement_dates) and findTier0Canonical
    // (title_norm_key) live in other modules and are left out on purpose.
    const cachedTurnSql = [
      /INSERT OR IGNORE INTO committed_observation_tool_uses/,
      /INSERT OR IGNORE INTO observation_files/,
      /FROM sdk_sessions WHERE memory_session_id/,
      /INSERT INTO observations/,
      /FROM observations WHERE memory_session_id = \? AND content_hash = \?/,
      /UPDATE observations SET occurrence_count/,
      /INSERT INTO session_summaries/,
      /UPDATE observations SET discovery_tokens/,
      /UPDATE session_summaries SET discovery_tokens/,
    ];
    const preparedTurnSql = (spy: ReturnType<typeof spyOn>) => spy.mock.calls.map(([sql]) => String(sql))
      .filter(sql => cachedTurnSql.some(pattern => pattern.test(sql)));

    // Tier-0 merges run only with dedup on.
    const savedDedup = process.env.MEMINDEX_DEDUP_ENABLED;
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const firstSpy = spyOn(store.db, 'prepare');
    try {
      stops(1, 'First');
      // Every listed statement is reached, so the check below covers each of them.
      const firstSql = preparedTurnSql(firstSpy);
      expect(cachedTurnSql.filter(pattern => !firstSql.some(sql => pattern.test(sql))).map(String)).toEqual([]);
    } finally {
      firstSpy.mockRestore();
    }

    const prepareSpy = spyOn(store.db, 'prepare');
    try {
      stops(2, 'Second');
      expect(preparedTurnSql(prepareSpy)).toEqual([]);
    } finally {
      prepareSpy.mockRestore();
      if (savedDedup === undefined) delete process.env.MEMINDEX_DEDUP_ENABLED; else process.env.MEMINDEX_DEDUP_ENABLED = savedDedup;
    }
    expect(store.hasCommittedToolUse('claude', 'content-mem-cached-statements', `toolu_${toolUse}`)).toBe(true);
    const merged = store.db.prepare("SELECT occurrence_count FROM observations WHERE memory_session_id = ? AND title = 'Second' ORDER BY id LIMIT 1").get(mem) as { occurrence_count: number };
    expect(merged.occurrence_count).toBe(2);
  });
});
