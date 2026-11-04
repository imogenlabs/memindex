import type { Database } from 'bun:sqlite';
import { existsSync } from 'fs';
import path from 'path';
import { logger } from '../../utils/logger.js';
import { emitContextInvalidation } from '../../shared/context-invalidation.js';
import { branchAtEpochMs, readHeadReflog, type BranchTransition } from '../../shared/git-branch.js';
import { projectReadKeys } from './project-read-keys.js';
import { PIN_WHY_MAX_LENGTH } from '../../shared/pin-limits.js';

export { PIN_WHY_MAX_LENGTH };

type TableColumn = { name: string };

export function createBranchColumn(db: Database): void {
  const columns = db.query('PRAGMA table_info(observations)').all() as TableColumn[];
  if (!columns.some(column => column.name === 'branch')) {
    db.run('ALTER TABLE observations ADD COLUMN branch TEXT');
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_observations_project_branch ON observations(project COLLATE NOCASE, branch, created_at_epoch DESC)');
}

export function createPinsSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS memory_pins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      observation_id INTEGER NOT NULL,
      branch TEXT,
      why TEXT,
      created_at_epoch INTEGER NOT NULL
    )
  `);
  db.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_memory_pins_scope ON memory_pins(project COLLATE NOCASE, observation_id, COALESCE(branch, ''))");
  db.run('CREATE INDEX IF NOT EXISTS idx_memory_pins_observation ON memory_pins(observation_id)');
  db.run(`
    CREATE TABLE IF NOT EXISTS branch_backfill_state (
      project TEXT PRIMARY KEY COLLATE NOCASE,
      completed_at_epoch INTEGER NOT NULL,
      tagged INTEGER NOT NULL DEFAULT 0
    )
  `);
}

export class PinError extends Error {
  constructor(readonly reason: 'not_found' | 'why_too_long', message: string) {
    super(message);
    this.name = 'PinError';
  }
}

export interface Pin {
  id: number;
  observationId: number;
  project: string;
  branch: string | null;
  why: string | null;
  createdAtEpoch: number;
}

function cleanBranchArg(branch: string | null | undefined): string | null {
  const trimmed = (branch ?? '').trim();
  return trimmed ? trimmed : null;
}

export function normalizePinWhy(why: string | null | undefined): string | null {
  const oneLine = (why ?? '').replace(/\s+/g, ' ').trim();
  if (!oneLine) return null;
  if (oneLine.length > PIN_WHY_MAX_LENGTH) {
    throw new PinError('why_too_long', `The reason is ${oneLine.length} characters; the limit is ${PIN_WHY_MAX_LENGTH}.`);
  }
  return oneLine;
}

export function addPin(
  db: Database,
  input: { observationId: number; branch?: string | null; why?: string | null; now?: number },
): { pin: Pin; created: boolean } {
  const observation = db
    .prepare('SELECT id, project FROM observations WHERE id = ?')
    .get(input.observationId) as { id: number; project: string } | undefined;
  if (!observation) throw new PinError('not_found', `No note with id ${input.observationId}.`);

  const branch = cleanBranchArg(input.branch);
  const why = normalizePinWhy(input.why);
  const now = input.now ?? Date.now();
  const existing = findPin(db, observation.project, observation.id, branch);
  if (existing) {
    if (why !== null && why !== existing.why) {
      db.prepare('UPDATE memory_pins SET why = ? WHERE id = ?').run(why, existing.id);
      return { pin: { ...existing, why }, created: false };
    }
    return { pin: existing, created: false };
  }
  const result = db
    .prepare('INSERT INTO memory_pins (project, observation_id, branch, why, created_at_epoch) VALUES (?, ?, ?, ?, ?)')
    .run(observation.project, observation.id, branch, why, now);
  return {
    pin: { id: Number(result.lastInsertRowid), observationId: observation.id, project: observation.project, branch, why, createdAtEpoch: now },
    created: true,
  };
}

function rowToPin(row: { id: number; observation_id: number; project: string; branch: string | null; why: string | null; created_at_epoch: number }): Pin {
  return {
    id: row.id,
    observationId: row.observation_id,
    project: row.project,
    branch: row.branch,
    why: row.why,
    createdAtEpoch: row.created_at_epoch,
  };
}

function findPin(db: Database, project: string, observationId: number, branch: string | null): Pin | null {
  const row = db
    .prepare("SELECT * FROM memory_pins WHERE project = ? COLLATE NOCASE AND observation_id = ? AND COALESCE(branch, '') = ?")
    .get(project, observationId, branch ?? '') as Parameters<typeof rowToPin>[0] | undefined;
  return row ? rowToPin(row) : null;
}

/** Without a branch, every pin on the note goes; with one, only the pin scoped to that branch. */
export function removePins(db: Database, input: { observationId: number; branch?: string | null }): number {
  const branch = cleanBranchArg(input.branch);
  const result = branch === null
    ? db.prepare('DELETE FROM memory_pins WHERE observation_id = ?').run(input.observationId)
    : db.prepare('DELETE FROM memory_pins WHERE observation_id = ? AND branch = ?').run(input.observationId, branch);
  return Number(result.changes);
}

export interface PinnedNote extends Pin {
  type: string;
  title: string | null;
  scope: 'branch' | 'project';
}

/** Pins that apply on `branch`: those scoped to it first, then the project-wide ones. */
export function listPinnedNotes(db: Database, projects: string[], branch: string | null): PinnedNote[] {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0) return [];
  const placeholders = keys.map(() => '?').join(',');
  const branchClause = branch === null ? 'p.branch IS NULL' : '(p.branch IS NULL OR p.branch = ?)';
  const rows = db
    .prepare(`
      SELECT p.id, p.observation_id, p.project, p.branch, p.why, p.created_at_epoch, o.type, o.title
      FROM memory_pins p
      JOIN observations o ON o.id = p.observation_id
      WHERE p.project COLLATE NOCASE IN (${placeholders}) AND ${branchClause}
      ORDER BY (p.branch IS NULL) ASC, p.created_at_epoch DESC, p.id DESC
    `)
    .all(...keys, ...(branch === null ? [] : [branch])) as Array<Parameters<typeof rowToPin>[0] & { type: string; title: string | null }>;
  const seen = new Set<number>();
  return rows
    .filter(row => !seen.has(row.observation_id) && seen.add(row.observation_id))
    .map(row => ({
      ...rowToPin(row),
      type: row.type,
      title: row.title,
      scope: row.branch === null ? 'project' as const : 'branch' as const,
    }));
}

export function listAllPins(db: Database, projects?: string[]): Pin[] {
  const keys = projects?.length ? projectReadKeys(db, projects) : [];
  const where = keys.length ? `WHERE p.project COLLATE NOCASE IN (${keys.map(() => '?').join(',')})` : '';
  const rows = db
    .prepare(`SELECT p.* FROM memory_pins p JOIN observations o ON o.id = p.observation_id ${where} ORDER BY p.id DESC`)
    .all(...keys) as Array<Parameters<typeof rowToPin>[0]>;
  return rows.map(rowToPin);
}

export function pinnedObservationIds(db: Database, projects: string[], branch: string | null): Set<number> {
  return new Set(listPinnedNotes(db, projects, branch).map(note => note.observationId));
}

/** Branch pins on branches that have been merged become project-wide; returns how many moved. */
export function promoteBranchPins(db: Database, projects: string[], mergedBranches: string[]): number {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0 || mergedBranches.length === 0) return 0;
  const projectPlaceholders = keys.map(() => '?').join(',');
  const branchPlaceholders = mergedBranches.map(() => '?').join(',');
  const pending = db
    .prepare(`SELECT * FROM memory_pins WHERE project COLLATE NOCASE IN (${projectPlaceholders}) AND branch IN (${branchPlaceholders})`)
    .all(...keys, ...mergedBranches) as Array<Parameters<typeof rowToPin>[0]>;
  if (pending.length === 0) return 0;

  const promote = db.transaction(() => {
    let moved = 0;
    for (const row of pending) {
      const alreadyWide = findPin(db, row.project, row.observation_id, null);
      if (alreadyWide) {
        if (row.why && !alreadyWide.why) db.prepare('UPDATE memory_pins SET why = ? WHERE id = ?').run(row.why, alreadyWide.id);
        db.prepare('DELETE FROM memory_pins WHERE id = ?').run(row.id);
      } else {
        db.prepare('UPDATE memory_pins SET branch = NULL WHERE id = ?').run(row.id);
      }
      moved++;
    }
    return moved;
  });
  return promote();
}

export function countBranchNotes(db: Database, projects: string[], branch: string | null): { onBranch: number; onProject: number } {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0) return { onBranch: 0, onProject: 0 };
  const placeholders = keys.map(() => '?').join(',');
  const row = db
    .prepare(`
      SELECT COUNT(*) AS total, SUM(CASE WHEN branch = ? THEN 1 ELSE 0 END) AS on_branch
      FROM observations
      WHERE project COLLATE NOCASE IN (${placeholders}) OR merged_into_project COLLATE NOCASE IN (${placeholders})
    `)
    .get(branch ?? '', ...keys, ...keys) as { total: number; on_branch: number | null };
  return { onBranch: branch === null ? 0 : row.on_branch ?? 0, onProject: row.total };
}

const BACKFILL_BATCH = 500;

export interface BackfillDeps {
  readReflog: (cwd: string) => Promise<BranchTransition[]>;
  directoryExists: (cwd: string) => boolean;
  now: () => number;
}

const defaultBackfillDeps: BackfillDeps = {
  readReflog: readHeadReflog,
  directoryExists: existsSync,
  now: Date.now,
};

/**
 * Tags notes that predate branch tracking by matching their time against each checkout in
 * the session folder's git reflog. Only untagged notes are touched and a project is done
 * once, so running it again changes nothing.
 */
export async function backfillBranches(
  db: Database,
  deps: Partial<BackfillDeps> = {},
): Promise<{ projects: number; tagged: number; left: number }> {
  const { readReflog, directoryExists, now } = { ...defaultBackfillDeps, ...deps };
  const pendingProjects = db
    .prepare(`
      SELECT DISTINCT o.project AS project
      FROM observations o
      WHERE o.branch IS NULL
        AND NOT EXISTS (SELECT 1 FROM branch_backfill_state b WHERE b.project = o.project COLLATE NOCASE)
    `)
    .all() as Array<{ project: string }>;

  const reflogs = new Map<string, BranchTransition[]>();
  const update = db.prepare('UPDATE observations SET branch = ? WHERE id = ? AND branch IS NULL');
  let totalTagged = 0;

  for (const { project } of pendingProjects) {
    const rows = db
      .prepare(`
        SELECT o.id AS id, o.created_at_epoch AS epoch, s.cwd AS cwd
        FROM observations o
        JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.project = ? AND o.branch IS NULL AND s.cwd IS NOT NULL AND s.cwd != ''
      `)
      .all(project) as Array<{ id: number; epoch: number; cwd: string }>;

    const assignments: Array<{ id: number; branch: string }> = [];
    for (const row of rows) {
      if (!path.isAbsolute(row.cwd) || !directoryExists(row.cwd)) continue;
      let transitions = reflogs.get(row.cwd);
      if (!transitions) {
        transitions = await readReflog(row.cwd);
        reflogs.set(row.cwd, transitions);
      }
      const branch = branchAtEpochMs(transitions, row.epoch);
      if (branch) assignments.push({ id: row.id, branch });
    }

    for (let offset = 0; offset < assignments.length; offset += BACKFILL_BATCH) {
      const batch = assignments.slice(offset, offset + BACKFILL_BATCH);
      db.transaction(() => {
        for (const { id, branch } of batch) update.run(branch, id);
      })();
    }

    db.prepare('INSERT OR REPLACE INTO branch_backfill_state (project, completed_at_epoch, tagged) VALUES (?, ?, ?)')
      .run(project, now(), assignments.length);
    totalTagged += assignments.length;
    if (assignments.length > 0) emitContextInvalidation({ projects: [project] }, 'branch backfill');
    logger.debug('DB', 'Branch backfill finished for a project', { project, tagged: assignments.length, notes: rows.length });
  }

  const left = (db.prepare('SELECT COUNT(*) AS n FROM observations WHERE branch IS NULL').get() as { n: number }).n;
  return { projects: pendingProjects.length, tagged: totalTagged, left };
}
