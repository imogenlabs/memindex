import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import {
  addPin,
  backfillBranches,
  countBranchNotes,
  listPinnedNotes,
  PinError,
  promoteBranchPins,
  removePins,
} from '../../src/services/sqlite/branch-memory.js';
import type { BranchTransition } from '../../src/shared/git-branch.js';

let store: SessionStore | null = null;
afterEach(() => {
  store?.close();
  store = null;
});

function seed(project: string, cwd: string | null, notes: Array<{ title: string; epoch: number; branch?: string | null }>): number[] {
  const open = store!;
  const session = open.createSDKSession(`content-${project}-${cwd}`, project, 'prompt');
  const memorySessionId = `memory-${project}-${cwd}`;
  open.ensureMemorySessionIdRegistered(session, memorySessionId);
  if (cwd) open.setSessionCwd(session, cwd);
  return notes.map(({ title, epoch, branch }) => open.storeObservation(memorySessionId, project, {
    type: 'decision', title, subtitle: null, facts: [], narrative: title, concepts: [], files_read: [], files_modified: [],
  }, 1, 0, epoch, undefined, { branch: branch ?? null }).id);
}

const branchOf = (id: number) => (store!.db.query('SELECT branch FROM observations WHERE id = ?').get(id) as { branch: string | null }).branch;

describe('the branch column and pin tables', () => {
  it('are created once, and opening the database again changes nothing', () => {
    store = new SessionStore(':memory:');
    const versions = store.db.query('SELECT version FROM schema_versions WHERE version IN (67, 68) ORDER BY version').all();
    expect(versions).toHaveLength(2);
    const columns = store.db.query('PRAGMA table_info(observations)').all() as Array<{ name: string }>;
    expect(columns.filter(column => column.name === 'branch')).toHaveLength(1);
    const reopened = new SessionStore(store.db);
    const columnsAgain = reopened.db.query('PRAGMA table_info(observations)').all() as Array<{ name: string }>;
    expect(columnsAgain.filter(column => column.name === 'branch')).toHaveLength(1);
  });

  it('record the branch a note was written on, and null outside git', () => {
    store = new SessionStore(':memory:');
    const [tagged, untagged] = seed('shop', null, [
      { title: 'On a branch', epoch: 1_000, branch: 'feature/payment' },
      { title: 'Outside git', epoch: 2_000 },
    ]);
    expect(branchOf(tagged)).toBe('feature/payment');
    expect(branchOf(untagged)).toBeNull();
  });
});

describe('pins', () => {
  it('add, update their reason, list branch pins before project-wide ones, and remove', () => {
    store = new SessionStore(':memory:');
    const [one, two, three] = seed('shop', null, [
      { title: 'Use idempotency keys', epoch: 1_000, branch: 'feature/payment' },
      { title: 'Cards are tokenised', epoch: 2_000, branch: 'feature/payment' },
      { title: 'Other branch note', epoch: 3_000, branch: 'main' },
    ]);
    expect(addPin(store.db, { observationId: one, branch: 'feature/payment', why: '  keep\nthis ', now: 10 }).created).toBe(true);
    expect(addPin(store.db, { observationId: two, branch: null, now: 20 }).created).toBe(true);
    addPin(store.db, { observationId: three, branch: 'main', now: 30 });

    const again = addPin(store.db, { observationId: one, branch: 'feature/payment', why: 'a better reason' });
    expect(again.created).toBe(false);
    expect(again.pin.why).toBe('a better reason');

    const listed = listPinnedNotes(store.db, ['shop'], 'feature/payment');
    expect(listed.map(pin => [pin.observationId, pin.scope])).toEqual([[one, 'branch'], [two, 'project']]);
    expect(listed[0].title).toBe('Use idempotency keys');

    expect(removePins(store.db, { observationId: one, branch: 'main' })).toBe(0);
    expect(removePins(store.db, { observationId: one, branch: 'feature/payment' })).toBe(1);
    expect(listPinnedNotes(store.db, ['shop'], 'feature/payment').map(pin => pin.observationId)).toEqual([two]);
    expect(removePins(store.db, { observationId: two })).toBe(1);
  });

  it('list a note once when it is pinned both on the branch and for the project', () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', null, [{ title: 'Pinned twice', epoch: 1_000, branch: 'feat/x' }]);
    addPin(store.db, { observationId: id, branch: null, why: 'whole project' });
    addPin(store.db, { observationId: id, branch: 'feat/x', why: 'this branch' });
    const listed = listPinnedNotes(store.db, ['shop'], 'feat/x');
    expect(listed).toHaveLength(1);
    expect([listed[0].scope, listed[0].why]).toEqual(['branch', 'this branch']);
  });

  it('refuse a missing note and a reason over 200 characters', () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', null, [{ title: 'A note', epoch: 1_000 }]);
    expect(() => addPin(store!.db, { observationId: 9999 })).toThrow(PinError);
    expect(() => addPin(store!.db, { observationId: id, why: 'x'.repeat(201) })).toThrow(PinError);
    expect(addPin(store.db, { observationId: id, why: 'x'.repeat(200) }).pin.why).toHaveLength(200);
  });

  it('become project-wide when their branch is merged, and leave other pins alone', () => {
    store = new SessionStore(':memory:');
    const [one, two, three] = seed('shop', null, [
      { title: 'On the merged branch', epoch: 1_000, branch: 'feature/done' },
      { title: 'Still open', epoch: 2_000, branch: 'feature/open' },
      { title: 'Already wide', epoch: 3_000, branch: 'feature/done' },
    ]);
    addPin(store.db, { observationId: one, branch: 'feature/done', why: 'why one' });
    addPin(store.db, { observationId: two, branch: 'feature/open' });
    addPin(store.db, { observationId: three, branch: 'feature/done' });
    addPin(store.db, { observationId: three, branch: null });

    expect(promoteBranchPins(store.db, ['shop'], ['feature/done'])).toBe(2);
    expect(promoteBranchPins(store.db, ['shop'], ['feature/done'])).toBe(0);

    const onMain = listPinnedNotes(store.db, ['shop'], 'main');
    expect(onMain.map(pin => pin.observationId).sort()).toEqual([one, three].sort());
    expect(onMain.find(pin => pin.observationId === one)?.why).toBe('why one');
    const onOpen = listPinnedNotes(store.db, ['shop'], 'feature/open');
    expect(onOpen[0].observationId).toBe(two);
    expect(onOpen.map(pin => pin.observationId).sort()).toEqual([one, two, three].sort());
    expect(store.db.query('SELECT COUNT(*) AS n FROM memory_pins').get()).toEqual({ n: 3 });
  });
});

describe('counts', () => {
  it('give notes on the branch and on the project', () => {
    store = new SessionStore(':memory:');
    seed('shop', null, [
      { title: 'A', epoch: 1_000, branch: 'feature/payment' },
      { title: 'B', epoch: 2_000, branch: 'feature/payment' },
      { title: 'C', epoch: 3_000, branch: 'main' },
      { title: 'D', epoch: 4_000 },
    ]);
    seed('other', null, [{ title: 'E', epoch: 5_000, branch: 'feature/payment' }]);
    expect(countBranchNotes(store.db, ['shop'], 'feature/payment')).toEqual({ onBranch: 2, onProject: 4 });
    expect(countBranchNotes(store.db, ['shop'], null)).toEqual({ onBranch: 0, onProject: 4 });
  });
});

describe('the one-time backfill', () => {
  const transitions: BranchTransition[] = [
    { atEpochSeconds: 1_000, fromBranch: 'main', toBranch: 'feature/a' },
    { atEpochSeconds: 2_000, fromBranch: 'feature/a', toBranch: 'main' },
  ];
  const deps = (reads: string[]) => ({
    readReflog: async (cwd: string) => { reads.push(cwd); return transitions; },
    directoryExists: () => true,
    now: () => 99,
  });

  it('tags notes by the checkout in force at their time, leaves unmatched ones empty, and does nothing the second time', async () => {
    store = new SessionStore(':memory:');
    const [early, onA, onMain, noCwd] = [
      ...seed('shop', '/work/shop', [
        { title: 'Before any checkout', epoch: 500_000 },
        { title: 'On feature a', epoch: 1_500_000 },
        { title: 'Back on main', epoch: 2_500_000 },
      ]),
      ...seed('shop', null, [{ title: 'Saved by hand', epoch: 1_500_000 }]),
    ];
    const reads: string[] = [];

    const first = await backfillBranches(store.db, deps(reads));
    expect(first).toEqual({ projects: 1, tagged: 2, left: 2 });
    expect([branchOf(early), branchOf(onA), branchOf(onMain), branchOf(noCwd)]).toEqual([null, 'feature/a', 'main', null]);
    expect(reads).toEqual(['/work/shop']);

    const second = await backfillBranches(store.db, deps(reads));
    expect(second.projects).toBe(0);
    expect(second.tagged).toBe(0);
    expect(reads).toEqual(['/work/shop']);
    expect([branchOf(early), branchOf(onA), branchOf(onMain)]).toEqual([null, 'feature/a', 'main']);
  });

  it('never overwrites a branch a note already has', async () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', '/work/shop', [{ title: 'Live tagged', epoch: 1_500_000, branch: 'feature/live' }]);
    await backfillBranches(store.db, deps([]));
    expect(branchOf(id)).toBe('feature/live');
  });

  it('skips a folder that is gone', async () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', '/work/gone', [{ title: 'Orphan', epoch: 1_500_000 }]);
    const reads: string[] = [];
    await backfillBranches(store.db, { ...deps(reads), directoryExists: () => false });
    expect(branchOf(id)).toBeNull();
    expect(reads).toEqual([]);
  });
});
