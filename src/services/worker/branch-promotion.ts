import path from 'path';
import type { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';
import { gitAvailable, localBranches, mergedBranches, mergeStateToken, repoIdentity } from '../../shared/git-branch.js';
import { emitContextInvalidation } from '../../shared/context-invalidation.js';
import { projectReadKeys } from '../sqlite/project-read-keys.js';
import { markOrphanedPins, promoteBranchPins, queryAll } from '../sqlite/branch-memory.js';

export function branchScopedPinBranches(db: Database, projects: string[], repoId?: string): string[] {
  try {
    const keys = projectReadKeys(db, projects);
    if (keys.length === 0) return [];
    const repoClause = repoId ? ' AND repo_id = ?' : '';
    const rows = queryAll<{ branch: string }>(
      db,
      `SELECT DISTINCT branch FROM memory_pins WHERE branch IS NOT NULL AND promoted = 0 AND project COLLATE NOCASE IN (${keys.map(() => '?').join(',')})${repoClause}`,
      ...keys,
      ...(repoId ? [repoId] : []),
    );
    return rows.map(row => row.branch);
  } catch {
    return [];
  }
}

/** Total time one session start may spend on git for pins. Past this the panel simply skips the check. */
export const PROMOTION_BUDGET_MS = 1500;
const PROMOTION_TTL_MS = 30_000;
const checked = new Map<string, number>();

export function resetPromotionCache(): void {
  checked.clear();
}

function withBudget<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(value => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(null); });
  });
}

/** `complete` is false when the check could not finish in time, so the panel it produced must not be cached. */
export interface PromotionOutcome {
  moved: number;
  complete: boolean;
}

const DONE: PromotionOutcome = { moved: 0, complete: true };
const INCOMPLETE: PromotionOutcome = { moved: 0, complete: false };
/** Changes when a pin is added, removed, promoted, restored or flagged, so a remembered check never hides new pin state. */
function pinStamp(db: Database, projects: string[]): string {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0) return '-';
  const row = queryAll<Record<string, number>>(
    db,
    `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS newest, COALESCE(SUM(orphaned), 0) AS orphaned,
            COALESCE(SUM(promoted), 0) AS promoted, COALESCE(SUM(keep_on_branch), 0) AS kept
     FROM memory_pins WHERE project COLLATE NOCASE IN (${keys.map(() => '?').join(',')})`,
    ...keys,
  )[0];
  return row ? `${row.n}.${row.newest}.${row.orphaned}.${row.promoted}.${row.kept}` : '-';
}

const inFlight = new Map<string, Promise<PromotionOutcome>>();

/** Stops starting new git commands and stops writing once the deadline has passed. */
async function evaluate(db: Database, projects: string[], cwd: string, deadline: number): Promise<PromotionOutcome> {
  const late = (): boolean => Date.now() > deadline;
  if (!(await gitAvailable())) return DONE;
  if (late()) return INCOMPLETE;
  const repoId = await repoIdentity(cwd);
  if (!repoId) return late() ? INCOMPLETE : DONE;
  const pinned = branchScopedPinBranches(db, projects, repoId);
  if (pinned.length === 0) return DONE;
  const key = `${repoId}\u0000${[...projects].sort().join(',')}\u0000${mergeStateToken(cwd)}\u0000${pinStamp(db, projects)}\u0000${[...pinned].sort().join('\u0001')}`;
  const last = checked.get(key);
  if (last !== undefined && Date.now() - last < PROMOTION_TTL_MS) return DONE;

  const local = await localBranches(cwd);
  if (late()) return INCOMPLETE;
  const merged = await mergedBranches(cwd, pinned, late);
  if (late()) return INCOMPLETE;
  let moved = 0;
  if (merged && merged.merged.length > 0) {
    moved = promoteBranchPins(db, projects, merged.merged, repoId);
    if (moved > 0) logger.info('DB', 'Pins on merged branches are now project-wide', { moved, defaultBranch: merged.defaultBranch });
  }
  // A branch list that could not be read must never mark anything orphaned.
  const orphaned = local ? markOrphanedPins(db, projects, local, repoId) : 0;
  if (moved > 0 || orphaned > 0) emitContextInvalidation({ projects }, 'branch pins promoted');
  checked.set(key, Date.now());
  return { moved, complete: true };
}

/**
 * A branch that is positively merged into the default branch hands its pins to the whole
 * project, and pins whose branch no longer exists are flagged as orphaned. Both only happen
 * for pins recorded in the repository this folder belongs to. Nothing runs when the project
 * has no branch pins, and every git step together stays within PROMOTION_BUDGET_MS; if git
 * is slow or missing the panel just skips the check.
 */
export async function promoteMergedBranchPins(db: Database, projects: string[], cwd: string | undefined): Promise<PromotionOutcome> {
  if (branchScopedPinBranches(db, projects).length === 0) return DONE;
  // Branch pins exist but there is no checkout to check them against (a refresh without a folder): leave the panel uncached.
  if (!cwd || !path.isAbsolute(cwd)) return INCOMPLETE;
  try {
    const flightKey = `${cwd}\u0000${[...projects].sort().join(',')}`;
    let run = inFlight.get(flightKey);
    if (!run) {
      run = evaluate(db, projects, cwd, Date.now() + PROMOTION_BUDGET_MS).finally(() => inFlight.delete(flightKey));
      inFlight.set(flightKey, run);
    }
    return (await withBudget(run, PROMOTION_BUDGET_MS)) ?? INCOMPLETE;
  } catch (error) {
    logger.warn('DB', 'Could not check for merged branches', { cwd }, error instanceof Error ? error : new Error(String(error)));
    return INCOMPLETE;
  }
}
