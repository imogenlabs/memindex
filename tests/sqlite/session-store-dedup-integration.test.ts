import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { mainAgentRowSql } from '../../src/shared/subagent-predicate.js';
import { createHash } from 'node:crypto';

const ENV_KEYS = ['MEMINDEX_DEDUP_ENABLED', 'MEMINDEX_DEDUP_MIN_PROJECT_DOCS', 'MEMINDEX_DEDUP_MAX_SCAN'] as const;
const saved: Record<string, string | undefined> = {};

function obs(title: string, narrative = 'n') {
  return { type: 'discovery', title, subtitle: null as string | null, facts: [] as string[], narrative, concepts: [] as string[], files_read: [] as string[], files_modified: [] as string[] };
}

describe('storeObservation dedup integration (#3038)', () => {
  let store: any;
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    store = new SessionStore(':memory:');
  });
  afterEach(() => {
    store.close();
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  function session(mem: string, project = 'p', platformSource?: string): string {
    const id = store.createSDKSession(`content-${mem}`, project, 'prompt', undefined, platformSource);
    store.updateMemorySessionId(id, mem);
    return mem;
  }
  const rowCount = (project = 'p') => (store.db.prepare('SELECT COUNT(*) c FROM observations WHERE project = ?').get(project) as any).c;
  const candCount = () => (store.db.prepare('SELECT COUNT(*) c FROM observation_dedup_candidates').get() as any).c;

  it('Tier-0 keeps main-agent and subagent rows apart, so main-agent work never hides in a subagent row (#3310)', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const t = Date.now();
    const sub = store.storeObservation(session('s1'), 'p', { ...obs('Fixed the flaky test'), agent_id: 'agent-1', agent_type: 'Explore' }, 1, 0, t);
    const main = store.storeObservation(session('s2'), 'p', obs('fixed the flaky test.'), 1, 0, t + 1000);
    expect(main.id).not.toBe(sub.id);
    expect(main.mergedIntoExisting).toBe(false);
    const mainAgentIds = (store.db.prepare(`SELECT id FROM observations o WHERE ${mainAgentRowSql('o')}`).all() as { id: number }[]).map(r => r.id);
    expect(mainAgentIds).toEqual([main.id]);

    const sub2 = store.storeObservation(session('s3'), 'p', { ...obs('FIXED the flaky test!'), agent_id: 'agent-2', agent_type: 'Plan' }, 1, 0, t + 2000);
    expect(sub2.id).toBe(sub.id);
    const seat = store.storeObservation(session('s4'), 'p', { ...obs('Fixed the flaky test'), agent_id: 'seat-1' }, 1, 0, t + 3000);
    expect(seat.id).toBe(main.id);
  });

  it('Tier-0: collapses a normalized-equal title across sessions and bumps occurrence_count', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const t = Date.now();
    const a = store.storeObservation(session('s1'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
    const b = store.storeObservation(session('s2'), 'p', obs('on-demand checkpoint'), 1, 0, t + 1000);
    expect(b.id).toBe(a.id);
    expect(rowCount()).toBe(1);
    const occ = (store.db.prepare('SELECT occurrence_count FROM observations WHERE id = ?').get(a.id) as any).occurrence_count;
    expect(occ).toBe(2);
  });

  it('Tier-0: keeps a legacy seconds row newer than a millisecond row, so the canonical row stays the oldest', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const title = 'Warm the cache';
    const oldestMs = Date.UTC(2023, 0, 1);
    const legacyMs = Date.UTC(2025, 0, 1);
    const first = store.storeObservation(session('s1'), 'p', obs(title), 1, 0, oldestMs);
    // A revision that authored its own row, then was stored before the millisecond epoch.
    const legacy = store.storeObservation(session('s2'), 'p', obs(title), 1, 0, legacyMs, undefined, { skipTitleDedup: true });
    store.db.run('UPDATE observations SET created_at_epoch = ? WHERE id = ?', [legacyMs / 1000, legacy.id]);
    // The next duplicate belongs to the oldest row; raw seconds sort below every millisecond row.
    const merged = store.storeObservation(session('s3'), 'p', obs(title), 1, 0, Date.now());
    expect(merged.id).toBe(first.id);
    expect(merged.mergedIntoExisting).toBe(true);
    const counts = store.db
      .query('SELECT id, occurrence_count FROM observations ORDER BY id')
      .all() as { id: number; occurrence_count: number }[];
    expect(counts).toEqual([
      { id: first.id, occurrence_count: 2 },
      { id: legacy.id, occurrence_count: 1 },
    ]);
  });

  it('Tier-1: the candidate window reaches a legacy seconds row that is newer than a full millisecond window', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    process.env.MEMINDEX_DEDUP_MIN_PROJECT_DOCS = '2';
    process.env.MEMINDEX_DEDUP_MAX_SCAN = '2';
    const mem = session('s1');
    let t = Date.now() - 60_000;
    store.storeObservation(mem, 'p', obs('alpha bravo'), 1, 0, t++);
    store.storeObservation(mem, 'p', obs('charlie delta'), 1, 0, t++);
    // The newest memory of the project, stored before the millisecond epoch.
    const newest = Date.now();
    const legacy = store.storeObservation(mem, 'p', obs('build the worker service module'), 1, 0, newest, undefined, {
      skipTitleDedup: true,
    });
    store.db.run('UPDATE observations SET created_at_epoch = ? WHERE id = ?', [Math.floor(newest / 1000), legacy.id]);
    const reorder = store.storeObservation(mem, 'p', obs('worker build the service module'), 1, 0, newest + 1000);
    expect(reorder.id).not.toBe(legacy.id); // a reorder is not a Tier-0 exact match
    const cand = store.db.prepare(
      'SELECT method, status FROM observation_dedup_candidates WHERE observation_id = ? AND duplicate_of_id = ?'
    ).get(reorder.id, legacy.id) as any;
    expect(cand?.method).toBe('idf_cosine');
    expect(cand?.status).toBe('pending');
  });

  it('Tier-0 never merges different code identifiers whose punctuation normalizes alike', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const a = store.storeObservation(session('code-a'), 'p', obs('Fix src/parser.ts'), 1);
    const b = store.storeObservation(session('code-b'), 'p', obs('Fix src parser ts'), 1);
    expect(b.id).not.toBe(a.id);
    expect(b.mergedIntoExisting).toBe(false);
    expect(rowCount()).toBe(2);
    const retry = store.storeObservation(session('code-c'), 'p', obs('FIX SRC/PARSER.TS!'), 1);
    expect(retry.id).toBe(a.id);
    expect(rowCount()).toBe(2);
  });

  it('does not merge plain prose into a legacy punctuation-stripped code-title key', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const old = store.storeObservation(session('legacy-code'), 'p', obs('Fix foo_bar'), 1);
    const legacyKey = createHash('sha256').update(['p', 'claude', 'main', 'fix foo bar'].join('\0')).digest('hex').slice(0, 32);
    store.db.prepare('UPDATE observations SET title_norm_key = ? WHERE id = ?').run(legacyKey, old.id);
    const prose = store.storeObservation(session('new-prose'), 'p', obs('Fix foo bar'), 1);
    expect(prose.id).not.toBe(old.id);
    expect(prose.mergedIntoExisting).toBe(false);
    const proseAgain = store.storeObservation(session('new-prose-again'), 'p', obs('FIX foo bar!'), 1);
    expect(proseAgain.id).toBe(prose.id);
    expect(rowCount()).toBe(2);
  });

  it('preserves the position of an identifier when deduplicating opposite instructions', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const left = store.storeObservation(session('identifier-first'), 'p', obs('Use foo_bar instead of foo bar'), 1);
    const right = store.storeObservation(session('identifier-last'), 'p', obs('Use foo bar instead of foo_bar'), 1);
    expect(right.id).not.toBe(left.id);
    expect(right.mergedIntoExisting).toBe(false);
    expect(rowCount()).toBe(2);
    const repeat = store.storeObservation(session('identifier-repeat'), 'p', obs('USE foo_bar instead of foo bar!'), 1);
    expect(repeat.id).toBe(left.id);
    expect(rowCount()).toBe(2);
  });

  it('neither a Tier-0 merge NOR a content_hash retry grows token_df/doc_count (maintenance = real inserts only)', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const t = Date.now();
    store.storeObservation(session('s1'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
    const doc0 = (store.db.prepare("SELECT doc_count FROM dedup_meta WHERE project='p'").get() as any).doc_count;
    const df0 = (store.db.prepare("SELECT COUNT(*) c FROM token_df WHERE project='p'").get() as any).c;
    expect(doc0).toBe(1);
    expect(df0).toBeGreaterThan(0);

    store.storeObservation(session('s2'), 'p', obs('on-demand checkpoint'), 1, 0, t + 1000);
    store.storeObservation('s1', 'p', obs('On-Demand Checkpoint.'), 1, 0, t);

    const doc1 = (store.db.prepare("SELECT doc_count FROM dedup_meta WHERE project='p'").get() as any).doc_count;
    const df1 = (store.db.prepare("SELECT COUNT(*) c FROM token_df WHERE project='p'").get() as any).c;
    expect(doc1).toBe(doc0);
    expect(df1).toBe(df0);
    const occ = (store.db.prepare('SELECT occurrence_count FROM observations LIMIT 1').get() as any).occurrence_count;
    expect(occ).toBe(2);
  });

  it('Tier-0: does NOT collapse the same normalized title across DIFFERENT projects', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const t = Date.now();
    store.storeObservation(session('s1', 'p1'), 'p1', obs('Same Title'), 1, 0, t);
    store.storeObservation(session('s2', 'p2'), 'p2', obs('Same Title'), 1, 0, t + 1000);
    expect(rowCount('p1')).toBe(1);
    expect(rowCount('p2')).toBe(1);
  });

  it('disabled (default): normalized-equal cross-session titles both insert (byte-identical legacy behavior)', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'false';
    const t = Date.now();
    store.storeObservation(session('s1'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
    store.storeObservation(session('s2'), 'p', obs('on demand checkpoint'), 1, 0, t + 1000);
    expect(rowCount()).toBe(2);
    expect(candCount()).toBe(0);
  });

  it('Tier-1: persists a review-only candidate for a reorder near-dup once the corpus is warm', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    process.env.MEMINDEX_DEDUP_MIN_PROJECT_DOCS = '2';
    const mem = session('s1');
    let t = Date.now();
    store.storeObservation(mem, 'p', obs('alpha bravo charlie delta'), 1, 0, t++);
    store.storeObservation(mem, 'p', obs('echo foxtrot golf hotel'), 1, 0, t++);
    const r1 = store.storeObservation(mem, 'p', obs('build the worker service module'), 1, 0, t++);
    const r2 = store.storeObservation(mem, 'p', obs('worker build the service module'), 1, 0, t++);
    expect(r2.id).not.toBe(r1.id);
    const cand = store.db.prepare(
      'SELECT method, status FROM observation_dedup_candidates WHERE observation_id = ? AND duplicate_of_id = ?'
    ).get(r2.id, r1.id) as any;
    expect(cand?.method).toBe('idf_cosine');
    expect(cand?.status).toBe('pending');
  });

  it('storeObservations batch: collapses an intra-batch normalized-equal pair to one row', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const mem = session('s1');
    const res = store.storeObservations(mem, 'p', [obs('Foo Bar!'), obs('foo bar'), obs('Distinct One')], null, 1, 0, Date.now());
    expect(res.observationIds[0]).toBe(res.observationIds[1]);
    expect(rowCount()).toBe(2);
    const occ = (store.db.prepare('SELECT occurrence_count FROM observations WHERE id = ?').get(res.observationIds[0]) as any).occurrence_count;
    expect(occ).toBe(2);
  });

  it('storeObservations batch: disabled leaves legacy behavior (no collapse, no candidates)', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'false';
    const mem = session('s1');
    store.storeObservations(mem, 'p', [obs('Foo Bar!'), obs('foo bar')], null, 1, 0, Date.now());
    expect(rowCount()).toBe(2);
    expect(candCount()).toBe(0);
  });

  it('cold-start: below MIN_PROJECT_DOCS, Tier-1 is skipped (no candidates) but Tier-0 still merges', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    process.env.MEMINDEX_DEDUP_MIN_PROJECT_DOCS = '10';
    const mem = session('s1');
    let t = Date.now();
    const r1 = store.storeObservation(mem, 'p', obs('build the worker service module'), 1, 0, t++);
    store.storeObservation(mem, 'p', obs('worker build the service module'), 1, 0, t++);
    expect(candCount()).toBe(0);
    const dup = store.storeObservation(mem, 'p', obs('Build The Worker Service Module'), 1, 0, t++);
    expect(dup.id).toBe(r1.id);
  });

  it('Tier-0 is platform-scoped: a Codex observation never merges into a Claude row', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const t = Date.now();
    const claude = store.storeObservation(session('s1', 'p', 'claude'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
    const codex = store.storeObservation(session('s2', 'p', 'codex'), 'p', obs('on demand checkpoint'), 1, 0, t + 1000);
    expect(codex.id).not.toBe(claude.id);
    expect(codex.mergedIntoExisting).toBe(false);
    expect(rowCount()).toBe(2);
    const codexAgain = store.storeObservation(session('s3', 'p', 'codex'), 'p', obs('On demand checkpoint!'), 1, 0, t + 2000);
    expect(codexAgain.id).toBe(codex.id);
    expect(codexAgain.mergedIntoExisting).toBe(true);
  });

  it('flags each merged item so callers can skip the fanout (Chroma, SSE, alerts) for it', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const t = Date.now();
    store.storeObservation(session('s1'), 'p', obs('Checkpoint written'), 1, 0, t);
    const res = store.storeObservations(session('s2'), 'p', [obs('New fact'), obs('checkpoint written'), obs('new fact!')], null, 1, 0, t + 1000);
    expect(res.mergedIntoExisting).toEqual([false, true, true]);
    expect(res.observationIds[2]).toBe(res.observationIds[0]);
  });

  it('a content_hash retry is not reported as a merge', () => {
    process.env.MEMINDEX_DEDUP_ENABLED = 'true';
    const mem = session('s1');
    const t = Date.now();
    const first = store.storeObservation(mem, 'p', obs('Checkpoint written'), 1, 0, t);
    const retry = store.storeObservation(mem, 'p', obs('Checkpoint written'), 1, 0, t);
    expect(retry.id).toBe(first.id);
    expect(retry.mergedIntoExisting).toBe(false);
  });

  it('honors MEMINDEX_DEDUP_ENABLED from settings.json, not only the environment', () => {
    delete process.env.MEMINDEX_DEDUP_ENABLED;
    expect(store.isDedupEnabled()).toBe(false);
    const load = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      MEMINDEX_DEDUP_ENABLED: 'true',
    }));
    try {
      expect(store.isDedupEnabled()).toBe(true);
      const t = Date.now();
      const a = store.storeObservation(session('s1'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
      const b = store.storeObservation(session('s2'), 'p', obs('on-demand checkpoint'), 1, 0, t + 1000);
      expect(b.id).toBe(a.id);
    } finally {
      load.mockRestore();
    }
  });
});
