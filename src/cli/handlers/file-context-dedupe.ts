import { Database } from 'bun:sqlite';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { resolveDbPath } from '../../shared/paths.js';
import { applySqliteConnectionPragmas } from '../../services/sqlite/connection.js';
import { logger } from '../../utils/logger.js';

const GATE_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS file_context_injections (
    session_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    observation_epoch INTEGER NOT NULL,
    injected_at_epoch INTEGER NOT NULL,
    PRIMARY KEY (session_id, file_path)
  )
`;

const CLAIM_GATE_SQL = `
  INSERT INTO file_context_injections
    (session_id, file_path, observation_epoch, injected_at_epoch)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(session_id, file_path) DO UPDATE SET
    observation_epoch = excluded.observation_epoch,
    injected_at_epoch = excluded.injected_at_epoch
  WHERE excluded.observation_epoch > file_context_injections.observation_epoch
  RETURNING 1 AS claimed
`;

const SELECT_SESSION_SEEN_SQL = `
  SELECT 1 AS hit FROM file_context_injections WHERE session_id = ? LIMIT 1
`;

const DELETE_EXPIRED_SQL = `
  DELETE FROM file_context_injections WHERE injected_at_epoch < ?
`;

const DAY_MS = 86_400_000;
const GATE_ROW_TTL_DAYS = 7;
const GATE_ROW_TTL_MS = GATE_ROW_TTL_DAYS * DAY_MS;

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isLockContention(err: unknown): boolean {
  return err != null && typeof err === 'object' && 'code' in err
    && (err.code === 'SQLITE_BUSY' || err.code === 'SQLITE_LOCKED');
}

function closeQuietly(db: Database): void {
  try {
    db.close();
  } catch {
  }
}

let cachedGateDb: { path: string; db: Database } | null = null;

function openGateDb(): Database | null {
  const dbPath = resolveDbPath();
  if (cachedGateDb?.path === dbPath) return cachedGateDb.db;
  if (cachedGateDb) {
    closeQuietly(cachedGateDb.db);
    cachedGateDb = null;
  }

  let opened: Database | null = null;
  try {
    mkdirSync(dirname(dbPath), { recursive: true });
    opened = new Database(dbPath);
    applySqliteConnectionPragmas(opened, { busyTimeoutMs: 0 });
    opened.run(GATE_TABLE_DDL);
    cachedGateDb = { path: dbPath, db: opened };
    return cachedGateDb.db;
  } catch (err) {
    if (isLockContention(err)) throw err;
    logger.debug('HOOK', 'file-context gate database unavailable, skipping dedupe', {
      dbPath,
      error: describeError(err),
    });
    return null;
  } finally {
    if (opened && cachedGateDb?.db !== opened) closeQuietly(opened);
  }
}

function pruneExpiredRows(db: Database, sessionId: string, now: number): void {
  if (db.query(SELECT_SESSION_SEEN_SQL).get(sessionId) != null) return;
  db.query(DELETE_EXPIRED_SQL).run(now - GATE_ROW_TTL_MS);
}

export function claimFileContextInjection(
  sessionId: string,
  resolvedPath: string,
  newestObservationEpoch: number,
): boolean {
  if (!sessionId) return true;

  try {
    const db = openGateDb();
    if (!db) return true;
    const now = Date.now();
    pruneExpiredRows(db, sessionId, now);
    return db.query(CLAIM_GATE_SQL).all(sessionId, resolvedPath, newestObservationEpoch, now)[0] != null;
  } catch (err) {
    if (isLockContention(err)) {
      logger.debug('HOOK', 'file-context gate busy, skipping supplementary history');
      return false;
    }
    logger.debug('HOOK', 'file-context gate claim failed, injecting without dedupe', {
      error: describeError(err),
    });
    return true;
  }
}
