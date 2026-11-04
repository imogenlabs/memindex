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

export function queryAll<T>(db: Database, sql: string, ...params: unknown[]): T[] {
  const statement = db.prepare(sql);
  try {
    return statement.all(...(params as never[])) as T[];
  } finally {
    statement.finalize();
  }
}

export function queryFirst<T>(db: Database, sql: string, ...params: unknown[]): T | undefined {
  const statement = db.prepare(sql);
  try {
    return (statement.get(...(params as never[])) ?? undefined) as T | undefined;
  } finally {
    statement.finalize();
  }
}

export function execute(db: Database, sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number } {
  const statement = db.prepare(sql);
  try {
    const result = statement.run(...(params as never[]));
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  } finally {
    statement.finalize();
  }
}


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
  const pinColumns = db.query('PRAGMA table_info(memory_pins)').all() as TableColumn[];
  for (const [name, ddl] of [
    ['repo_id', 'ALTER TABLE memory_pins ADD COLUMN repo_id TEXT'],
    ['promoted', 'ALTER TABLE memory_pins ADD COLUMN promoted INTEGER NOT NULL DEFAULT 0'],
    ['orphaned', 'ALTER TABLE memory_pins ADD COLUMN orphaned INTEGER NOT NULL DEFAULT 0'],
    ['keep_on_branch', 'ALTER TABLE memory_pins ADD COLUMN keep_on_branch INTEGER NOT NULL DEFAULT 0'],
  ] as const) {
    if (!pinColumns.some(column => column.name === name)) db.run(ddl);
  }
  db.run(`
    CREATE TABLE IF NOT EXISTS branch_backfill_checkouts (
      project TEXT NOT NULL COLLATE NOCASE,
      cwd TEXT NOT NULL,
      completed_at_epoch INTEGER NOT NULL,
      tagged INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project, cwd)
    )
  `);
  createPinGeneration(db);
}

/**
 * A counter that moves on every change to memory_pins, kept by triggers. The cached panel's
 * freshness fingerprint reads it, so a pin that is changed and then changed back (promoted and
 * restored, orphaned and cleared) still invalidates a panel rendered in between.
 */
function createPinGeneration(db: Database): void {
  db.run('CREATE TABLE IF NOT EXISTS pin_generation (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL)');
  db.run('INSERT OR IGNORE INTO pin_generation (id, n) VALUES (1, 0)');
  for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    db.run(`CREATE TRIGGER IF NOT EXISTS memory_pins_generation_${event.toLowerCase()} AFTER ${event} ON memory_pins BEGIN UPDATE pin_generation SET n = n + 1 WHERE id = 1; END`);
  }
}

export class PinError extends Error {
  constructor(readonly reason: 'not_found' | 'why_too_long' | 'blank_branch', message: string) {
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
  promoted?: boolean;
  repoId?: string | null;
  orphaned?: boolean;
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
  input: { observationId: number; branch?: string | null; why?: string | null; repoId?: string | null; now?: number },
): { pin: Pin; created: boolean } {
  const observation = queryFirst<{ id: number; project: string }>(db, 'SELECT id, project FROM observations WHERE id = ?', input.observationId);
  if (!observation) throw new PinError('not_found', `No note with id ${input.observationId}.`);

  const branch = cleanBranchArg(input.branch);
  const why = normalizePinWhy(input.why);
  const now = input.now ?? Date.now();
  const repoId = input.repoId ?? null;
  const inserted = execute(
    db,
    'INSERT OR IGNORE INTO memory_pins (project, observation_id, branch, why, created_at_epoch, repo_id) VALUES (?, ?, ?, ?, ?, ?)',
    observation.project, observation.id, branch, why, now, repoId,
  );
  const pin = findPin(db, observation.project, observation.id, branch);
  if (!pin) throw new PinError('not_found', `The pin on note ${observation.id} could not be read back.`);
  if (inserted.changes > 0) return { pin, created: true };
  if (why !== null && why !== pin.why) execute(db, 'UPDATE memory_pins SET why = ? WHERE id = ?', why, pin.id);
  if (repoId !== null && !pin.repoId) execute(db, 'UPDATE memory_pins SET repo_id = ? WHERE id = ?', repoId, pin.id);
  return { pin: { ...pin, why: why ?? pin.why }, created: false };
}

function rowToPin(row: { id: number; observation_id: number; project: string; branch: string | null; why: string | null; created_at_epoch: number; promoted?: number | null; repo_id?: string | null; orphaned?: number | null }): Pin {
  return {
    id: row.id,
    observationId: row.observation_id,
    project: row.project,
    branch: row.branch,
    why: row.why,
    createdAtEpoch: row.created_at_epoch,
    promoted: Boolean(row.promoted),
    repoId: row.repo_id ?? null,
    orphaned: Boolean(row.orphaned),
  };
}

function findPin(db: Database, project: string, observationId: number, branch: string | null): Pin | null {
  const row = queryFirst<Parameters<typeof rowToPin>[0]>(db, "SELECT * FROM memory_pins WHERE project = ? COLLATE NOCASE AND observation_id = ? AND COALESCE(branch, '') = ?", project, observationId, branch ?? '');
  return row ? rowToPin(row) : null;
}

export type PinRemoval = { observationId: number } & ({ branch: string } | { projectWide: true } | { all: true });

/** A pin is removed only by naming what to remove: one branch, the project-wide pin, or all of them. */
export function removePins(db: Database, input: PinRemoval): number {
  if ('branch' in input) {
    const branch = input.branch.trim();
    if (!branch) throw new PinError('blank_branch', 'The branch name is blank.');
    return execute(db, 'DELETE FROM memory_pins WHERE observation_id = ? AND branch = ?', input.observationId, branch).changes;
  }
  if ('projectWide' in input) return execute(db, 'DELETE FROM memory_pins WHERE observation_id = ? AND (branch IS NULL OR promoted = 1)', input.observationId).changes;
  return execute(db, 'DELETE FROM memory_pins WHERE observation_id = ?', input.observationId).changes;
}

export interface PinnedNote extends Pin {
  type: string;
  title: string | null;
  scope: 'branch' | 'project' | 'orphaned';
}

/** Pins that apply on `branch`: those scoped to it first, then the project-wide ones. */
export function listPinnedNotes(db: Database, projects: string[], branch: string | null): PinnedNote[] {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0) return [];
  const placeholders = keys.map(() => '?').join(',');
  const wide = '(p.branch IS NULL OR p.promoted = 1)';
  const branchClause = branch === null ? `(${wide} OR p.orphaned = 1)` : `(${wide} OR p.branch = ? OR p.orphaned = 1)`;
  const rows = queryAll<Parameters<typeof rowToPin>[0] & { type: string; title: string | null }>(
    db,
    `
      SELECT p.id, p.observation_id, p.project, p.branch, p.why, p.created_at_epoch, p.promoted, p.repo_id, p.orphaned, o.type, o.title
      FROM memory_pins p
      JOIN observations o ON o.id = p.observation_id
      WHERE p.project COLLATE NOCASE IN (${placeholders}) AND ${branchClause}
      ORDER BY (p.branch IS NULL OR p.promoted = 1) ASC, p.orphaned ASC, p.created_at_epoch DESC, p.id DESC
    `,
    ...keys,
    ...(branch === null ? [] : [branch]),
  );
  const seen = new Set<number>();
  return rows
    .filter(row => !seen.has(row.observation_id) && seen.add(row.observation_id))
    .map(row => ({
      ...rowToPin(row),
      type: row.type,
      title: row.title,
      scope: row.promoted || row.branch === null ? 'project' as const : row.orphaned && row.branch !== branch ? 'orphaned' as const : 'branch' as const,
    }));
}

export function listAllPins(db: Database, projects?: string[]): Pin[] {
  const keys = projects?.length ? projectReadKeys(db, projects) : [];
  const where = keys.length ? `WHERE p.project COLLATE NOCASE IN (${keys.map(() => '?').join(',')})` : '';
  return queryAll<Parameters<typeof rowToPin>[0]>(db, `SELECT p.* FROM memory_pins p JOIN observations o ON o.id = p.observation_id ${where} ORDER BY p.id DESC`, ...keys).map(rowToPin);
}

export function pinnedObservationIds(db: Database, projects: string[], branch: string | null): Set<number> {
  return new Set(listPinnedNotes(db, projects, branch).map(note => note.observationId));
}

/**
 * Makes the pins of merged branches count for the whole project. Only pins recorded in this same
 * repository (repoId) move. The pin keeps its branch and gets promoted = 1, so unpromotePins can
 * put every one back, however many branches pinned the same note.
 */
export function promoteBranchPins(db: Database, projects: string[], mergedBranches: string[], repoId: string | null): number {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0 || mergedBranches.length === 0 || !repoId) return 0;
  const projectPlaceholders = keys.map(() => '?').join(',');
  const branchPlaceholders = mergedBranches.map(() => '?').join(',');
  return execute(
    db,
    `UPDATE memory_pins SET promoted = 1, orphaned = 0
     WHERE project COLLATE NOCASE IN (${projectPlaceholders}) AND branch IN (${branchPlaceholders})
       AND repo_id = ? AND keep_on_branch = 0 AND promoted = 0`,
    ...keys,
    ...mergedBranches,
    repoId,
  ).changes;
}

/**
 * Puts promoted pins back on their branch, and keeps them there: an explicit restore is never
 * undone by the automatic merge check. Pass a branch to restore one, or none for all.
 */
export function unpromotePins(db: Database, projects: string[], branch?: string | null): number {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0) return 0;
  const placeholders = keys.map(() => '?').join(',');
  return execute(
    db,
    `UPDATE memory_pins SET promoted = 0, keep_on_branch = 1
     WHERE project COLLATE NOCASE IN (${placeholders}) AND promoted = 1${branch ? ' AND branch = ?' : ''}`,
    ...keys,
    ...(branch ? [branch] : []),
  ).changes;
}

/**
 * Flags branch pins whose branch no longer exists locally (deleted or squash-merged) so the
 * panel lists them as orphaned instead of dropping them. A pin whose branch is back is cleared.
 */
export function markOrphanedPins(db: Database, projects: string[], localBranches: string[], repoId: string | null): number {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0 || !repoId) return 0;
  const projectPlaceholders = keys.map(() => '?').join(',');
  const rows = queryAll<{ id: number; branch: string; orphaned: number }>(
    db,
    `SELECT id, branch, orphaned FROM memory_pins WHERE project COLLATE NOCASE IN (${projectPlaceholders}) AND branch IS NOT NULL AND promoted = 0 AND repo_id = ?`,
    ...keys,
    repoId,
  );
  const live = new Set(localBranches);
  let changed = 0;
  db.transaction(() => {
    for (const row of rows) {
      const gone = live.has(row.branch) ? 0 : 1;
      if (gone === row.orphaned) continue;
      execute(db, 'UPDATE memory_pins SET orphaned = ? WHERE id = ?', gone, row.id);
      changed++;
    }
  })();
  return changed;
}

export function countBranchNotes(db: Database, projects: string[], branch: string | null): { onBranch: number; onProject: number } {
  const keys = projectReadKeys(db, projects);
  if (keys.length === 0) return { onBranch: 0, onProject: 0 };
  const placeholders = keys.map(() => '?').join(',');
  const row = queryFirst<{ total: number; on_branch: number | null }>(
    db,
    `
      SELECT COUNT(*) AS total, SUM(CASE WHEN branch = ? THEN 1 ELSE 0 END) AS on_branch
      FROM observations
      WHERE project COLLATE NOCASE IN (${placeholders}) OR merged_into_project COLLATE NOCASE IN (${placeholders})
    `,
    branch ?? '',
    ...keys,
    ...keys,
  );
  return { onBranch: branch === null ? 0 : row?.on_branch ?? 0, onProject: row?.total ?? 0 };
}

const BACKFILL_BATCH = 500;

export interface BackfillDeps {
  /** null means the reflog could not be read (no git, git error); the checkout stays pending. */
  readReflog: (cwd: string) => Promise<BranchTransition[] | null>;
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
 * the session folder's git reflog. Completion is tracked per checkout and only recorded when
 * the reflog was really read: a missing folder, an unmounted drive or a git error leaves the
 * checkout pending so a later run retries it. Only untagged notes are touched.
 */
export async function backfillBranches(
  db: Database,
  deps: Partial<BackfillDeps> = {},
): Promise<{ projects: number; tagged: number; left: number; pending: number }> {
  const { readReflog, directoryExists, now } = { ...defaultBackfillDeps, ...deps };
  const rows = queryAll<{ id: number; epoch: number; cwd: string; project: string }>(db, `
    SELECT o.id AS id, o.created_at_epoch AS epoch, s.cwd AS cwd, o.project AS project
    FROM observations o
    JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
    WHERE o.branch IS NULL AND s.cwd IS NOT NULL AND s.cwd != ''
      AND NOT EXISTS (
        SELECT 1 FROM branch_backfill_checkouts c WHERE c.project = o.project COLLATE NOCASE AND c.cwd = s.cwd
      )
  `);

  const byCheckout = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.project}\u0000${row.cwd}`;
    const list = byCheckout.get(key);
    if (list) list.push(row);
    else byCheckout.set(key, [row]);
  }

  const reflogs = new Map<string, BranchTransition[] | null>();
  const touchedProjects = new Set<string>();
  let totalTagged = 0;
  let pending = 0;

  for (const checkoutRows of byCheckout.values()) {
    const { cwd, project } = checkoutRows[0];
    if (!path.isAbsolute(cwd) || !directoryExists(cwd)) { pending++; continue; }
    if (!reflogs.has(cwd)) reflogs.set(cwd, await readReflog(cwd));
    const transitions = reflogs.get(cwd);
    if (!transitions) { pending++; continue; }

    const assignments: Array<{ id: number; branch: string }> = [];
    for (const row of checkoutRows) {
      const branch = branchAtEpochMs(transitions, row.epoch);
      if (branch) assignments.push({ id: row.id, branch });
    }
    for (let offset = 0; offset < assignments.length; offset += BACKFILL_BATCH) {
      const batch = assignments.slice(offset, offset + BACKFILL_BATCH);
      db.transaction(() => {
        for (const { id, branch } of batch) execute(db, 'UPDATE observations SET branch = ? WHERE id = ? AND branch IS NULL', branch, id);
      })();
    }
    execute(db, 'INSERT OR REPLACE INTO branch_backfill_checkouts (project, cwd, completed_at_epoch, tagged) VALUES (?, ?, ?, ?)', project, cwd, now(), assignments.length);
    totalTagged += assignments.length;
    if (assignments.length > 0) touchedProjects.add(project);
    logger.debug('DB', 'Branch backfill finished for a checkout', { project, tagged: assignments.length, notes: checkoutRows.length });
  }

  for (const project of touchedProjects) emitContextInvalidation({ projects: [project] }, 'branch backfill');
  const left = queryFirst<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM observations WHERE branch IS NULL')?.n ?? 0;
  return { projects: touchedProjects.size, tagged: totalTagged, left, pending };
}
