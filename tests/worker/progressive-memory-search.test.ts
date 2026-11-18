import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { ProgressiveMemorySearch } from '../../src/services/worker/ProgressiveMemorySearch.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { progressiveSearchToolResult, PROGRESSIVE_RESPONSE_BYTES, type MemoryIndexRow } from '../../src/shared/progressive-search.js';

describe('progressive worker search with real SQLite fixtures', () => {
  let db: Database;
  let store: SessionStore;
  let manager: SearchManager;
  let progressive: ProgressiveMemorySearch;
  let authId: string;
  let unrelatedId: string;
  const project = 'progressive-fixture';
  const epoch = Date.UTC(2026, 9, 8, 12, 0, 0);

  function seed(target: string, title: string, narrative: string, timestamp: number): string {
    const memory = store.getOrCreateManualSession(target);
    return String(store.storeObservation(memory, target, {
      type: 'decision', title, subtitle: null, narrative, facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, timestamp).id);
  }

  beforeEach(() => {
    db = new Database(':memory:');
    store = new SessionStore(db);
    manager = new SearchManager(new SessionSearch(db), store, null, new FormattingService(), new TimelineService());
    progressive = new ProgressiveMemorySearch(manager, store);
    seed(project, 'Authentication retry context', 'PRIVATE_CONTEXT_BODY', epoch - 1000);
    authId = seed(project, 'Authentication expiry fixed', 'PRIVATE_AUTH_BODY ' + '😀'.repeat(10_000), epoch);
    seed(project, 'Authentication tied sibling', 'PRIVATE_TIED_BODY', epoch);
    seed(project, 'Unrelated gardening', 'PRIVATE_GARDEN_BODY', epoch + 1000);
    unrelatedId = seed('another-project', 'Authentication elsewhere', 'PRIVATE_OTHER_BODY', epoch);
  });

  afterEach(() => db.close());

  it('keeps platform scope through index, timeline and detail hydration', async () => {
    const id = store.createSDKSession('platform-host', project, 'foreign prompt', undefined, 'codex');
    store.updateMemorySessionId(id, 'platform-memory');
    store.storeObservation('platform-memory', project, {
      type: 'decision', title: 'Authentication foreign platform', subtitle: null, narrative: 'FOREIGN_BODY',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, epoch);
    store.storeSummary('platform-memory', project, { request: 'FOREIGN_SUMMARY', investigated: '', learned: '', completed: '', next_steps: '', notes: null }, 1, 0, epoch);
    const prompt = store.saveUserPrompt('platform-host', 1, 'FOREIGN_PROMPT', id);
    db.prepare('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?').run(epoch, prompt);
    const first = await progressive.run({ query: 'authentication', project, mode: 'guided' }, 'platform-scope', [project], 'claude');
    expect(JSON.stringify(first)).not.toContain('foreign platform');
    const second = await progressive.run({ continuation: first.continuation!, selectedIds: [authId] }, 'platform-scope', [project], 'claude');
    expect(JSON.stringify(second)).not.toContain('FOREIGN_');
    expect(JSON.stringify(second)).not.toContain('foreign platform');
    await expect(progressive.run({ continuation: second.continuation!, selectedIds: [authId] }, 'platform-scope', [project], 'codex')).rejects.toThrow('different memory scope');
    const third = await progressive.run({ continuation: second.continuation!, selectedIds: [authId] }, 'platform-scope', [project], 'claude');
    expect(third.observations[0].content).toContain('PRIVATE_AUTH_BODY');
  });

  it('discloses no narratives until selected context reaches step 3', async () => {
    const first = await progressive.run({ query: 'authentication', project, mode: 'guided' });
    expect(first.step).toBe(1);
    expect(first.continuation).toMatch(/^ms_[A-Za-z0-9_-]{24}$/);
    expect(first.index.some(row => row.id === authId)).toBe(true);
    expect(first.index.some(row => row.id === unrelatedId)).toBe(false);
    expect(JSON.stringify(first)).not.toContain('PRIVATE_');
    expect(first.next?.instruction).toContain('step 2 of 3');
    const second = await progressive.run({ continuation: first.continuation!, selectedIds: [authId] });
    expect(second.step).toBe(2);
    expect(second.index.some(row => row.title === 'Authentication tied sibling')).toBe(true);
    expect(JSON.stringify(second)).not.toContain('PRIVATE_');
    const third = await progressive.run({ continuation: second.continuation!, selectedIds: [authId] });
    expect(third.step).toBe(3);
    expect(third.observations).toHaveLength(1);
    expect(third.observations[0].content).toContain('PRIVATE_AUTH_BODY');
    expect(third.observations[0].truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(third))).toBeLessThanOrEqual(PROGRESSIVE_RESPONSE_BYTES);
  });

  it('rejects skipped steps, undisclosed IDs, changed scope and tampered tokens', async () => {
    await expect(progressive.run({ query: 'authentication', selectedIds: [authId] })).rejects.toThrow('preceding step');
    const first = await progressive.run({ query: 'authentication', project });
    await expect(progressive.run({ continuation: first.continuation!, selectedIds: [unrelatedId] })).rejects.toThrow('not disclosed');
    await expect(progressive.run({ continuation: first.continuation!, selectedIds: [authId] }, 'different-scope')).rejects.toThrow('different memory scope');
    await expect(progressive.run({ continuation: first.continuation!.slice(0, -5) + 'AAAAA', selectedIds: [authId] })).rejects.toMatchObject({ code: 'invalid_continuation' });
    await expect(progressive.run({ continuation: first.continuation!, selectedIds: [authId], project: 'another-project' })).rejects.toThrow('original search options');
  });

  it('auto mode performs bounded index, context and a selected fetch', async () => {
    const response = await progressive.run({ query: 'authentication', project, mode: 'auto', limit: 8, maxDetails: 2 });
    expect(response.complete).toBe(true);
    expect(response.trace.map(row => row.operation)).toEqual(['search', 'timeline', 'fetch']);
    expect(response.observations.length).toBeLessThanOrEqual(2);
    expect(response.observations.every(row => row.project === project)).toBe(true);
    expect(response.observations.some(row => row.content.includes('PRIVATE_OTHER_BODY'))).toBe(false);
  });

  it('uses the stored matching project for timeline context across checkout aliases', async () => {
    const first = await progressive.run({ query: 'authentication', project: 'checkout-new' }, 'checkout-scope', ['checkout-new', project]);
    expect(first.index.some(row => row.id === authId)).toBe(true);
    const second = await progressive.run({ continuation: first.continuation!, selectedIds: [authId] }, 'checkout-scope');
    expect(second.index.some(row => row.title === 'Authentication tied sibling')).toBe(true);
    expect(second.index.every(row => row.project === project)).toBe(true);
  });

  it('bounds each SQLite timeline UNION arm before merging its candidates', () => {
    for (let i = 0; i < 300; i++) seed(project, `Timeline filler ${i}`, '', epoch + 10_000 + i);
    const prepare = spyOn(db, 'prepare');
    let statements: string[];
    try {
      const anchor: MemoryIndexRow = {
        id: authId, kind: 'observation', project, title: 'Authentication expiry fixed', createdAt: epoch, type: 'decision',
      };
      const timeline = progressive as unknown as { timeline(anchor: MemoryIndexRow, before: number, after: number): MemoryIndexRow[] };
      expect(timeline.timeline(anchor, 2, 2).length).toBeLessThanOrEqual(5);
      statements = prepare.mock.calls.map(([sql]) => sql).filter(sql => sql.includes('WITH memory_index AS'));
    } finally {
      prepare.mockRestore();
    }
    expect(statements).toHaveLength(2);
    for (const sql of statements) {
      type PlanRow = { id: number; parent: number; detail: string };
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(
        ...Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => null),
      ) as PlanRow[];
      const descendants = (id: number): PlanRow[] => plan.filter(row => row.parent === id)
        .flatMap(row => [row, ...descendants(row.id)]);
      const arms = plan.filter(row => row.detail === 'LEFT-MOST SUBQUERY' || row.detail === 'UNION ALL');
      expect(arms).toHaveLength(3);
      // A separate co-routine prevents SQLite from flattening an arm into the
      // unbounded project-wide UNION before applying the outer window limit.
      expect(arms.filter(arm => descendants(arm.id).some(row => row.detail.startsWith('CO-ROUTINE (subquery-')))).toHaveLength(3);
    }
  });

  it('preserves mixed-kind timeline ties, project scope and asymmetric windows', () => {
    const memory = store.getOrCreateManualSession(project);
    const summaryId = store.storeSummary(memory, project, {
      request: 'Tied summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch).id;
    const session = db.prepare('SELECT id, content_session_id FROM sdk_sessions WHERE memory_session_id = ?').get(memory) as {
      id: number; content_session_id: string;
    };
    const promptId = store.saveUserPrompt(session.content_session_id, 1, 'Tied prompt', session.id);
    db.prepare('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?').run(epoch, promptId);
    const ordered: MemoryIndexRow[] = [
      { id: String(Number(authId) - 1), kind: 'observation', project, title: 'Authentication retry context', createdAt: epoch - 1000, type: 'decision' },
      { id: authId, kind: 'observation', project, title: 'Authentication expiry fixed', createdAt: epoch, type: 'decision' },
      { id: String(Number(authId) + 1), kind: 'observation', project, title: 'Authentication tied sibling', createdAt: epoch, type: 'decision' },
      { id: `P${promptId}`, kind: 'prompt', project, title: 'Tied prompt', createdAt: epoch, type: null },
      { id: `S${summaryId}`, kind: 'summary', project, title: 'Tied summary', createdAt: epoch, type: null },
      { id: String(Number(authId) + 2), kind: 'observation', project, title: 'Unrelated gardening', createdAt: epoch + 1000, type: 'decision' },
    ];
    const timeline = progressive as unknown as { timeline(anchor: MemoryIndexRow, before: number, after: number): MemoryIndexRow[] };
    for (const index of [0, 1, 3, 4, 5]) {
      const anchor = { ...ordered[index], project: project.toUpperCase() };
      for (const [before, after] of [[3, 3], [1, 3], [3, 1], [0, 2], [2, 0]]) {
        expect(timeline.timeline(anchor, before, after)).toEqual([
          ...ordered.slice(Math.max(0, index - before), index), anchor, ...ordered.slice(index + 1, index + 1 + after),
        ]);
      }
    }
  });

  it('keeps a strongly matching summary when observations fill their entire candidate budget', async () => {
    const memory = store.getOrCreateManualSession(project);
    const summary = store.storeSummary(memory, project, {
      request: 'Authentication token expiry', investigated: 'SUMMARY_DETAIL', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch).id;
    const weak = Array.from({ length: 20 }, (_, i) => {
      const id = seed(project, `Authentication generic item ${i}`, 'WEAK_OBSERVATION', epoch - 1000 - i);
      return store.getObservationById(Number(id))!;
    });
    const summaryRow = store.getSessionSummariesByIds([summary])[0];
    const adapterManager = { search: async () => ({ observations: weak, sessions: [summaryRow], prompts: [] }) } as unknown as SearchManager;
    const adapter = new ProgressiveMemorySearch(adapterManager, store);
    const first = await adapter.run({ query: 'Authentication token expiry', project, limit: 20 });
    expect(first.index).toHaveLength(20);
    expect(first.index[0].id).toBe(`S${summary}`);
    const auto = await adapter.run({ query: 'Authentication token expiry', project, limit: 20, mode: 'auto', maxDetails: 1 });
    expect(auto.observations[0].id).toBe(`S${summary}`);
    expect(auto.observations[0].content).toContain('SUMMARY_DETAIL');
  });

  for (const kind of ['observation', 'summary'] as const) for (const limit of [1, 2, 20]) {
    it(`keeps a matching ${kind} when prompts fill the index limit of ${limit}`, async () => {
      const title = 'Authentication token expiry';
      const memory = store.getOrCreateManualSession(project);
      const observation = store.getObservationById(Number(authId))!;
      const summaryId = store.storeSummary(memory, project, {
        request: 'Authentication expiry', investigated: 'SUMMARY_DETAIL', learned: '', completed: '', next_steps: '', notes: null,
      }, 1, 0, epoch).id;
      const summary = store.getSessionSummariesByIds([summaryId])[0];
      const adapterManager = { search: async () => ({
        observations: kind === 'observation' ? [observation] : [],
        sessions: kind === 'summary' ? [summary] : [],
        prompts: Array.from({ length: limit }, (_, i) => ({
          id: 999 + i, project, prompt_text: title, created_at_epoch: epoch,
        })),
      }) } as unknown as SearchManager;
      const result = await new ProgressiveMemorySearch(adapterManager, store).run({ mode: 'auto',
        query: title, project, limit, maxDetails: 1, depthBefore: 0, depthAfter: 0,
      });
      expect(result.step).toBe(3);
      expect(result.observations).toHaveLength(1);
      expect(result.observations[0].id).toBe(kind === 'observation' ? authId : `S${summaryId}`);
    });
  }

  it('uses the detail selector prefix rule when protecting a memory from prompts', async () => {
    const id = seed(project, 'Authenticating requests', 'PREFIX_MATCH_DETAIL', epoch);
    const adapterManager = { search: async () => ({
      observations: [store.getObservationById(Number(id))!], sessions: [],
      prompts: [{ id: 999, project, prompt_text: 'Authentication', created_at_epoch: epoch }],
    }) } as unknown as SearchManager;
    const result = await new ProgressiveMemorySearch(adapterManager, store).run({ mode: 'auto',
      query: 'authentication', project, limit: 1, maxDetails: 1, depthBefore: 0, depthAfter: 0,
    });
    expect(result.step).toBe(3);
    expect(result.observations.map(row => row.id)).toEqual([id]);
  });

  it('does not prioritize a memory that matches only the query stop words', async () => {
    const id = seed(project, 'What did we do for the garden', 'STOP_WORD_ONLY_DETAIL', epoch);
    const adapterManager = { search: async () => ({
      observations: [store.getObservationById(Number(id))!], sessions: [],
      prompts: [{ id: 999, project, prompt_text: 'What did we do for the authentication expiry', created_at_epoch: epoch }],
    }) } as unknown as SearchManager;
    const result = await new ProgressiveMemorySearch(adapterManager, store).run({ mode: 'auto',
      query: 'what did we do for the authentication expiry', project, limit: 1,
    });
    expect(result.step).toBe(1);
    expect(result.index.map(row => row.id)).toEqual(['P999']);
    expect(result.observations).toEqual([]);
  });

  it('does not prioritize a title match beyond the bounded index title', async () => {
    const id = seed(project, `${'Garden '.repeat(40)}authentication`, 'TRUNCATED_TITLE_DETAIL', epoch);
    const adapterManager = { search: async () => ({
      observations: [store.getObservationById(Number(id))!], sessions: [],
      prompts: [{ id: 999, project, prompt_text: 'Authentication expiry', created_at_epoch: epoch }],
    }) } as unknown as SearchManager;
    const result = await new ProgressiveMemorySearch(adapterManager, store).run({ mode: 'auto',
      query: 'authentication expiry', project, limit: 1,
    });
    expect(result.step).toBe(1);
    expect(result.index.map(row => row.id)).toEqual(['P999']);
    expect(result.observations).toEqual([]);
  });

  it('does not displace a matching prompt with an unrelated observation', async () => {
    const id = seed(project, 'Gardening notes', 'UNRELATED_BODY', epoch);
    const adapterManager = { search: async () => ({
      observations: [store.getObservationById(Number(id))!], sessions: [],
      prompts: [{ id: 999, project, prompt_text: 'Authentication expiry', created_at_epoch: epoch }],
    }) } as unknown as SearchManager;
    const result = await new ProgressiveMemorySearch(adapterManager, store).run({ mode: 'auto',
      query: 'Authentication expiry', project, limit: 1,
    });
    expect(result.step).toBe(1);
    expect(result.index.map(row => row.id)).toEqual(['P999']);
    expect(result.observations).toEqual([]);
  });

  it('keeps prompt-only matches visible without trying to fetch prompt details', async () => {
    const adapterManager = { search: async () => ({
      observations: [], sessions: [],
      prompts: [{ id: 999, project, prompt_text: 'Authentication expiry', created_at_epoch: epoch }],
    }) } as unknown as SearchManager;
    const result = await new ProgressiveMemorySearch(adapterManager, store).run({ mode: 'auto',
      query: 'Authentication expiry', project, limit: 1,
    });
    expect(result.step).toBe(1);
    expect(result.index.map(row => row.id)).toEqual(['P999']);
    expect(result.observations).toEqual([]);
  });

  it('reranks semantic candidates beyond the requested limit before cutting the index (#4865)', async () => {
    const target = 'candidate-limit-fixture';
    const query = 'Authentication token expiry correction';
    const recent = Date.now() - 60_000;
    const ids = [...Array.from({ length: 5 }, (_, i) => `Authentication notes ${i}`), query]
      .map((title, i) => seed(target, title, `CANDIDATE_BODY_${i}`, recent + i));
    const exactId = ids[5];
    const chroma = {
      queryChroma: async () => ({
        ids: ids.map(Number),
        distances: ids.map((_, i) => 0.1 + i * 0.01),
        metadatas: ids.map((id, i) => ({ sqlite_id: Number(id), doc_type: 'observation', project: target, created_at_epoch: recent + i })),
      }),
    };
    const semantic = new ProgressiveMemorySearch(
      new SearchManager(new SessionSearch(db), store, chroma as any, new FormattingService(), new TimelineService()),
      store,
    );
    const guided = await semantic.run({ query, project: target, mode: 'guided', limit: 5 });
    expect(guided.index).toHaveLength(5);
    expect(guided.index[0].id).toBe(exactId);
    const auto = await semantic.run({ query, project: target, mode: 'auto', limit: 5, maxDetails: 1, depthBefore: 0, depthAfter: 0 });
    expect(auto.observations[0].id).toBe(exactId);
  });

  it('returns the same curated text from the HTTP worker route without duplicate internal state', async () => {
    const app = express();
    app.use(express.json());
    new SearchRoutes(manager).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const address = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${address.port}/api/mem-search`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'authentication', project, mode: 'auto' }),
      });
      const payload = await response.json() as any;
      const expected = await progressive.run({ query: 'authentication', project, mode: 'auto' });
      expect(payload).toEqual(progressiveSearchToolResult(expected));
      expect(payload.structuredContent).toBeUndefined();
      expect(payload.content[0].text).toStartWith('mem-search step 3 of 3');
      const invalid = await fetch(`http://127.0.0.1:${address.port}/api/mem-search`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'authentication', limit: 1000 }),
      });
      const error = await invalid.json() as any;
      expect(error.isError).toBe(true);
      expect(error.content[0].text).toContain('limit must be an integer');
      expect(() => JSON.parse(error.content[0].text)).toThrow();
      const session = store.createSDKSession('http-platform-host', project, 'foreign prompt', undefined, 'codex');
      store.updateMemorySessionId(session, 'http-platform-memory');
      store.storeObservation('http-platform-memory', project, {
        type: 'decision', title: 'Authentication foreign platform', subtitle: null, narrative: 'FOREIGN_HTTP_BODY',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1, 0, epoch);
      for (const source of ['claude-code', 'codex']) {
        const scopedResponse = await fetch(`http://127.0.0.1:${address.port}/api/mem-search`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: 'authentication', project, mode: 'guided', platformSource: source }),
        });
        const scopedPayload = await scopedResponse.json() as any;
        expect(scopedResponse.status).toBe(200);
        expect(scopedPayload.isError).not.toBe(true);
        expect(scopedPayload.content[0].text.includes('Authentication foreign platform')).toBe(source === 'codex');
      }

    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('preserves JSON examples in selected SQLite narratives and the HTTP text response', async () => {
    const target = 'literal-json-fixture';
    const bodies = ['{"timeoutSeconds":30}', '["use staging"]'];
    const ids = bodies.map((body, index) => seed(target, `Literal JSON example ${index}`, body, epoch + index));
    const first = await progressive.run({ query: 'Literal JSON', project: target });
    const second = await progressive.run({ continuation: first.continuation!, selectedIds: ids });
    const third = await progressive.run({ continuation: second.continuation!, selectedIds: ids });
    const selected = progressiveSearchToolResult(third).content[0].text;
    for (const body of bodies) expect(selected).toContain(body);
    expect(selected).not.toContain('No readable memory details');
    const app = express(); app.use(express.json()); new SearchRoutes(manager).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const address = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${address.port}/api/mem-search`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'Literal JSON', project: target, mode: 'auto', maxDetails: 2 }),
      });
      const payload = await response.json() as { content: Array<{ type: string; text: string }>; structuredContent?: unknown };
      expect(response.status).toBe(200);
      expect(payload.structuredContent).toBeUndefined();
      for (const body of bodies) expect(payload.content[0].text).toContain(body);
      expect(() => JSON.parse(payload.content[0].text)).toThrow();
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
