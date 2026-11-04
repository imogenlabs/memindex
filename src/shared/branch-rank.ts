export type BranchTier = 'current' | 'other' | 'none';

/** What a note's branch adds to a relevance score that runs from 0 to 1. */
export const SEARCH_BRANCH_BONUS: Record<BranchTier, number> = { current: 0.15, other: 0.05, none: 0 };

/** Larger than any relevance spread, so the tiers hold strictly and recency orders each tier. */
export const CONTEXT_BRANCH_BONUS: Record<BranchTier, number> = { current: 2, other: 1, none: 0 };

export function branchTier(noteBranch: string | null | undefined, current: string | null | undefined): BranchTier {
  if (!current) return 'none';
  if (!noteBranch) return 'none';
  return noteBranch === current ? 'current' : 'other';
}

export interface BranchRankOptions<T> {
  current: string | null | undefined;
  branchOf: (item: T) => string | null | undefined;
  isPinned?: (item: T) => boolean;
  bonus?: Record<BranchTier, number>;
}

const RELEVANCE_SPAN = 20;

/**
 * Items arrive best match first. Relevance is the position in that list, scaled to 0..1
 * over at least 20 places, so being on the current branch is worth about three places
 * whatever the length of the list. Equally relevant notes keep the order current branch,
 * other branch, no branch; pinned notes lead. Nothing is dropped.
 */
export function rankByBranch<T>(items: T[], options: BranchRankOptions<T>): T[] {
  const { current, branchOf, isPinned, bonus = SEARCH_BRANCH_BONUS } = options;
  if (items.length < 2 || (!current && !isPinned)) return items;
  const span = Math.max(items.length, RELEVANCE_SPAN);
  return items
    .map((item, index) => ({
      item,
      index,
      pinned: isPinned?.(item) ? 1 : 0,
      score: (span - index) / span + bonus[branchTier(branchOf(item), current)],
    }))
    .sort((a, b) => b.pinned - a.pinned || b.score - a.score || a.index - b.index)
    .map(entry => entry.item);
}
