import { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';

export const SQLITE_BUSY_TIMEOUT_MS = 5000;
export const SQLITE_JOURNAL_SIZE_LIMIT_BYTES = 4194304;

export const LATEST_SCHEMA_VERSION = 73;

export const SCHEMA_UPDATE_COMMAND = 'npx memindex@latest update';

/** A restored database cannot accept writes until its cloud history is recovered. */
export function snapshotSyncRecoveryDevice(db: Database): string | null {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'snapshot_sync_recovery'");
  try {
    if (!table.get()) return null;
  } finally {
    table.finalize();
  }
  const state = db.prepare('SELECT device_id FROM snapshot_sync_recovery WHERE id = 1');
  try {
    return (state.get() as { device_id: string } | null)?.device_id ?? null;
  } finally {
    state.finalize();
  }
}

export function assertSnapshotSyncRecoveryComplete(db: Database): void {
  if (snapshotSyncRecoveryDevice(db) !== null) {
    throw new Error('Snapshot cloud recovery is pending. Start MemIndex to recover cloud notes before writing new memories.');
  }
}

/**
 * What the writer stamp says while the older migrations run. The stamp moves up to
 * LATEST_SCHEMA_VERSION only inside the transaction that applies the final numbered migration, so a
 * migration that fails leaves the database at the last completed migration and openable by a compatible release.
 */
export const BASE_SCHEMA_VERSION = 66;

export function readSchemaWriterStamp(db: Database): number {
  const statement = db.prepare('PRAGMA user_version');
  try {
    return (statement.get() as { user_version: number }).user_version;
  } finally {
    statement.finalize();
  }
}

export class SchemaNewerThanBinaryError extends Error {
  readonly reason = 'schema_newer_than_binary' as const;

  constructor(message: string) {
    super(message);
    this.name = 'SchemaNewerThanBinaryError';
  }
}

export function assertSchemaWriterCompatible(db: Database, latestKnownSchemaVersion: number): void {
  db.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
  const stamp = readSchemaWriterStamp(db);
  if (stamp <= latestKnownSchemaVersion) {
    return;
  }
  throw new SchemaNewerThanBinaryError(
    `Your memory database is newer than this MemIndex (schema v${stamp}, this plugin knows v${latestKnownSchemaVersion}), ` +
    `so memory is not being saved. Update the plugin: ${SCHEMA_UPDATE_COMMAND}`,
  );
}

export function checkAndRaiseSchemaWriterStampInTransaction(db: Database, latestKnownSchemaVersion: number): void {
  assertSchemaWriterCompatible(db, latestKnownSchemaVersion);
  if (readSchemaWriterStamp(db) < latestKnownSchemaVersion) {
    db.run(`PRAGMA user_version = ${latestKnownSchemaVersion}`);
  }
}

export function claimSchemaWriter(db: Database, latestKnownSchemaVersion: number): void {
  db.transaction(() => checkAndRaiseSchemaWriterStampInTransaction(db, latestKnownSchemaVersion)).immediate();
}

/**
 * Refuses a database newer than this build (latestKnownSchemaVersion) but only raises an older
 * stamp as far as `baseline`; the last steps raise it the rest of the way inside their own transaction.
 */
export function raiseSchemaWriterStampToBaselineInTransaction(db: Database, latestKnownSchemaVersion: number, baseline: number): void {
  assertSchemaWriterCompatible(db, latestKnownSchemaVersion);
  if (readSchemaWriterStamp(db) < baseline) {
    db.run(`PRAGMA user_version = ${baseline}`);
  }
}

/**
 * For code that only repairs side tables (the search indexes): raises the stamp to the newest
 * version the schema_versions table says was fully applied, never past it and never below `baseline`.
 */
export function raiseSchemaWriterStampToAppliedInTransaction(db: Database, latestKnownSchemaVersion: number, baseline: number): void {
  assertSchemaWriterCompatible(db, latestKnownSchemaVersion);
  let applied = baseline;
  try {
    const statement = db.prepare('SELECT MAX(version) AS newest FROM schema_versions');
    try {
      const row = statement.get() as { newest: number | null } | null;
      if (row?.newest) applied = Math.max(baseline, Math.min(row.newest, latestKnownSchemaVersion));
    } finally {
      statement.finalize();
    }
  } catch {
  }
  if (readSchemaWriterStamp(db) < applied) {
    db.run(`PRAGMA user_version = ${applied}`);
  }
}

export function claimSchemaWriterAtBaseline(db: Database, latestKnownSchemaVersion: number, baseline: number): void {
  db.transaction(() => raiseSchemaWriterStampToBaselineInTransaction(db, latestKnownSchemaVersion, baseline)).immediate();
}

type DatabaseOptions = NonNullable<ConstructorParameters<typeof Database>[1]>;

export interface SqlitePragmaOptions {
  busyTimeoutMs?: number;
  enableWal?: boolean;
  enableIncrementalAutoVacuum?: boolean;
}

function hasUserTables(db: Database): boolean {
  const statement = db.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);
  try {
    return statement.get() != null;
  } finally {
    statement.finalize();
  }
}

function runRequiredPragma(db: Database, sql: string, name: string): void {
  try {
    db.run(sql);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('DB', `Failed to apply SQLite pragma ${name}`, { sql }, err);
    throw error;
  }
}

export function applySqliteConnectionPragmas(
  db: Database,
  options: SqlitePragmaOptions = {},
): void {
  const {
    busyTimeoutMs = SQLITE_BUSY_TIMEOUT_MS,
    enableWal = true,
    enableIncrementalAutoVacuum = true,
  } = options;

  runRequiredPragma(db, `PRAGMA busy_timeout = ${busyTimeoutMs}`, 'busy_timeout');
  runRequiredPragma(db, 'PRAGMA foreign_keys = ON', 'foreign_keys');
  runRequiredPragma(db, 'PRAGMA synchronous = NORMAL', 'synchronous');
  runRequiredPragma(db, `PRAGMA journal_size_limit = ${SQLITE_JOURNAL_SIZE_LIMIT_BYTES}`, 'journal_size_limit');

  if (enableIncrementalAutoVacuum && !hasUserTables(db)) {
    runRequiredPragma(db, 'PRAGMA auto_vacuum = INCREMENTAL', 'auto_vacuum');
  }

  if (enableWal) {
    runRequiredPragma(db, 'PRAGMA journal_mode = WAL', 'journal_mode');
  }
}

/** Until initialization succeeds, no caller has a handle it can close. */
function initializeOwnedDatabase(db: Database, initialize: () => void): Database {
  try {
    initialize();
    return db;
  } catch (error) {
    try {
      // Guard/probe statements finalize themselves before this point. Older
      // supported Bun versions reject strict close while statements remain.
      db.close(true);
    } catch (closeError) {
      logger.warn('DB', 'Could not close SQLite after initialization failed', {},
        closeError instanceof Error ? closeError : new Error(String(closeError)));
    }
    throw error;
  }
}

export function openConfiguredSqliteDatabase(
  dbPath: string,
  options?: DatabaseOptions,
  pragmas?: SqlitePragmaOptions,
): Database {
  const db = new Database(dbPath, options);
  return initializeOwnedDatabase(db, () => {
    assertSnapshotSyncRecoveryComplete(db);
    applySqliteConnectionPragmas(db, pragmas);
  });
}

export function openGuardedSqliteDatabase(dbPath: string): Database {
  const db = new Database(dbPath);
  return initializeOwnedDatabase(db, () => {
    assertSchemaWriterCompatible(db, LATEST_SCHEMA_VERSION);
    applySqliteConnectionPragmas(db);
  });
}

function probeReader(db: Database): void {
  db.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
  db.run('PRAGMA schema_version');
}

function openReadonlyReader(dbPath: string): Database {
  const db = new Database(dbPath, { readonly: true, create: false });
  try {
    probeReader(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openReaderDatabase(dbPath: string): Database {
  let readonlyError: unknown;
  try {
    return openReadonlyReader(dbPath);
  } catch (error) {
    readonlyError = error;
  }

  try {
    // A WAL database can need a writer to establish its missing journal/index.
    // Hold that handle until the new readonly handle has proved it can read.
    const establish = new Database(dbPath, { readwrite: true, create: false });
    try {
      probeReader(establish);
      const reader = openReadonlyReader(dbPath);
      logger.warn('DB', 'Recovered a read-only database open by establishing its WAL index', { dbPath },
        readonlyError instanceof Error ? readonlyError : new Error(String(readonlyError)));
      return reader;
    } finally {
      establish.close();
    }
  } catch (error) {
    logger.warn('DB', 'Could not establish a WAL index after a read-only database open failed', { dbPath },
      error instanceof Error ? error : new Error(String(error)));
    throw readonlyError;
  }
}
