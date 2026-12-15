import { createHash } from 'crypto';
import { ChromaSyncState } from '../sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../sync/ChromaMcpManager.js';

import path from 'path';
import { existsSync, realpathSync, statSync } from 'fs';
import { gitRun } from '../../utils/git-run.js';
import { logger } from '../../utils/logger.js';
import { getPathModeProjectContextAsync, getProjectContextAsync } from '../../utils/project-name.js';
import { bareRepositoryProjectName } from '../../utils/worktree.js';
import { ChromaSync, MergedIntoProjectTarget } from '../sync/ChromaSync.js';
import { emitRemapProject, hasSyncLane } from '../sync/remap-outbox.js';
import { paths, USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { openConfiguredSqliteDatabase } from '../sqlite/connection.js';
import { emitContextInvalidation } from '../../shared/context-invalidation.js';

const DEFAULT_DATA_DIR = paths.dataDir();

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

export interface AdoptionResult {
  repoPath: string;
  parentProject: string;
  scannedWorktrees: number;
  mergedBranches: string[];
  orphanedWorktrees: string[];
  adoptedObservations: number;
  adoptedSummaries: number;
  /** Bare-repo worktree rows moved off the folder-only key they were stored under before #4958. */
  rekeyedSessions: number;
  rekeyedObservations: number;
  rekeyedSummaries: number;
  chromaUpdates: number;
  chromaFailed: number;
  dryRun: boolean;
  errors: Array<{ worktree: string; error: string }>;
}

export function emitWorktreeAdoptionInvalidation(
  adoption: Pick<
    AdoptionResult,
    'adoptedObservations' | 'adoptedSummaries' | 'rekeyedSessions' | 'rekeyedObservations' | 'rekeyedSummaries' | 'chromaUpdates'
  >,
): boolean {
  const rekeyed = adoption.rekeyedSessions > 0 || adoption.rekeyedObservations > 0 || adoption.rekeyedSummaries > 0;
  if (!rekeyed && adoption.adoptedObservations === 0 && adoption.adoptedSummaries === 0 && adoption.chromaUpdates === 0) {
    return false;
  }
  emitContextInvalidation('all', 'worktree-adoption', rekeyed ? 'removal' : 'additive');
  return true;
}

export function formatAdoptionErrors(errors: AdoptionResult['errors']): string {
  return errors.map(e => `${e.worktree}: ${e.error}`).join('; ');
}

interface WorktreeEntry {
  path: string;
  branch: string | null;
  head: string | null;
}

const GIT_TIMEOUT_MS = 15000;

class DryRunRollback extends Error {
  constructor() {
    super('dry-run rollback');
    this.name = 'DryRunRollback';
  }
}

async function gitCapture(cwd: string, args: string[], preservePathOutput = false): Promise<string | null> {
  const result = await gitRun(cwd, args, GIT_TIMEOUT_MS, preservePathOutput);
  return result.status === 0 ? result.stdout : null;
}

async function resolveMainRepoPath(cwd: string): Promise<string | null> {
  const commonDir = await gitCapture(cwd, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir'
  ], true);
  if (!commonDir) return null;

  const modulesMarker = `${path.sep}.git${path.sep}modules${path.sep}`;
  const normalized = commonDir.split('/').join(path.sep);
  const modulesIndex = normalized.indexOf(modulesMarker);
  if (modulesIndex !== -1) {
    const superprojectRoot = normalized.slice(0, modulesIndex);
    return existsSync(superprojectRoot) ? superprojectRoot : null;
  }

  if (commonDir.endsWith('/.git')) {
    const mainRoot = path.dirname(commonDir);
    return existsSync(mainRoot) ? mainRoot : null;
  }

  // A bare repository (`app.git`, `project/.bare`) has no checkout of its own:
  // the repository is the bare directory, and detectWorktree keys its worktrees
  // under bareRepositoryProjectName (#4958).
  if (await gitCapture(commonDir, ['rev-parse', '--is-bare-repository']) === 'true') {
    return commonDir;
  }

  const mainRoot = commonDir.replace(/\.git$/, '');
  return existsSync(mainRoot) ? mainRoot : null;
}

/** Whether `candidate` is `directory` or inside it, comparing real paths where they exist. */
function isPathInside(candidate: string, directory: string): boolean {
  const real = (p: string) => {
    try { return realpathSync(p); } catch { return path.resolve(p); }
  };
  const relative = path.relative(real(directory), real(candidate));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Before #4958 a worktree of a bare repository was not recognised as one, so its
 * rows were keyed on the worktree folder alone (`main`), a key every bare
 * repository's `main` worktree shared. Re-key the sessions whose recorded
 * checkout is inside this live worktree, with their observations and summaries,
 * to the worktree's `<repo>/<worktree>` key. Sessions recorded elsewhere, or
 * keyed from a git-remote slug or an environment name, keep their key.
 */
function rekeyBareWorktreeSessions(
  db: import('bun:sqlite').Database,
  worktreePath: string,
  legacyKey: string,
  worktreeKey: string,
  evidence: WriterEvidence,
  syncLane: boolean
): { sessions: number; observations: number; summaries: number } {
  const counts = { sessions: 0, observations: 0, summaries: 0 };
  if (!evidence.sessionCwd) return counts;
  const keySource = evidence.sessionKeySource ? 'project_key_source' : 'NULL';
  const sessions = db.prepare(
    `SELECT id, memory_session_id, cwd, ${keySource} AS key_source FROM sdk_sessions
      WHERE project = ? AND cwd IS NOT NULL AND cwd != ''`
  ).all(legacyKey) as Array<{ id: number; memory_session_id: string | null; cwd: string; key_source: string | null }>;

  const updateSession = db.prepare('UPDATE sdk_sessions SET project = ? WHERE id = ?');
  const updateObs = db.prepare('UPDATE observations SET project = ? WHERE project = ? AND memory_session_id = ?');
  const updateSum = db.prepare('UPDATE session_summaries SET project = ? WHERE project = ? AND memory_session_id = ?');
  for (const session of sessions) {
    if (session.key_source !== null && session.key_source !== 'path') continue;
    if (!isPathInside(session.cwd, worktreePath)) continue;
    counts.sessions += updateSession.run(worktreeKey, session.id).changes;
    if (!session.memory_session_id) continue;
    if (syncLane) {
      const remap = emitRemapProject(
        db,
        { project: legacyKey, memory_session_id: session.memory_session_id },
        { project: worktreeKey }
      );
      counts.observations += remap.observations;
      counts.summaries += remap.summaries;
    } else {
      counts.observations += updateObs.run(worktreeKey, legacyKey, session.memory_session_id).changes;
      counts.summaries += updateSum.run(worktreeKey, legacyKey, session.memory_session_id).changes;
    }
  }
  return counts;
}

/** Null means the inventory failed, which says nothing about which checkouts are live. */
async function listWorktrees(mainRepo: string): Promise<WorktreeEntry[] | null> {
  // NUL fields preserve newlines, tabs, and edge whitespace in checkout paths.
  const nulSeparated = await gitCapture(mainRepo, ['worktree', 'list', '--porcelain', '-z']);
  if (nulSeparated !== null) return parseWorktreeFields(nulSeparated.split('\0'));

  // `worktree list -z` needs Git 2.36. On older Git a newline in a path still truncates it.
  const lineSeparated = await gitCapture(mainRepo, ['worktree', 'list', '--porcelain']);
  return lineSeparated === null ? null : parseWorktreeFields(lineSeparated.split('\n'));
}

function parseWorktreeFields(fields: string[]): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: Partial<WorktreeEntry> = {};
  for (const line of fields) {
    if (line.startsWith('worktree ')) {
      if (current.path) entries.push({ path: current.path, branch: current.branch ?? null, head: current.head ?? null });
      current = { path: line.slice('worktree '.length), branch: null, head: null };
    } else if (line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim() || null;
    } else if (line.startsWith('branch ')) {
      const refName = line.slice('branch '.length).trim();
      current.branch = refName.startsWith('refs/heads/')
        ? refName.slice('refs/heads/'.length)
        : refName;
    } else if (line === '' && current.path) {
      entries.push({ path: current.path, branch: current.branch ?? null, head: current.head ?? null });
      current = {};
    }
  }
  if (current.path) entries.push({ path: current.path, branch: current.branch ?? null, head: current.head ?? null });
  return entries;
}

async function listOrphanProjectKeys(
  db: import('bun:sqlite').Database,
  parentProject: string,
  liveWorktreeProjects: Set<string>,
  includeAlreadyAdopted: boolean,
  writerEvidence: WriterEvidence
): Promise<string[]> {
  const prefix = `${parentProject}/`;
  const upperBound = `${parentProject}0`;
  const adoptedClause = includeAlreadyAdopted
    ? 'AND (merged_into_project IS NULL OR merged_into_project = ?)'
    : 'AND merged_into_project IS NULL';
  const params = includeAlreadyAdopted
    ? [prefix, upperBound, parentProject, prefix, upperBound, parentProject]
    : [prefix, upperBound, prefix, upperBound];

  const rows = db.prepare(
    `SELECT DISTINCT project FROM observations
      WHERE project >= ? AND project < ? ${adoptedClause}
     UNION
     SELECT DISTINCT project FROM session_summaries
      WHERE project >= ? AND project < ? ${adoptedClause}`
  ).all(...params) as Array<{ project: string }>;

  const candidates = rows
    .map(r => r.project)
    .filter(project => {
      if (liveWorktreeProjects.has(project)) return false;
      return project.length > prefix.length;
    });
  const orphans: string[] = [];
  for (const project of candidates) {
    if (await wasWrittenUnderRepository(db, project, parentProject, writerEvidence)) orphans.push(project);
  }
  return orphans;
}

interface WriterEvidence {
  sessionCwd: boolean;
  sessionKeySource: boolean;
  originDevice: boolean;
  checkoutsRecordedSinceEpoch: number | null;
}

function readWriterEvidence(
  db: import('bun:sqlite').Database,
  obsColumns: Array<{ name: string }>,
  sumColumns: Array<{ name: string }>
): WriterEvidence {
  const sessionColumns = db.prepare('PRAGMA table_info(sdk_sessions)').all() as Array<{ name: string }>;
  const checkoutsRecorded = db.prepare(
    'SELECT applied_at FROM schema_versions WHERE version = 53'
  ).get() as { applied_at: string } | undefined;
  const checkoutsRecordedSinceEpoch = checkoutsRecorded ? Date.parse(checkoutsRecorded.applied_at) : NaN;
  return {
    sessionCwd: sessionColumns.some(c => c.name === 'cwd'),
    sessionKeySource: sessionColumns.some(c => c.name === 'project_key_source'),
    originDevice: obsColumns.some(c => c.name === 'origin_device_id')
      && sumColumns.some(c => c.name === 'origin_device_id'),
    checkoutsRecordedSinceEpoch: Number.isFinite(checkoutsRecordedSinceEpoch) ? checkoutsRecordedSinceEpoch : null,
  };
}

async function wasWrittenUnderRepository(
  db: import('bun:sqlite').Database,
  candidateKey: string,
  parentProject: string,
  evidence: WriterEvidence
): Promise<boolean> {
  if (evidence.sessionCwd) {
    const keySource = evidence.sessionKeySource ? 'project_key_source' : 'NULL';
    const checkouts = db.prepare(
      `SELECT DISTINCT cwd, ${keySource} AS key_source FROM sdk_sessions
        WHERE project = ? AND cwd IS NOT NULL AND cwd != ''`
    ).all(candidateKey) as Array<{ cwd: string; key_source: string | null }>;
    if (checkouts.length > 0) {
      for (const { cwd, key_source } of checkouts) {
        if (!existsSync(cwd)) {
          if (key_source === null || key_source === 'path') continue;
          return false;
        }
        if (!(await getProjectContextAsync(cwd)).allProjects.includes(parentProject)) return false;
      }
      return true;
    }
  }

  const conditions = ['project = ?'];
  const params: Array<string | number> = [candidateKey];
  if (evidence.originDevice) {
    conditions.push('origin_device_id IS NULL');
  }
  if (evidence.checkoutsRecordedSinceEpoch !== null) {
    conditions.push('created_at_epoch < ?');
    params.push(evidence.checkoutsRecordedSinceEpoch);
  }
  const where = conditions.join(' AND ');
  const attributableRow = db.prepare(
    `SELECT 1 AS attributable FROM observations WHERE ${where}
     UNION ALL
     SELECT 1 AS attributable FROM session_summaries WHERE ${where}
     LIMIT 1`
  ).get(...params, ...params);
  return attributableRow != null;
}

async function listSubmodulePaths(mainRepo: string): Promise<string[] | null> {
  // Gitlinks identify submodules without parsing the human-readable path and
  // optional describe suffix from `git submodule status`.
  const raw = await gitCapture(mainRepo, ['ls-files', '--stage', '-z']);
  if (raw === null) return null;

  const paths = new Set<string>();
  for (const record of raw.split('\0')) {
    if (!record.startsWith('160000 ')) continue;
    const separator = record.indexOf('\t');
    if (separator === -1) continue;
    const absolute = path.resolve(mainRepo, record.slice(separator + 1));
    if (!existsSync(absolute) || paths.has(absolute)) continue;
    paths.add(absolute);
    // Only initialized submodules have their own Git directory marker. An
    // empty uninitialized checkout would otherwise rediscover the superproject.
    if (existsSync(path.join(absolute, '.git'))) {
      const nestedPaths = await listSubmodulePaths(absolute);
      if (nestedPaths === null) return null;
      for (const nested of nestedPaths) paths.add(nested);
    }
  }
  return [...paths];
}

async function resolveCandidateOids(mainRepo: string): Promise<Set<string>> {
  const oids = new Set<string>();
  for (const ref of ['HEAD', 'origin/HEAD', 'origin/main', 'origin/master']) {
    const result = await gitRun(mainRepo, ['rev-parse', '--verify', `${ref}^{commit}`], GIT_TIMEOUT_MS);
    if (result.status === 0 && result.stdout) oids.add(result.stdout);
  }
  return oids;
}

export async function hasProvenAncestry(mainRepo: string, worktreeHead: string, candidateOids: Set<string>): Promise<boolean> {
  for (const candidateOid of candidateOids) {
    const result = await gitRun(mainRepo, ['merge-base', '--is-ancestor', worktreeHead, candidateOid], GIT_TIMEOUT_MS);
    if (result.status === 0 && !result.error) return true;
  }
  return false;
}

interface AdoptedRows {
  observations: number[];
  summaries: number[];
  /** Names this set of rows in the SQLite database and vector collection verified. */
  digest: string;
}

/** Every row adopted into the parent project so far, whatever adopted it. */
function readAdoptedRows(db: import('bun:sqlite').Database, parentProject: string, scope: string): AdoptedRows {
  const adoptedIds = (table: 'observations' | 'session_summaries'): number[] =>
    (db.prepare(`SELECT id FROM ${table} WHERE merged_into_project = ? ORDER BY id`)
      .all(parentProject) as Array<{ id: number }>).map(row => row.id);
  const observations = adoptedIds('observations');
  const summaries = adoptedIds('session_summaries');
  const digest = createHash('sha256')
    .update(scope)
    .update(`observations:${observations.join(',')};session_summaries:${summaries.join(',')}`)
    .digest('hex');
  return { observations, summaries, digest };
}

export async function adoptMergedWorktrees(opts: {
  repoPath?: string;
  dataDirectory?: string;
  dryRun?: boolean;
  onlyBranch?: string;
} = {}): Promise<AdoptionResult> {
  const dataDirectory = opts.dataDirectory ?? DEFAULT_DATA_DIR;
  const dryRun = opts.dryRun ?? false;
  const startCwd = opts.repoPath ?? process.cwd();

  const mainRepo = await resolveMainRepoPath(startCwd);
  const mainRepoIsBare = mainRepo !== null && !existsSync(path.join(mainRepo, '.git'));
  const parentProject = !mainRepo ? '' : mainRepoIsBare
    ? bareRepositoryProjectName(mainRepo) ?? ''
    : (await getPathModeProjectContextAsync(mainRepo)).primary;
  const currentProject = mainRepo ? (await getProjectContextAsync(mainRepo)).primary : '';

  const result: AdoptionResult = {
    repoPath: mainRepo ?? startCwd,
    parentProject,
    scannedWorktrees: 0,
    mergedBranches: [],
    orphanedWorktrees: [],
    adoptedObservations: 0,
    adoptedSummaries: 0,
    rekeyedSessions: 0,
    rekeyedObservations: 0,
    rekeyedSummaries: 0,
    chromaUpdates: 0,
    chromaFailed: 0,
    dryRun,
    errors: []
  };

  if (!mainRepo) {
    logger.debug('SYSTEM', 'Worktree adoption skipped (not a git repo)', { startCwd });
    return result;
  }

  const dbPath = path.join(dataDirectory, 'memindex.db');
  if (!existsSync(dbPath)) {
    logger.debug('SYSTEM', 'Worktree adoption skipped (no DB yet)', { dbPath });
    return result;
  }

  const allWorktrees = await listWorktrees(mainRepo);
  const childWorktrees = (allWorktrees ?? []).filter(w => w.path !== mainRepo);
  result.scannedWorktrees = childWorktrees.length;

  let targets: WorktreeEntry[];
  if (opts.onlyBranch) {
    targets = childWorktrees.filter(w => w.branch === opts.onlyBranch);
  } else {
    const candidateOids = await resolveCandidateOids(mainRepo);
    targets = [];
    for (const w of childWorktrees) {
      if (
        w.head !== null &&
        (w.branch !== null || !candidateOids.has(w.head)) &&
        await hasProvenAncestry(mainRepo, w.head, candidateOids)
      ) {
        targets.push(w);
      }
    }
  }

  result.mergedBranches = targets
    .map(t => t.branch)
    .filter((b): b is string => b !== null);

  const adoptedChromaTargets: MergedIntoProjectTarget[] = [];
  let adoptedBefore: string | null = null;
  let adoptedAfter: AdoptedRows | null = null;

  // Checkpoints live in process-wide sync state, but callers can explicitly
  // adopt a different SQLite folder. Identical IDs there are not verified by a
  // read of this folder, nor by a read of a different Chroma database. Include
  // the SQLite file identity so replacing it cannot reuse an old verification.
  const databaseIdentity = statSync(dbPath);
  const chromaSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  const chromaEnabled = SettingsDefaultsManager.loadFromFile(path.join(dataDirectory, 'settings.json')).MEMINDEX_CHROMA_ENABLED !== 'false';
  const chromaManager = chromaEnabled ? ChromaMcpManager.getInstance() : null;
  let liveChromaScope = chromaManager?.getTargetScope?.();
  if (!dryRun && liveChromaScope === null) {
    try {
      if (!chromaManager!.usesBuiltInSearch()) await chromaManager!.ensureConnected();
      liveChromaScope = chromaManager!.getTargetScope();
    } catch {
      // Keep SQLite adoption available when search is unavailable. The patch
      // below reports any connection failure and leaves verification unset.
    }
  }
  const verificationScope = JSON.stringify([
    realpathSync(dbPath), databaseIdentity.dev, databaseIdentity.ino,
    liveChromaScope ?? [
      paths.chroma(),
      chromaSettings.MEMINDEX_CHROMA_MODE,
      chromaSettings.MEMINDEX_CHROMA_HOST,
      chromaSettings.MEMINDEX_CHROMA_PORT,
      chromaSettings.MEMINDEX_CHROMA_SSL,
      chromaSettings.MEMINDEX_CHROMA_TENANT,
      chromaSettings.MEMINDEX_CHROMA_DATABASE,
      chromaSettings.MEMINDEX_CHROMA_EMBEDDING_FUNCTION,
    ],
  ]);

  let db: import('bun:sqlite').Database | null = null;
  try {
    db = openConfiguredSqliteDatabase(dbPath);

    interface ColumnInfo { name: string }
    const obsColumns = db
      .prepare('PRAGMA table_info(observations)')
      .all() as ColumnInfo[];
    const sumColumns = db
      .prepare('PRAGMA table_info(session_summaries)')
      .all() as ColumnInfo[];
    const obsHasColumn = obsColumns.some(c => c.name === 'merged_into_project');
    const sumHasColumn = sumColumns.some(c => c.name === 'merged_into_project');
    if (!obsHasColumn || !sumHasColumn) {
      logger.debug(
        'SYSTEM',
        'Worktree adoption skipped (merged_into_project column missing; will run after migration)',
        { obsHasColumn, sumHasColumn }
      );
      return result;
    }
    const writerEvidence = readWriterEvidence(db, obsColumns, sumColumns);

    adoptedBefore = readAdoptedRows(db, parentProject, verificationScope).digest;

    // Only the rows this run adopts. Rows adopted earlier are covered by the
    // digest check after the transaction, not by reading them at every start.
    const selectObsForPatch = db.prepare(
      'SELECT id FROM observations WHERE project = ? AND merged_into_project IS NULL'
    );
    const selectSumForPatch = db.prepare(
      'SELECT id FROM session_summaries WHERE project = ? AND merged_into_project IS NULL'
    );
    const updateObs = db.prepare(
      'UPDATE observations SET merged_into_project = ? WHERE project = ? AND merged_into_project IS NULL'
    );
    const updateSum = db.prepare(
      'UPDATE session_summaries SET merged_into_project = ? WHERE project = ? AND merged_into_project IS NULL'
    );

    // Two-lane sync (plan Phase 3 task 2): this function runs on its OWN DB
    // connection, so the remap must be pure SQL — emitRemapProject bumps
    // sync_rev to R = 1+MAX per the SyncApply contract, re-nulls synced_at
    // on native rows, and queues the remap_project mutation op in the same
    // transaction. Pre-migration DBs (no sync lane yet) take the legacy
    // plain-UPDATE path.
    const syncLane = hasSyncLane(db);

    const adoptWorktreeInTransaction = (worktreeProject: string) => {
      const rows = selectObsForPatch.all(worktreeProject) as Array<{ id: number }>;
      const summaryRows = selectSumForPatch.all(worktreeProject) as Array<{ id: number }>;

      let obsChanges: number;
      let sumChanges: number;
      if (syncLane) {
        const remap = emitRemapProject(
          db!,
          { project: worktreeProject, merged_into_project_is_null: true },
          { merged_into_project: parentProject }
        );
        obsChanges = remap.observations;
        sumChanges = remap.summaries;
      } else {
        obsChanges = updateObs.run(parentProject, worktreeProject).changes;
        sumChanges = updateSum.run(parentProject, worktreeProject).changes;
      }
      for (const r of rows) {
        adoptedChromaTargets.push({ docType: 'observation', sqliteId: r.id });
      }
      for (const r of summaryRows) {
        adoptedChromaTargets.push({ docType: 'session_summary', sqliteId: r.id });
      }
      result.adoptedObservations += obsChanges;
      result.adoptedSummaries += sumChanges;
    };

    const pathModeProjectByCheckout = new Map<string, string>();
    for (const worktree of childWorktrees) {
      pathModeProjectByCheckout.set(worktree.path, (await getPathModeProjectContextAsync(worktree.path)).primary);
    }

    let orphanProjects: string[] = [];
    if (!opts.onlyBranch) {
      // A bare repository has no index to list submodules from.
      const submoduleCheckouts = mainRepoIsBare ? [] : await listSubmodulePaths(mainRepo);
      if (allWorktrees === null || submoduleCheckouts === null) {
        const error = `orphan sweep skipped: could not list ${allWorktrees === null ? 'worktrees' : 'submodules'}`;
        logger.warn('SYSTEM', 'Worktree adoption orphan sweep skipped', { repoPath: mainRepo, error });
        result.errors.push({ worktree: mainRepo, error });
      } else {
        const liveWorktreeProjects = new Set([currentProject]);
        for (const checkout of [...childWorktrees.map(w => w.path), ...submoduleCheckouts]) {
          liveWorktreeProjects.add(pathModeProjectByCheckout.get(checkout) ?? (await getPathModeProjectContextAsync(checkout)).primary);
          liveWorktreeProjects.add((await getProjectContextAsync(checkout)).primary);
        }
        for (const checkout of submoduleCheckouts) {
          for (const key of (await getPathModeProjectContextAsync(checkout)).allProjects) liveWorktreeProjects.add(key);
        }
        orphanProjects = await listOrphanProjectKeys(db, parentProject, liveWorktreeProjects, false, writerEvidence);
        result.orphanedWorktrees = orphanProjects;
      }
    }

    const targetLabels: Array<{ project: string; label: string }> = [];
    for (const wt of targets) {
      targetLabels.push({ project: (await getPathModeProjectContextAsync(wt.path)).primary, label: wt.path });
    }
    const adoptionTargets: Array<{ project: string; label: string }> = [
      ...targetLabels,
      ...orphanProjects.map(project => ({ project, label: `${project} (worktree removed)` })),
    ]
      .filter(target => target.project !== parentProject);

    const tx = db.transaction(() => {
      // Runs first, so the adoption below sees the re-keyed rows (#4958).
      if (mainRepoIsBare) {
        for (const worktree of childWorktrees) {
          const legacyKey = path.basename(worktree.path);
          const worktreeKey = pathModeProjectByCheckout.get(worktree.path)!;
          if (worktreeKey === legacyKey || !existsSync(worktree.path)) continue;
          const rekeyed = rekeyBareWorktreeSessions(db!, worktree.path, legacyKey, worktreeKey, writerEvidence, syncLane);
          result.rekeyedSessions += rekeyed.sessions;
          result.rekeyedObservations += rekeyed.observations;
          result.rekeyedSummaries += rekeyed.summaries;
        }
      }
      for (const target of adoptionTargets) {
        try {
          adoptWorktreeInTransaction(target.project);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logger.warn('SYSTEM', 'Worktree adoption skipped branch', {
            worktree: target.label,
            error: message
          });
          result.errors.push({ worktree: target.label, error: message });
        }
      }
      if (dryRun) {
        throw new DryRunRollback();
      }
    });

    try {
      tx();
    } catch (err) {
      if (err instanceof DryRunRollback) {
      } else if (err instanceof Error) {
        logger.error('SYSTEM', 'Worktree adoption transaction failed', {}, err);
        throw err;
      } else {
        logger.error('SYSTEM', 'Worktree adoption transaction failed with non-Error', { error: String(err) });
        throw err;
      }
    }
    if (!dryRun) adoptedAfter = readAdoptedRows(db, parentProject, verificationScope);
  } finally {
    db?.close();
  }

  const verifiedDigest = ChromaSyncState.getMergedPatchVerified(parentProject);
  if (
    adoptedAfter &&
    // Equal digests: every adopted row is one a full Chroma read already covered.
    adoptedAfter.digest !== verifiedDigest &&
    chromaEnabled
  ) {
    // The rows adopted before this run are the verified set: only this run's
    // rows are new to Chroma. Otherwise some adopted row was never covered (a
    // failed or interrupted patch, a `--branch` run, another process, a remap
    // from sync), so read them all.
    const readsEveryAdoptedRow = verifiedDigest !== adoptedBefore;
    const chromaTargets: MergedIntoProjectTarget[] = readsEveryAdoptedRow
      ? [
          ...adoptedAfter.observations.map(sqliteId => ({ docType: 'observation' as const, sqliteId })),
          ...adoptedAfter.summaries.map(sqliteId => ({ docType: 'session_summary' as const, sqliteId })),
        ]
      : adoptedChromaTargets;
    let patched = true;
    if (chromaTargets.length > 0) {
      const chromaSync = new ChromaSync('memindex');
      try {
        await chromaSync.updateMergedIntoProject(chromaTargets, parentProject);
        result.chromaUpdates = chromaTargets.length;
      } catch (err) {
        patched = false;
        if (err instanceof Error) {
          logger.error(
            'SYSTEM',
            'Worktree adoption Chroma patch failed (SQL already committed)',
            { parentProject, sqliteIdCount: chromaTargets.length },
            err
          );
        } else {
          logger.error(
            'SYSTEM',
            'Worktree adoption Chroma patch failed (SQL already committed)',
            { parentProject, sqliteIdCount: chromaTargets.length, error: String(err) }
          );
        }
        result.chromaFailed = chromaTargets.length;
      }
    }
    // A run that adopts rows records nothing: backfill may still be writing
    // their documents, so the next start reads once and records then.
    const adoptedNothing = adoptedAfter.digest === adoptedBefore;
    if (patched && readsEveryAdoptedRow && adoptedNothing
      && liveChromaScope === chromaManager?.getTargetScope?.()) {
      ChromaSyncState.markMergedPatchVerified(parentProject, adoptedAfter.digest);
    }
  }

  if (
    result.adoptedObservations > 0 ||
    result.adoptedSummaries > 0 ||
    result.rekeyedSessions > 0 ||
    result.chromaUpdates > 0 ||
    result.errors.length > 0
  ) {
    logger.info('SYSTEM', 'Worktree adoption applied', {
      parentProject,
      dryRun,
      scannedWorktrees: result.scannedWorktrees,
      mergedBranches: result.mergedBranches,
      orphanedWorktrees: result.orphanedWorktrees,
      adoptedObservations: result.adoptedObservations,
      adoptedSummaries: result.adoptedSummaries,
      rekeyedSessions: result.rekeyedSessions,
      rekeyedObservations: result.rekeyedObservations,
      rekeyedSummaries: result.rekeyedSummaries,
      chromaUpdates: result.chromaUpdates,
      chromaFailed: result.chromaFailed,
      errors: result.errors.length
    });
  }

  return result;
}

export async function adoptMergedWorktreesForAllKnownRepos(opts: {
  dataDirectory?: string;
  dryRun?: boolean;
} = {}): Promise<AdoptionResult[]> {
  const dataDirectory = opts.dataDirectory ?? DEFAULT_DATA_DIR;
  const dbPath = path.join(dataDirectory, 'memindex.db');
  const results: AdoptionResult[] = [];

  if (!existsSync(dbPath)) {
    logger.debug('SYSTEM', 'Worktree adoption skipped (no DB yet)', { dbPath });
    return results;
  }

  await yieldToEventLoop();

  let recordedCwds: string[] = [];
  let db: import('bun:sqlite').Database | null = null;
  try {
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    db = new Database(dbPath, { readonly: true });

    const sessionCols = db
      .prepare('PRAGMA table_info(sdk_sessions)')
      .all() as Array<{ name: string }>;
    if (!sessionCols.some(c => c.name === 'cwd')) {
      logger.debug(
        'SYSTEM',
        'Worktree adoption skipped (sdk_sessions.cwd missing; will run after migration)'
      );
      return results;
    }

    const hasPending = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'"
    ).get() as { name: string } | undefined;

    const cwdSources = ['SELECT cwd FROM sdk_sessions WHERE cwd IS NOT NULL AND cwd != \'\''];
    if (hasPending) {
      cwdSources.push('SELECT cwd FROM pending_messages WHERE cwd IS NOT NULL AND cwd != \'\'');
    }

    const cwdRows = db.prepare(
      `SELECT DISTINCT cwd FROM (${cwdSources.join(' UNION ')})`
    ).all() as Array<{ cwd: string }>;
    recordedCwds = cwdRows.map(row => row.cwd);
  } finally {
    db?.close();
  }

  const uniqueParents = new Set<string>();
  for (const cwd of recordedCwds) {
    if (!existsSync(cwd)) continue;
    const mainRepo = await resolveMainRepoPath(cwd);
    if (mainRepo) uniqueParents.add(mainRepo);
  }

  if (uniqueParents.size === 0) {
    logger.debug('SYSTEM', 'Worktree adoption found no known parent repos');
    return results;
  }

  for (const repoPath of uniqueParents) {
    await yieldToEventLoop();
    try {
      const result = await adoptMergedWorktrees({
        repoPath,
        dataDirectory,
        dryRun: opts.dryRun
      });
      results.push(result);
    } catch (err) {
      logger.warn(
        'SYSTEM',
        'Worktree adoption failed for parent repo (continuing)',
        { repoPath, error: err instanceof Error ? err.message : String(err) }
      );
    }
  }

  return results;
}
