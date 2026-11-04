import type { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';
import { countBranchNotes, listPinnedNotes, queryAll } from '../sqlite/branch-memory.js';
import type { BranchPanel, LocalObservation } from './types.js';

export const PANEL_PIN_LIMIT = 6;
export const BRANCH_POOL_MULTIPLIER = 3;
export const BRANCH_POOL_CAP = 300;

export function readBranchPanel(db: Database, projects: string[], branch: string | null, pinProjects: string[] = projects): BranchPanel | null {
  try {
    const pins = listPinnedNotes(db, pinProjects, branch).slice(0, PANEL_PIN_LIMIT);
    const counts = countBranchNotes(db, projects, branch);
    return {
      branch,
      onBranch: counts.onBranch,
      onProject: counts.onProject,
      pins: pins.map(pin => ({
        id: pin.observationId,
        type: pin.type,
        title: pin.title,
        why: pin.why,
        shared: pin.scope === 'project',
        ...(pin.scope === 'orphaned' && pin.branch ? { gone: pin.branch } : {}),
      })),
    };
  } catch (error) {
    logger.debug('DB', 'Branch panel unavailable; using the plain header', {}, error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

export function readNoteBranches(db: Database, ids: number[]): Map<number, string | null> {
  const branches = new Map<number, string | null>();
  if (ids.length === 0) return branches;
  try {
    for (let offset = 0; offset < ids.length; offset += 500) {
      const chunk = ids.slice(offset, offset + 500);
      const rows = queryAll<{ id: number; branch: string | null }>(db, `SELECT id, branch FROM observations WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk);
      for (const row of rows) branches.set(row.id, row.branch);
    }
  } catch (error) {
    logger.debug('DB', 'Note branches unavailable; ranking without them', {}, error instanceof Error ? error : new Error(String(error)));
  }
  return branches;
}

export function branchPoolSize(total: number, branch: string | null): number {
  return branch ? Math.min(Math.max(total, total * BRANCH_POOL_MULTIPLIER), Math.max(total, BRANCH_POOL_CAP)) : total;
}

export function withBranches(notes: LocalObservation[], branches: Map<number, string | null>): LocalObservation[] {
  return notes.map(note => ({ ...note, branch: branches.get(note.id) ?? null }));
}
