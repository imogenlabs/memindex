import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { addPin } from '../../src/services/sqlite/branch-memory.js';
import { readBranchPanel, readNoteBranches, branchPoolSize } from '../../src/services/context/BranchContext.js';
import { rankObservationsForBranch } from '../../src/services/worker/search/branch-ranking.js';
import { fetchServerContextRows } from '../../src/services/context/ServerContextRows.js';
import { ServerClient } from '../../src/services/hooks/server-client.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import type { ContextConfig } from '../../src/services/context/types.js';

let store: SessionStore | null = null;
afterEach(() => {
  store?.close();
  store = null;
});

function seed(notes: Array<{ title: string; branch: string | null; type?: string }>): number[] {
  store = new SessionStore(':memory:');
  const open = store;
  const session = open.createSDKSession('content-1', 'shop', 'prompt');
  open.ensureMemorySessionIdRegistered(session, 'memory-1');
  return notes.map((note, index) => open.storeObservation('memory-1', 'shop', {
    type: note.type ?? 'discovery', title: note.title, subtitle: null, facts: [], narrative: note.title, concepts: [], files_read: [], files_modified: [],
  }, 1, 0, 1_000 + index, undefined, { branch: note.branch }).id);
}

describe('reading branch data', () => {
  it('builds the panel from counts and pins that apply on the branch', () => {
    const [a, b] = seed([
      { title: 'Decision on the branch', branch: 'feature/payment', type: 'decision' },
      { title: 'Note on main', branch: 'main' },
    ]);
    addPin(store!.db, { observationId: a, branch: 'feature/payment', why: 'because' });
    addPin(store!.db, { observationId: b, branch: null });
    const panel = readBranchPanel(store!.db, ['shop'], 'feature/payment');
    expect(panel).toMatchObject({ branch: 'feature/payment', onBranch: 1, onProject: 2 });
    expect(panel?.pins.map(pin => [pin.id, pin.shared, pin.why])).toEqual([[a, false, 'because'], [b, true, null]]);
  });

  it('reads the branch of each note', () => {
    const ids = seed([{ title: 'One', branch: 'main' }, { title: 'Two', branch: null }]);
    expect([...readNoteBranches(store!.db, ids).entries()]).toEqual([[ids[0], 'main'], [ids[1], null]]);
  });

  it('widens the context pool only when a branch is known', () => {
    expect(branchPoolSize(50, null)).toBe(50);
    expect(branchPoolSize(50, 'main')).toBe(150);
    expect(branchPoolSize(200, 'main')).toBe(300);
  });
});

describe('search ranking', () => {
  it('puts pinned notes first, then the current branch, and drops nothing', () => {
    const ids = seed([
      { title: 'Best match, other branch', branch: 'main' },
      { title: 'Second, current branch', branch: 'feature/payment' },
      { title: 'Third, no branch', branch: null },
      { title: 'Fourth, pinned', branch: 'main' },
    ]);
    addPin(store!.db, { observationId: ids[3], branch: null });
    const results = ids.map(id => ({ id }));
    const ranked = rankObservationsForBranch(store!.db, results, 'feature/payment', ['shop']);
    expect(ranked.map(result => result.id)).toEqual([ids[3], ids[1], ids[0], ids[2]]);
  });
});

describe('search paging', () => {
  it('re-ranks only the best hundred matches, so a later page cuts the same ordering', () => {
    const ids = seed(Array.from({ length: 120 }, (_, i) => ({ title: `Match ${i}`, branch: i === 105 ? 'feature/payment' : 'main' })));
    const results = ids.map(id => ({ id }));
    const ranked = rankObservationsForBranch(store!.db, results, 'feature/payment', ['shop']);
    expect(ranked).toHaveLength(120);
    expect(ranked.slice(100).map(result => result.id)).toEqual(ids.slice(100));
    expect(ranked.slice(0, 100).map(result => result.id).sort()).toEqual(ids.slice(0, 100).sort());
  });
});

describe('hosted context', () => {
  const config = {
    totalObservationCount: 10, sessionCount: 1, mainAgentOnly: true, branchMemory: true,
    observationTypes: new Set(), observationConcepts: new Set(),
  } as ContextConfig;

  it('sends the branch and turns the returned counts into the panel', async () => {
    const seen: any[] = [];
    const runtime = {
      projectId: 'p1',
      client: {
        contextObservations: async (request: unknown) => {
          seen.push(request);
          return {
            observations: [{ id: 'a1', kind: 'observation', content: 'First line', metadata: { branch: 'feature/payment', title: 'First' } }],
            branchCounts: { onBranch: 3, onProject: 9 },
            context: '',
          };
        },
      },
    } as never;
    const rows = await fetchServerContextRows(runtime, { config, project: 'shop', folderProjects: ['shop'], platformSource: undefined, branch: 'feature/payment' });
    expect(seen[0].branch).toBe('feature/payment');
    expect(rows?.panel).toEqual({ branch: 'feature/payment', onBranch: 3, onProject: 9, pins: [] });
    expect(rows?.observations[0].branch).toBe('feature/payment');
  });

  it('puts the branch into event, search and context bodies only when there is one', () => {
    const client = new ServerClient({ serverBaseUrl: 'http://127.0.0.1:1', apiKey: 'k' });
    const event = { projectId: 'p', sourceType: 'hook', eventType: 'tool_use', occurredAtEpoch: 1 } as const;
    expect(client.buildEventPayload({ ...event, branch: 'feature/payment' }).branch).toBe('feature/payment');
    expect('branch' in client.buildEventPayload({ ...event, branch: null })).toBe(false);
    expect(client.buildSearchPayload({ projectId: 'p', query: 'q', branch: 'main' }).branch).toBe('main');
    expect('branch' in client.buildSearchPayload({ projectId: 'p', query: 'q' })).toBe(false);
  });
});

describe('the setting', () => {
  it('defaults to on', () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_BRANCH_MEMORY_ENABLED).toBe('true');
  });
});
