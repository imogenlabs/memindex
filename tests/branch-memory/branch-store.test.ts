import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import {
  addPin,
  backfillBranches,
  countBranchNotes,
  listPinnedNotes,
  PinError,
  markOrphanedPins,
  promoteBranchPins,
  removePins,
  unpromotePins,
} from '../../src/services/sqlite/branch-memory.js';
import type { BranchTransition } from '../../src/shared/git-branch.js';

const REPO = 'remote:git@example.com:shop/shop.git';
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
    expect(removePins(store.db, { observationId: two, projectWide: true })).toBe(1);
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
    addPin(store.db, { observationId: one, branch: 'feature/done', why: 'why one', repoId: REPO });
    addPin(store.db, { observationId: two, branch: 'feature/open', repoId: REPO });
    addPin(store.db, { observationId: three, branch: 'feature/done', repoId: REPO });
    addPin(store.db, { observationId: three, branch: null });

    expect(promoteBranchPins(store.db, ['shop'], ['feature/done'], REPO)).toBe(2);
    expect(promoteBranchPins(store.db, ['shop'], ['feature/done'], REPO)).toBe(0);

    const onMain = listPinnedNotes(store.db, ['shop'], 'main');
    expect(onMain.map(pin => pin.observationId).sort()).toEqual([one, three].sort());
    expect(onMain.find(pin => pin.observationId === one)?.why).toBe('why one');
    const onOpen = listPinnedNotes(store.db, ['shop'], 'feature/open');
    expect(onOpen[0].observationId).toBe(two);
    expect(onOpen.map(pin => pin.observationId).sort()).toEqual([one, two, three].sort());
    // Promotion keeps every row, so each branch can be restored on its own.
    expect(store.db.query('SELECT COUNT(*) AS n FROM memory_pins').get()).toEqual({ n: 4 });
  });
});

describe('pins under review fixes', () => {
  it('never throw when the same pin is added twice, and keep a single row', () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', null, [{ title: 'A note', epoch: 1_000 }]);
    const first = addPin(store.db, { observationId: id, branch: null, why: 'one' });
    const second = addPin(store.db, { observationId: id, branch: null });
    expect([first.created, second.created]).toEqual([true, false]);
    expect(second.pin.id).toBe(first.pin.id);
    expect(second.pin.why).toBe('one');
    expect(store.db.query('SELECT COUNT(*) AS n FROM memory_pins').get()).toEqual({ n: 1 });
  });

  it('removePins needs a named target: a blank branch throws, and a branch removes only that branch', () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', null, [{ title: 'A note', epoch: 1_000 }]);
    addPin(store.db, { observationId: id, branch: null });
    addPin(store.db, { observationId: id, branch: 'feat/x' });
    expect(() => removePins(store!.db, { observationId: id, branch: '   ' })).toThrow(PinError);
    expect(store.db.query('SELECT COUNT(*) AS n FROM memory_pins').get()).toEqual({ n: 2 });
    expect(removePins(store.db, { observationId: id, branch: 'feat/x' })).toBe(1);
    expect(removePins(store.db, { observationId: id, projectWide: true })).toBe(1);
    addPin(store.db, { observationId: id, branch: null });
    addPin(store.db, { observationId: id, branch: 'feat/x' });
    expect(removePins(store.db, { observationId: id, all: true })).toBe(2);
  });

  it('only promote pins recorded in the same repository, and promotion can be undone', () => {
    store = new SessionStore(':memory:');
    const [mine, theirs, legacy] = seed('shop', null, [
      { title: 'Mine', epoch: 1_000, branch: 'feat/done' },
      { title: 'Other repo', epoch: 2_000, branch: 'feat/done' },
      { title: 'Recorded before repos were tracked', epoch: 3_000, branch: 'feat/done' },
    ]);
    addPin(store.db, { observationId: mine, branch: 'feat/done', repoId: REPO });
    addPin(store.db, { observationId: theirs, branch: 'feat/done', repoId: 'remote:git@example.com:other/other.git' });
    addPin(store.db, { observationId: legacy, branch: 'feat/done' });

    expect(promoteBranchPins(store.db, ['shop'], ['feat/done'], null)).toBe(0);
    expect(promoteBranchPins(store.db, ['shop'], ['feat/done'], REPO)).toBe(1);
    const row = (id: number) => store!.db.query('SELECT branch, promoted FROM memory_pins WHERE observation_id = ?').get(id);
    expect(row(mine)).toEqual({ branch: 'feat/done', promoted: 1 });
    expect(row(theirs)).toEqual({ branch: 'feat/done', promoted: 0 });
    expect(row(legacy)).toEqual({ branch: 'feat/done', promoted: 0 });
    expect(listPinnedNotes(store.db, ['shop'], 'main').map(pin => [pin.observationId, pin.scope])).toEqual([[mine, 'project']]);

    expect(unpromotePins(store.db, ['shop'], 'feat/other')).toBe(0);
    expect(unpromotePins(store.db, ['shop'])).toBe(1);
    expect(row(mine)).toEqual({ branch: 'feat/done', promoted: 0 });
    expect(listPinnedNotes(store.db, ['shop'], 'main')).toEqual([]);
    expect(promoteBranchPins(store.db, ['shop'], ['feat/done'], REPO)).toBe(0);
  });

  it('keep every branch of a note pinned on two merged branches, so each can be restored on its own', () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', null, [{ title: 'Pinned on two branches', epoch: 1_000, branch: 'feat/a' }]);
    addPin(store.db, { observationId: id, branch: 'feat/a', repoId: REPO });
    addPin(store.db, { observationId: id, branch: 'feat/b', repoId: REPO });
    addPin(store.db, { observationId: id, branch: null });
    expect(promoteBranchPins(store.db, ['shop'], ['feat/a', 'feat/b'], REPO)).toBe(2);
    expect(listPinnedNotes(store.db, ['shop'], 'main')).toHaveLength(1);
    expect(unpromotePins(store.db, ['shop'], 'feat/b')).toBe(1);
    expect(store.db.query('SELECT branch, promoted, keep_on_branch FROM memory_pins WHERE branch IS NOT NULL ORDER BY branch').all()).toEqual([
      { branch: 'feat/a', promoted: 1, keep_on_branch: 0 },
      { branch: 'feat/b', promoted: 0, keep_on_branch: 1 },
    ]);
    expect(removePins(store.db, { observationId: id, projectWide: true })).toBe(2);
    expect(store.db.query('SELECT branch FROM memory_pins').all()).toEqual([{ branch: 'feat/b' }]);
  });

  it('list a pin whose branch is gone as orphaned instead of dropping it, and clear that when the branch returns', () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', null, [{ title: 'Squash-merged work', epoch: 1_000, branch: 'feat/squashed' }]);
    addPin(store.db, { observationId: id, branch: 'feat/squashed', why: 'still matters', repoId: REPO });

    expect(markOrphanedPins(store.db, ['shop'], ['main'], REPO)).toBe(1);
    const listed = listPinnedNotes(store.db, ['shop'], 'main');
    expect(listed.map(pin => [pin.observationId, pin.scope, pin.branch])).toEqual([[id, 'orphaned', 'feat/squashed']]);
    expect(markOrphanedPins(store.db, ['shop'], ['main'], REPO)).toBe(0);
    expect(markOrphanedPins(store.db, ['shop'], ['main'], 'remote:somewhere-else')).toBe(0);

    expect(markOrphanedPins(store.db, ['shop'], ['main', 'feat/squashed'], REPO)).toBe(1);
    expect(listPinnedNotes(store.db, ['shop'], 'main')).toEqual([]);
    expect(listPinnedNotes(store.db, ['shop'], 'feat/squashed').map(pin => pin.scope)).toEqual(['branch']);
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
    expect(first).toEqual({ projects: 1, tagged: 2, left: 2, pending: 0 });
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

  it('leaves a folder that is gone pending, and tags it once the folder is back', async () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', '/work/gone', [{ title: 'Orphan', epoch: 1_500_000 }]);
    const reads: string[] = [];
    const missing = await backfillBranches(store.db, { ...deps(reads), directoryExists: () => false });
    expect(branchOf(id)).toBeNull();
    expect(reads).toEqual([]);
    expect(missing.pending).toBe(1);
    const back = await backfillBranches(store.db, deps(reads));
    expect(branchOf(id)).toBe('feature/a');
    expect(back).toMatchObject({ tagged: 1, pending: 0 });
  });

  it('leaves a checkout pending when git could not be read, and retries it next time', async () => {
    store = new SessionStore(':memory:');
    const [id] = seed('shop', '/work/shop', [{ title: 'Needs git', epoch: 1_500_000 }]);
    const failed = await backfillBranches(store.db, { ...deps([]), readReflog: async () => null });
    expect(failed).toMatchObject({ tagged: 0, pending: 1 });
    expect(store.db.query('SELECT COUNT(*) AS n FROM branch_backfill_checkouts').get()).toEqual({ n: 0 });
    const retried = await backfillBranches(store.db, deps([]));
    expect(retried.tagged).toBe(1);
    expect(branchOf(id)).toBe('feature/a');
  });

  it('tracks completion per checkout, so a second checkout of the same project is still read', async () => {
    store = new SessionStore(':memory:');
    seed('shop', '/work/shop', [{ title: 'First checkout', epoch: 1_500_000 }]);
    const reads: string[] = [];
    await backfillBranches(store.db, deps(reads));
    const [later] = seed('shop', '/work/shop-copy', [{ title: 'Second checkout', epoch: 1_500_000 }]);
    await backfillBranches(store.db, deps(reads));
    expect(reads).toEqual(['/work/shop', '/work/shop-copy']);
    expect(branchOf(later)).toBe('feature/a');
  });
});
