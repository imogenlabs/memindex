import path from 'path';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeFileSync } from 'fs';
import { parseArgs } from 'node:util';
import { logger } from '../../utils/logger.js';
import { ChromaSync, type MergedIntoProjectTarget } from '../sync/ChromaSync.js';
import { emitRemapProject, hasSyncLane } from '../sync/remap-outbox.js';
import { resolveDbPath } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { openConfiguredSqliteDatabase } from '../sqlite/connection.js';
import { refreshTitleNormKeys } from '../sqlite/dedup-store.js';

export interface ParsedMovePlan {
  from: string;
  to: string;
  sessionIds: string[];
}

export interface SessionMoveOutcome {
  memorySessionId: string;
  status: 'moved' | 'would-move' | 'skipped';
  observations: number;
  summaries: number;
  sdkSessions: number;
  rev: string;
  reason?: string;
}

export interface ProjectSessionMoveResult {
  from: string;
  to: string;
  dryRun: boolean;
  sessions: SessionMoveOutcome[];
  totals: {
    sessionsMoved: number;
    sessionsSkipped: number;
    observations: number;
    summaries: number;
    sdkSessions: number;
  };
  chromaUpdates: number;
  chromaFailed: number;
  chromaAlreadyCurrent?: number;
  /** Durable original outcomes used to recover a reversal receipt on retry. */
  receiptSessions?: SessionMoveOutcome[];
  error?: string;
}

export interface ProjectSessionMoveReceipt {
  appliedAt: string;
  planFile: string;
  from: string;
  to: string;
  ranIn: 'worker' | 'cli';
  totals: ProjectSessionMoveResult['totals'];
  chromaUpdates: number;
  chromaFailed: number;
  error?: string;
  sessions: Array<{
    memorySessionId: string;
    classification: 'move' | 'skipped';
    status: 'moved' | 'skipped';
    observations: number;
    summaries: number;
    sdkSessions: number;
    rev: string;
    reason?: string;
  }>;
}

export interface ProjectSessionMoveCommandResult extends ProjectSessionMoveResult {
  ranIn: 'worker' | 'cli';
  receiptPath?: string;
}

export function parseProjectMoveApplyArgs(args: string[]): { planPath: string; apply: boolean } {
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      plan: { type: 'string' },
      apply: { type: 'boolean' },
    },
  });
  const planPath = values.plan;
  if (!planPath || !planPath.trim()) {
    throw new Error('Usage: memindex projects move --plan <plan.json> [--apply]');
  }
  return { planPath, apply: values.apply === true };
}

function validateMoveProjects(from: unknown, to: unknown): { from: string; to: string } {
  if (typeof from !== 'string' || typeof to !== 'string' || !from.trim() || !to.trim()) {
    throw new Error('projects move plan needs non-empty "from" and "to" projects');
  }
  if (from === to) {
    throw new Error(`projects move: "from" and "to" are both "${from}"`);
  }
  return { from, to };
}

export function loadMovePlanFile(planPath: string): ParsedMovePlan {
  if (!existsSync(planPath)) {
    throw new Error(`Move plan file not found: ${planPath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(planPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Invalid JSON in move plan ${planPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Move plan must be a JSON object');
  }
  const plan = parsed as Record<string, unknown>;
  const { from, to } = validateMoveProjects(plan.from, plan.to);
  if (!Array.isArray(plan.sessions)) {
    throw new Error('Move plan must contain a "sessions" array');
  }

  const seen = new Set<string>();
  const sessionIds: string[] = [];
  for (const entry of plan.sessions) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Each entry in move plan "sessions" must be an object');
    }
    const session = entry as Record<string, unknown>;
    if (session.classification !== 'move') continue;
    if (typeof session.memorySessionId !== 'string' || !session.memorySessionId.trim()) {
      throw new Error('Move plan entry with classification "move" is missing a valid memorySessionId');
    }
    if (Buffer.byteLength(session.memorySessionId, 'utf8') > 4096) {
      throw new Error('Move plan memorySessionId exceeds 4096 UTF-8 bytes');
    }
    if (!seen.has(session.memorySessionId)) {
      seen.add(session.memorySessionId);
      sessionIds.push(session.memorySessionId);
    }
  }

  return { from, to, sessionIds };
}

interface ProjectSessionMoveOptions {
  from: string;
  to: string;
  sessionIds: string[];
  dataDirectory?: string;
  dryRun?: boolean;
  beforeApply?: () => void;
}

// Own SQLite changes and the dependent Chroma read/patch as one operation.
// A reversal must not overtake the search patch of an earlier move.
const moveTails = new Map<string, Promise<void>>();

export async function moveProjectSessions(opts: ProjectSessionMoveOptions): Promise<ProjectSessionMoveResult> {
  const key = path.resolve(opts.dataDirectory ? path.join(opts.dataDirectory, 'memindex.db') : resolveDbPath());
  const previous = moveTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const tail = new Promise<void>(resolve => { release = resolve; });
  moveTails.set(key, tail);
  await previous;
  let processLock: Database | undefined;
  try {
    if (opts.dryRun === false) {
      // Keep a separate SQLite lock through the final search patch, including
      // after HTTP shutdown. The OS releases it if this process exits.
      processLock = new Database(path.join(path.dirname(key), '.project-session-move.db'), { create: true });
      try {
        processLock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
      } catch {
        throw new Error('A project session move is still in progress. Wait for it to finish before retrying or reversing.');
      }
      opts.beforeApply?.();
    }
    return await moveProjectSessionsUnlocked(opts);
  } finally {
    processLock?.close();
    release();
    if (moveTails.get(key) === tail) moveTails.delete(key);
  }
}

async function moveProjectSessionsUnlocked(opts: ProjectSessionMoveOptions): Promise<ProjectSessionMoveResult> {
  // Preserve literal project spellings — never trim from/to.
  const { from, to } = validateMoveProjects(opts.from, opts.to);
  if (!Array.isArray(opts.sessionIds)) {
    throw new Error('projects move requires a sessionIds array');
  }

  const dryRun = opts.dryRun ?? true;
  const dedupedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of opts.sessionIds) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('projects move sessionIds must contain non-empty strings');
    }
    if (Buffer.byteLength(id, 'utf8') > 4096) {
      throw new Error('projects move memorySessionId exceeds 4096 UTF-8 bytes');
    }
    if (!seen.has(id)) {
      seen.add(id);
      dedupedIds.push(id);
    }
  }

  // A retry may use a copied plan, but a different session selection must not
  // inherit another move's reversal entries. Normalize order and duplicates.
  const operationId = createHash('sha256')
    .update(JSON.stringify([from, to, [...dedupedIds].sort()])).digest('hex');

  const dbPath = opts.dataDirectory ? path.join(opts.dataDirectory, 'memindex.db') : resolveDbPath();
  if (!existsSync(dbPath)) {
    throw new Error(`No memindex database at ${dbPath}`);
  }

  const result: ProjectSessionMoveResult = {
    from,
    to,
    dryRun,
    sessions: [],
    totals: {
      sessionsMoved: 0,
      sessionsSkipped: 0,
      observations: 0,
      summaries: 0,
      sdkSessions: 0,
    },
    chromaUpdates: 0,
    chromaFailed: 0,
  };

  const chromaTargets: MergedIntoProjectTarget[] = [];
  const db = openConfiguredSqliteDatabase(dbPath);
  try {
    if (!dryRun) {
      // Persist each outcome in the SAME transaction as its moved rows. A lost
      // HTTP response or failed receipt write can then be recovered by retry.
      db.exec(`CREATE TABLE IF NOT EXISTS project_session_move_operation_receipts (
        operation_id TEXT NOT NULL, memory_session_id TEXT NOT NULL,
        outcome TEXT NOT NULL, PRIMARY KEY (operation_id, memory_session_id)
      )`);
      result.receiptSessions = [];
    }
    const syncLanePresent = hasSyncLane(db);
    const selectObsIds = db.prepare(
      'SELECT id FROM observations WHERE project = ? AND memory_session_id = ?'
    );
    const selectSumIds = db.prepare(
      'SELECT id FROM session_summaries WHERE project = ? AND memory_session_id = ?'
    );
    // Prompts carry no project column; search reads it from their session, so
    // only their search-index metadata needs the new project.
    const selectPromptIds = db.prepare(
      `SELECT up.id FROM user_prompts up
         JOIN sdk_sessions s ON s.id = up.session_db_id
        WHERE s.memory_session_id = ? AND s.project = ?`
    );
    const promptTargets = (memorySessionId: string): MergedIntoProjectTarget[] =>
      (selectPromptIds.all(memorySessionId, to) as Array<{ id: number }>)
        .map(row => ({ docType: 'user_prompt' as const, sqliteId: row.id }));
    const countSdkSessions = db.prepare(
      'SELECT COUNT(*) AS n FROM sdk_sessions WHERE memory_session_id = ? AND project = ?'
    );
    const updateSdkSessions = db.prepare(
      'UPDATE sdk_sessions SET project = ? WHERE memory_session_id = ? AND project = ?'
    );
    const legacyUpdateObs = db.prepare(
      'UPDATE observations SET project = ? WHERE project = ? AND memory_session_id = ?'
    );
    const legacyUpdateSum = db.prepare(
      'UPDATE session_summaries SET project = ? WHERE project = ? AND memory_session_id = ?'
    );

    const processSession = db.transaction((memorySessionId: string): {
      outcome: SessionMoveOutcome;
      targets: MergedIntoProjectTarget[];
    } => {
      const obsRows = selectObsIds.all(from, memorySessionId) as Array<{ id: number }>;
      const sumRows = selectSumIds.all(from, memorySessionId) as Array<{ id: number }>;
      const sdkCount = (countSdkSessions.get(memorySessionId, from) as { n: number }).n;

      if ((obsRows.length > 0 || sumRows.length > 0 || sdkCount > 0) && (
        selectObsIds.all(to, memorySessionId).length > 0 ||
        selectSumIds.all(to, memorySessionId).length > 0 ||
        (countSdkSessions.get(memorySessionId, to) as { n: number }).n > 0
      )) {
        return {
          outcome: {
            memorySessionId, status: 'skipped', observations: 0, summaries: 0,
            sdkSessions: 0, rev: '0',
            reason: 'session already has destination rows; moving it would not be safely reversible',
          },
          targets: [],
        };
      }

      if (obsRows.length === 0 && sumRows.length === 0 && sdkCount === 0) {
        // Already moved: hand its rows in <to> back as Chroma targets, so running
        // the command again repeats a metadata patch that failed after commit.
        const retryTargets: MergedIntoProjectTarget[] = dryRun ? [] : [
          ...(selectObsIds.all(to, memorySessionId) as Array<{ id: number }>)
            .map(row => ({ docType: 'observation' as const, sqliteId: row.id })),
          ...(selectSumIds.all(to, memorySessionId) as Array<{ id: number }>)
            .map(row => ({ docType: 'session_summary' as const, sqliteId: row.id })),
          ...promptTargets(memorySessionId),
        ];
        return {
          outcome: {
            memorySessionId,
            status: 'skipped',
            observations: 0,
            summaries: 0,
            sdkSessions: 0,
            rev: '0',
            reason: 'already moved / not found',
          },
          targets: retryTargets,
        };
      }

      if (dryRun) {
        return {
          outcome: {
            memorySessionId,
            status: 'would-move',
            observations: obsRows.length,
            summaries: sumRows.length,
            sdkSessions: sdkCount,
            rev: '0',
          },
          targets: [],
        };
      }

      let obsMoved: number;
      let sumMoved: number;
      let rev = '0';

      if (syncLanePresent) {
        const remap = emitRemapProject(
          db,
          { project: from, memory_session_id: memorySessionId },
          { project: to },
          sdkCount > 0,
        );
        obsMoved = remap.observations;
        sumMoved = remap.summaries;
        rev = remap.rev;
      } else {
        if (obsRows.length > 0) legacyUpdateObs.run(to, from, memorySessionId);
        refreshTitleNormKeys(db, obsRows.map(row => row.id));
        if (sumRows.length > 0) legacyUpdateSum.run(to, from, memorySessionId);
        obsMoved = obsRows.length;
        sumMoved = sumRows.length;
      }

      if (sdkCount > 0) {
        updateSdkSessions.run(to, memorySessionId, from);
      }

      const targets: MergedIntoProjectTarget[] = [
        ...obsRows.map(row => ({ docType: 'observation' as const, sqliteId: row.id })),
        ...sumRows.map(row => ({ docType: 'session_summary' as const, sqliteId: row.id })),
        ...promptTargets(memorySessionId),
      ];

      const outcome: SessionMoveOutcome = {
        memorySessionId,
        status: 'moved',
        observations: obsMoved,
        summaries: sumMoved,
        sdkSessions: sdkCount,
        rev,
      };
      db.prepare(`INSERT OR REPLACE INTO project_session_move_operation_receipts
        (operation_id, memory_session_id, outcome) VALUES (?, ?, ?)`)
        .run(operationId, memorySessionId, JSON.stringify(outcome));
      return { outcome, targets };
    });

    for (const memorySessionId of dedupedIds) {
      let processed: ReturnType<typeof processSession>;
      try {
        processed = processSession(memorySessionId);
      } catch (error) {
        result.error = `Session ${memorySessionId}: ${error instanceof Error ? error.message : String(error)}`;
        break;
      }
      const { outcome, targets } = processed;
      result.sessions.push(outcome);
      if (result.receiptSessions) {
        const inDestination = (countSdkSessions.get(memorySessionId, to) as { n: number }).n > 0 ||
          selectObsIds.all(to, memorySessionId).length > 0 || selectSumIds.all(to, memorySessionId).length > 0;
        const saved = outcome.status === 'skipped' && outcome.reason === 'already moved / not found' && inDestination
          ? db.prepare(`SELECT outcome FROM project_session_move_operation_receipts
              WHERE operation_id = ? AND memory_session_id = ?`)
            .get(operationId, memorySessionId) as { outcome: string } | undefined
          : undefined;
        result.receiptSessions.push(saved ? JSON.parse(saved.outcome) : outcome);
      }
      if (outcome.status === 'skipped') {
        result.totals.sessionsSkipped++;
        for (const target of targets) chromaTargets.push(target);
      } else {
        result.totals.sessionsMoved++;
        result.totals.observations += outcome.observations;
        result.totals.summaries += outcome.summaries;
        result.totals.sdkSessions += outcome.sdkSessions;
        for (const target of targets) chromaTargets.push(target);
      }
    }
  } finally {
    db.close();
  }

  if (
    !dryRun &&
    chromaTargets.length > 0 &&
    SettingsDefaultsManager.loadFromFile(path.join(path.dirname(dbPath), 'settings.json')).MEMINDEX_CHROMA_ENABLED !== 'false'
  ) {
    const currentDb = openConfiguredSqliteDatabase(dbPath);
    try {
      const counts = await new ChromaSync('memindex').updateProject(chromaTargets, to, target => {
        const row = target.docType === 'user_prompt'
          ? currentDb.prepare(`SELECT s.project FROM user_prompts up
              JOIN sdk_sessions s ON s.id = up.session_db_id WHERE up.id = ?`).get(target.sqliteId)
          : currentDb.prepare(`SELECT project FROM ${target.docType === 'observation' ? 'observations' : 'session_summaries'} WHERE id = ?`).get(target.sqliteId);
        return (row as { project: string } | undefined)?.project;
      });
      result.chromaUpdates = counts.updated;
      result.chromaAlreadyCurrent = counts.alreadyCurrent;
      result.chromaFailed = counts.failed;
    } catch (error) {
      result.chromaFailed = chromaTargets.length;
      logger.warn('SYSTEM', 'Project session move committed; Chroma metadata patch failed (run again to retry)', {
        from,
        to,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      currentDb.close();
    }
  }

  logger.info('SYSTEM', 'Project session move finished', {
    from,
    to,
    dryRun,
    ...result.totals,
    chromaUpdates: result.chromaUpdates,
    chromaFailed: result.chromaFailed,
  });
  return result;
}

export function buildMoveReceiptPath(planPath: string, appliedAt: Date): string {
  const timestamp = appliedAt.toISOString().replace(/[:.]/g, '-');
  const base = planPath.replace(/\.json$/i, '');
  return `${base}.applied-${timestamp}.json`;
}

function writeMoveReceipt(
  planPath: string,
  result: ProjectSessionMoveResult,
  ranIn: 'worker' | 'cli',
  appliedAt: Date,
  receiptFd: number,
): string {
  const receiptPath = buildMoveReceiptPath(planPath, appliedAt);
  const sessions = result.receiptSessions ?? result.sessions;
  const moved = sessions.filter(session => session.status === 'moved');
  const receipt: ProjectSessionMoveReceipt = {
    appliedAt: appliedAt.toISOString(),
    planFile: path.resolve(planPath),
    from: result.from,
    to: result.to,
    ranIn,
    totals: {
      sessionsMoved: moved.length,
      sessionsSkipped: sessions.length - moved.length,
      observations: moved.reduce((total, session) => total + session.observations, 0),
      summaries: moved.reduce((total, session) => total + session.summaries, 0),
      sdkSessions: moved.reduce((total, session) => total + session.sdkSessions, 0),
    },
    chromaUpdates: result.chromaUpdates,
    chromaFailed: result.chromaFailed,
    ...(result.error ? { error: result.error } : {}),
    sessions: sessions.map(session => ({
      memorySessionId: session.memorySessionId,
      classification: session.status === 'moved' ? 'move' : 'skipped',
      status: session.status === 'moved' ? 'moved' : 'skipped',
      observations: session.observations,
      summaries: session.summaries,
      sdkSessions: session.sdkSessions,
      rev: session.rev,
      ...(session.reason ? { reason: session.reason } : {}),
    })),
  };
  writeFileSync(receiptFd, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  fsyncSync(receiptFd);
  return receiptPath;
}

const WORKER_MOVE_TIMEOUT_MS = 10 * 60 * 1000;

export async function runProjectMoveSessionsCommand(
  opts: {
    planPath: string;
    apply?: boolean;
    dataDirectory?: string;
  },
  requestWorker: typeof workerHttpRequest = workerHttpRequest,
): Promise<ProjectSessionMoveCommandResult> {
  const plan = loadMovePlanFile(opts.planPath);
  const dryRun = !(opts.apply ?? false);
  let appliedAt = new Date();
  // Reserve the output before any request can commit a move. Keep the open
  // descriptor so directory permissions changing later cannot lose the result.
  let receiptFd: number | undefined;
  while (!dryRun && receiptFd === undefined) {
    try {
      receiptFd = openSync(buildMoveReceiptPath(opts.planPath, appliedAt), 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      appliedAt = new Date(appliedAt.getTime() + 1);
    }
  }

  try {
    let response: Response | null = null;
    try {
      response = await requestWorker('/api/projects/move-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: plan.from,
          to: plan.to,
          sessionIds: plan.sessionIds,
          dryRun,
        }),
        timeoutMs: WORKER_MOVE_TIMEOUT_MS,
      });
    } catch (error: unknown) {
      // A timeout or reset can follow an accepted POST. The worker still owns
      // that move; only a refused connection proves no request reached it.
      if (!isConnectionRefusedError(error)) throw error;
      logger.info('SYSTEM', 'Worker connection refused; running the project session move in this process', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    let result: ProjectSessionMoveResult;
    let ranIn: 'worker' | 'cli';

    if (response && response.status !== 404) {
      const body = await response.text();
      if (!response.ok) {
        throw new Error(`The worker refused the project session move (HTTP ${response.status}): ${body}`);
      }
      result = JSON.parse(body) as ProjectSessionMoveResult;
      ranIn = 'worker';
    } else {
      result = await moveProjectSessions({
        from: plan.from,
        to: plan.to,
        sessionIds: plan.sessionIds,
        dryRun,
        dataDirectory: opts.dataDirectory,
      });
      ranIn = 'cli';
    }

    if (!dryRun) {
      const receiptPath = writeMoveReceipt(opts.planPath, result, ranIn, appliedAt, receiptFd!);
      if (result.error) throw new Error(`${result.error}. Receipt: ${receiptPath}`);
      return { ...result, ranIn, receiptPath };
    }
    if (result.error) throw new Error(result.error);
    return { ...result, ranIn };
  } finally {
    if (receiptFd !== undefined) closeSync(receiptFd);
  }
}

export function formatProjectSessionMoveResult(result: ProjectSessionMoveCommandResult): string {
  const header = `Project session move ${result.dryRun ? '(dry-run)' : '(applied)'}${result.ranIn === 'worker' ? ' by the running worker' : ''}`;
  const lines = [
    header,
    `  From: ${result.from}`,
    `  To:   ${result.to}`,
    '',
    'Sessions:',
  ];

  if (result.sessions.length === 0) {
    lines.push('  (none with classification "move")');
  } else {
    for (const session of result.sessions) {
      if (session.status === 'skipped') {
        lines.push(`  ${session.memorySessionId}: skipped (${session.reason ?? 'already moved / not found'})`);
      } else if (result.dryRun) {
        lines.push(`  ${session.memorySessionId}: would move ${session.observations} observations, ${session.summaries} summaries, ${session.sdkSessions} sdk_sessions`);
      } else {
        lines.push(`  ${session.memorySessionId}: moved ${session.observations} observations, ${session.summaries} summaries, ${session.sdkSessions} sdk_sessions (rev ${session.rev})`);
      }
    }
  }

  lines.push('');
  lines.push('Totals:');
  lines.push(`  Sessions ${result.dryRun ? 'to move' : 'moved'}: ${result.totals.sessionsMoved}`);
  lines.push(`  Sessions skipped: ${result.totals.sessionsSkipped}`);
  lines.push(`  Observations:     ${result.totals.observations}`);
  lines.push(`  Summaries:        ${result.totals.summaries}`);
  lines.push(`  sdk_sessions:     ${result.totals.sdkSessions}`);

  if (result.dryRun) {
    lines.push('');
    lines.push('Nothing was written. Re-run with --apply to move these sessions.');
  } else {
    lines.push(`  Chroma docs updated:  ${result.chromaUpdates}`);
    if (result.chromaFailed > 0) {
      lines.push(`  Chroma sync failures: ${result.chromaFailed} (run again to retry)`);
    }
    if (result.receiptPath) {
      lines.push(`  Receipt:              ${result.receiptPath}`);
    }
  }

  return lines.join('\n');
}
