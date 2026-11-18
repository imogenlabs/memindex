import { describe, expect, it } from 'bun:test';
import {
  CONTEXT_BRANCH_BONUS,
  SEARCH_BRANCH_BONUS,
  branchTier,
  rankByBranch,
} from '../../src/shared/branch-rank.js';
import { MAX_BRANCH_LENGTH, branchOfMetadata, normalizeBranch } from '../../src/shared/branch-name.js';

interface Note { id: string; branch: string | null }
const branchOf = (note: Note) => note.branch;
const ids = (notes: Note[]) => notes.map(note => note.id);

describe('branchTier', () => {
  it('puts every note in the no-branch tier when no branch is requested', () => {
    expect(branchTier('main', null)).toBe('none');
    expect(branchTier(null, undefined)).toBe('none');
  });

  it('separates the current branch, other branches and notes without a branch', () => {
    expect(branchTier('feat/x', 'feat/x')).toBe('current');
    expect(branchTier('main', 'feat/x')).toBe('other');
    expect(branchTier(null, 'feat/x')).toBe('none');
    expect(branchTier('', 'feat/x')).toBe('none');
  });
});

describe('rankByBranch', () => {
  const notes: Note[] = [
    { id: 'a', branch: null },
    { id: 'b', branch: 'main' },
    { id: 'c', branch: 'feat/x' },
    { id: 'd', branch: 'main' },
    { id: 'e', branch: 'feat/x' },
  ];

  it('returns the input untouched without a current branch', () => {
    expect(ids(rankByBranch(notes, { current: null, branchOf }))).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(ids(rankByBranch(notes, { current: undefined, branchOf, bonus: CONTEXT_BRANCH_BONUS }))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('holds the tiers strictly with the context bonus and keeps recency inside each tier', () => {
    const ranked = rankByBranch(notes, { current: 'feat/x', branchOf, bonus: CONTEXT_BRANCH_BONUS });
    expect(ids(ranked)).toEqual(['c', 'e', 'b', 'd', 'a']);
  });

  it('never drops a note', () => {
    const ranked = rankByBranch(notes, { current: 'feat/x', branchOf, bonus: SEARCH_BRANCH_BONUS });
    expect(ids(ranked).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('lets the current branch overtake a near-equal match but not a far better one', () => {
    const many: Note[] = Array.from({ length: 20 }, (_, index) => ({
      id: `n${index}`,
      branch: index === 1 || index === 19 ? 'feat/x' : null,
    }));
    const ranked = ids(rankByBranch(many, { current: 'feat/x', branchOf, bonus: SEARCH_BRANCH_BONUS }));
    expect(ranked[0]).toBe('n1');
    expect(ranked.indexOf('n19')).toBeGreaterThan(5);
  });

  it('leaves lists shorter than two alone', () => {
    const one = [{ id: 'x', branch: 'main' }];
    expect(rankByBranch(one, { current: 'feat/x', branchOf })).toBe(one);
  });
});

describe('normalizeBranch', () => {
  it('trims and keeps a real branch name', () => {
    expect(normalizeBranch('  feat/x  ')).toBe('feat/x');
  });

  it('ignores anything that is not a usable string', () => {
    expect(normalizeBranch(undefined)).toBeNull();
    expect(normalizeBranch(null)).toBeNull();
    expect(normalizeBranch(42)).toBeNull();
    expect(normalizeBranch({ name: 'main' })).toBeNull();
    expect(normalizeBranch('   ')).toBeNull();
    expect(normalizeBranch('x'.repeat(MAX_BRANCH_LENGTH + 1))).toBeNull();
    expect(normalizeBranch('x'.repeat(MAX_BRANCH_LENGTH))).toHaveLength(MAX_BRANCH_LENGTH);
  });
});

describe('branchOfMetadata', () => {
  it('reads metadata.branch and tolerates everything else', () => {
    expect(branchOfMetadata({ branch: 'main' })).toBe('main');
    expect(branchOfMetadata({})).toBeNull();
    expect(branchOfMetadata(null)).toBeNull();
    expect(branchOfMetadata({ branch: 7 })).toBeNull();
  });
});
