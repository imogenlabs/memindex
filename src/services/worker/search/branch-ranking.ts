import type { Database } from 'bun:sqlite';
import { rankByBranch, SEARCH_BRANCH_BONUS } from '../../../shared/branch-rank.js';
import { readNoteBranches } from '../../context/BranchContext.js';
import { pinnedObservationIds } from '../../sqlite/branch-memory.js';
import { logger } from '../../../utils/logger.js';

export const BRANCH_RANK_POOL = 100;

/** Only the best BRANCH_RANK_POOL matches are re-ranked, so every page is cut from the same ordering. */
export function rankObservationsForBranch<T extends { id: number }>(
  db: Database,
  observations: T[],
  branch: string,
  projects: string[],
): T[] {
  if (observations.length < 2) return observations;
  try {
    const pool = observations.slice(0, BRANCH_RANK_POOL);
    const branches = readNoteBranches(db, pool.map(note => note.id));
    const pinned = projects.length > 0 ? pinnedObservationIds(db, projects, branch) : new Set<number>();
    return [
      ...rankByBranch(pool, {
        current: branch,
        branchOf: note => branches.get(note.id),
        isPinned: note => pinned.has(note.id),
        bonus: SEARCH_BRANCH_BONUS,
      }),
      ...observations.slice(BRANCH_RANK_POOL),
    ];
  } catch (error) {
    logger.debug('SEARCH', 'Branch ranking skipped', {}, error instanceof Error ? error : new Error(String(error)));
    return observations;
  }
}
