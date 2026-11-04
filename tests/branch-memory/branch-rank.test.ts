import { describe, expect, it } from 'bun:test';
import { CONTEXT_BRANCH_BONUS, SEARCH_BRANCH_BONUS, branchTier, rankByBranch } from '../../src/shared/branch-rank.js';

type Note = { id: number; branch: string | null };
const note = (id: number, branch: string | null): Note => ({ id, branch });
const ids = (notes: Note[]) => notes.map(n => n.id);

describe('branchTier', () => {
  it('puts the current branch first, other branches next, unknown last', () => {
    expect(branchTier('a', 'a')).toBe('current');
    expect(branchTier('b', 'a')).toBe('other');
    expect(branchTier(null, 'a')).toBe('none');
    expect(branchTier('a', null)).toBe('none');
  });
});

describe('rankByBranch', () => {
  const options = { current: 'feature/pay', branchOf: (n: Note) => n.branch };

  it('ranks current, then other, then no branch for context', () => {
    const notes = [note(1, null), note(2, 'main'), note(3, 'feature/pay'), note(4, 'main'), note(5, 'feature/pay')];
    expect(ids(rankByBranch(notes, { ...options, bonus: CONTEXT_BRANCH_BONUS }))).toEqual([3, 5, 2, 4, 1]);
  });

  it('lets a much better match beat the branch bonus in search, but not a near tie', () => {
    const far = Array.from({ length: 20 }, (_, i) => note(i + 1, i === 10 ? 'feature/pay' : 'main'));
    expect(ids(rankByBranch(far, { ...options, bonus: SEARCH_BRANCH_BONUS }))[0]).toBe(1);
    const near = [note(1, 'main'), note(2, 'feature/pay')];
    expect(ids(rankByBranch(near, { ...options, bonus: SEARCH_BRANCH_BONUS }))).toEqual([2, 1]);
  });

  it('scores an item the same on a short list and a long one, so pages agree', () => {
    const long = Array.from({ length: 100 }, (_, i) => note(i + 1, i % 7 === 3 ? 'feature/pay' : 'main'));
    const short = long.slice(0, 40);
    const rankedLong = ids(rankByBranch(long, { ...options, bonus: SEARCH_BRANCH_BONUS })).filter(id => id <= 40);
    expect(rankedLong).toEqual(ids(rankByBranch(short, { ...options, bonus: SEARCH_BRANCH_BONUS })));
  });

  it('puts pinned notes first and drops nothing', () => {
    const notes = [note(1, 'feature/pay'), note(2, 'main'), note(3, null)];
    const ranked = rankByBranch(notes, { ...options, isPinned: n => n.id === 3, bonus: CONTEXT_BRANCH_BONUS });
    expect(ids(ranked)).toEqual([3, 1, 2]);
    expect(ranked).toHaveLength(3);
  });

  it('keeps the incoming order when there is no branch and no pin', () => {
    const notes = [note(3, 'a'), note(1, 'b'), note(2, null)];
    expect(rankByBranch(notes, { current: null, branchOf: n => n.branch })).toBe(notes);
  });

  it('keeps ties in their incoming order', () => {
    const notes = [note(9, 'main'), note(8, 'main'), note(7, 'main')];
    expect(ids(rankByBranch(notes, { ...options, bonus: CONTEXT_BRANCH_BONUS }))).toEqual([9, 8, 7]);
  });
});
