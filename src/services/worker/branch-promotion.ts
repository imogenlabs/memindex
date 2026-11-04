import path from 'path';
import type { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';
import { mergedBranches } from '../../shared/git-branch.js';
import { emitContextInvalidation } from '../../shared/context-invalidation.js';
import { projectReadKeys } from '../sqlite/project-read-keys.js';
import { promoteBranchPins } from '../sqlite/branch-memory.js';

export function hasBranchScopedPins(db: Database, projects: string[]): boolean {
  try {
    const keys = projectReadKeys(db, projects);
    if (keys.length === 0) return false;
    const row = db
      .prepare(`SELECT 1 AS found FROM memory_pins WHERE branch IS NOT NULL AND project COLLATE NOCASE IN (${keys.map(() => '?').join(',')}) LIMIT 1`)
      .get(...keys);
    return row != null;
  } catch {
    return false;
  }
}

/** A branch that has been merged into the default branch hands its pins to the whole project. */
export async function promoteMergedBranchPins(db: Database, projects: string[], cwd: string | undefined): Promise<number> {
  if (!cwd || !path.isAbsolute(cwd) || !hasBranchScopedPins(db, projects)) return 0;
  try {
    const merged = await mergedBranches(cwd);
    if (!merged || merged.merged.length === 0) return 0;
    const moved = promoteBranchPins(db, projects, merged.merged);
    if (moved > 0) {
      emitContextInvalidation({ projects }, 'branch pins promoted');
      logger.info('DB', 'Pins on merged branches are now project-wide', { moved, defaultBranch: merged.defaultBranch });
    }
    return moved;
  } catch (error) {
    logger.warn('DB', 'Could not check for merged branches', { cwd }, error instanceof Error ? error : new Error(String(error)));
    return 0;
  }
}
