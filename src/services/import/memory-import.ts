import { Database } from 'bun:sqlite';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, statSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { logger } from '../../utils/logger.js';
import { resolveDbPath } from '../../shared/paths.js';
import { removeTree } from '../../shared/safe-remove.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { selectRuntime } from '../hooks/runtime-selector.js';
import { SessionStore } from '../sqlite/SessionStore.js';
import { ChromaSyncState } from '../sync/ChromaSyncState.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { readExportFile } from './export-file.js';
import { ImportSourceError, type ImportPayload } from './import-payload.js';
import { defaultOldPluginDataDir, OLD_PLUGIN_DB_FILENAME } from './old-plugin-location.js';
import { readOldPluginSnapshot, snapshotDatabaseFiles, snapshotOldPluginDatabase } from './old-plugin-source.js';
import { MemoryRowImporter, type ImportRowKind } from './row-importer.js';

/**
 * `memindex import`: copy memory kept elsewhere into MemIndex. Two sources:
 * the data folder of the memory plugin MemIndex grew from (its SQLite
 * database, `~/.claude-mem` by default) and a MemIndex export file
 * (export-file.ts). Rows keep their original dates and projects; a row
 * MemIndex already holds is left alone, so running it twice adds nothing.
 * Docs: docs/public/usage/import.mdx.
 */

export type ImportSourceKind = 'old-plugin' | 'export-file';

export interface ImportKindCounts {
  /** Rows the source holds. */
  found: number;
  /** Rows copied in by this run (or that a dry run would copy). */
  imported: number;
  /** Rows MemIndex already had. */
  alreadyPresent: number;
  /** Rows that could not be copied; examples in rejectedExamples. */
  rejected: number;
}

export interface ExistingMemoryImportResult {
  source: string;
  sourceKind: ImportSourceKind;
  /** The source's database version (old plugin) or export format version. */
  sourceVersion: number;
  dryRun: boolean;
  sessions: ImportKindCounts;
  prompts: ImportKindCounts;
  observations: ImportKindCounts;
  summaries: ImportKindCounts;
  /**
   * Stand-in sessions written (or, in a preview, to be written) for imported
   * observations and summaries whose own session is missing from the source.
   * Not counted in `sessions`, which counts the source's session rows only.
   */
  stubSessionsAdded: number;
  rejectedExamples: Array<{ kind: ImportRowKind; reason: string }>;
  /** The copy of MemIndex's database taken before the first write, if one was needed. */
  backupPath: string | null;
}

const SQLITE_HEADER = 'SQLite format 3\u0000';
const DEFAULT_BATCH_SIZE = 500;
const REJECTED_EXAMPLES = 5;

class DryRunRollback extends Error {}

function startsWithSqliteHeader(filePath: string): boolean {
  const buffer = Buffer.alloc(SQLITE_HEADER.length);
  const fd = openSync(filePath, 'r');
  try {
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return read === buffer.length && buffer.toString('latin1') === SQLITE_HEADER;
  } finally {
    closeSync(fd);
  }
}

function samePath(a: string, b: string): boolean {
  const real = (p: string) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
  return real(a) === real(b);
}

/** Where to read from: an explicit --from, or the old plugin's default folder. */
export function resolveImportSource(
  from: string | undefined,
  memindexDbPath: string,
  defaultSourceDir: string = defaultOldPluginDataDir(),
): { kind: ImportSourceKind; file: string } {
  const target = from ? path.resolve(from) : defaultSourceDir;
  if (!existsSync(target)) {
    throw new ImportSourceError(from
      ? `Nothing to import at ${target}.`
      : `No existing memory found at ${target}. If yours is somewhere else, run: memindex import --from <folder or file>`);
  }
  let source: { kind: ImportSourceKind; file: string };
  if (statSync(target).isDirectory()) {
    const dbFile = path.join(target, OLD_PLUGIN_DB_FILENAME);
    if (!existsSync(dbFile)) {
      throw new ImportSourceError(`No existing memory found in ${target} (looked for ${OLD_PLUGIN_DB_FILENAME}).`);
    }
    source = { kind: 'old-plugin', file: dbFile };
  } else {
    source = { kind: startsWithSqliteHeader(target) ? 'old-plugin' : 'export-file', file: target };
  }
  if (samePath(source.file, memindexDbPath)) {
    throw new ImportSourceError('That is MemIndex\'s own memory, so there is nothing to import from it.');
  }
  return source;
}

function readSource(source: { kind: ImportSourceKind; file: string }): { payload: ImportPayload; sourceVersion: number } {
  if (source.kind === 'export-file') {
    const { payload, exportVersion } = readExportFile(source.file);
    return { payload, sourceVersion: exportVersion };
  }
  const scratch = mkdtempSync(path.join(tmpdir(), 'memindex-import-'));
  try {
    const { payload, schemaVersion } = readOldPluginSnapshot(snapshotOldPluginDatabase(source.file, scratch));
    return { payload, sourceVersion: schemaVersion };
  } finally {
    removeTree(scratch, tmpdir());
  }
}

/**
 * A consistent copy of MemIndex's database, taken with VACUUM INTO from a
 * read-only connection (the same way the v12.4.3 cleanup backs up), into
 * <data folder>/backups. Refuses the import if the copy fails.
 */
export function backupMemoryDatabase(dbPath: string, now: Date = new Date()): string | null {
  if (!existsSync(dbPath)) return null;
  const backupsDir = path.join(path.dirname(dbPath), 'backups');
  mkdirSync(backupsDir, { recursive: true });
  const backupPath = path.join(backupsDir, `memindex-before-import-${now.toISOString().replace(/[:.]/g, '-')}.db`);
  const db = new Database(dbPath, { readonly: true });
  try {
    db.run(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
  } catch (error) {
    throw new Error(
      `Could not back up your MemIndex memory before importing, so nothing was imported: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    db.close();
  }
  return backupPath;
}

function importAllRows(importer: MemoryRowImporter, payload: ImportPayload): void {
  importer.importSessions(payload.sessions);
  importer.importSummaries(payload.summaries);
  importer.importObservations(payload.observations);
  importer.importPrompts(payload.prompts);
}

/**
 * Write in batches, each in its own transaction, handing the event loop back
 * between them so a worker running the import keeps answering hooks.
 */
async function importRowsInBatches(
  store: SessionStore,
  importer: MemoryRowImporter,
  payload: ImportPayload,
  batchSize: number,
  onRowsWritten?: (ids: ImportedRowIds) => void,
): Promise<void> {
  const steps: Array<[Array<Record<string, unknown>>, (rows: unknown, offset: number) => unknown]> = [
    [payload.sessions, (rows, offset) => importer.importSessions(rows, offset)],
    [payload.summaries, (rows, offset) => importer.importSummaries(rows, offset)],
    [payload.observations, (rows, offset) => importer.importObservations(rows, offset)],
    [payload.prompts, (rows, offset) => importer.importPrompts(rows, offset)],
  ];
  for (const [rows, importBatch] of steps) {
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const batch = rows.slice(offset, offset + batchSize);
      const before = { observations: importer.importedIds.observations.length, summaries: importer.importedIds.summaries.length, prompts: importer.importedIds.prompts.length };
      store.db.transaction(() => { importBatch(batch, offset); })();
      // Reported per committed batch, so a worker that stops mid-import has
      // already recorded what the rows written so far still need.
      onRowsWritten?.({
        observations: importer.importedIds.observations.slice(before.observations),
        summaries: importer.importedIds.summaries.slice(before.summaries),
        prompts: importer.importedIds.prompts.slice(before.prompts),
      });
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
}

function counts(found: number, imported: number, alreadyPresent: number, rejected: number): ImportKindCounts {
  return { found, imported, alreadyPresent, rejected };
}

/**
 * Import into `store`, the database at `dbPath`. Run by whichever process is
 * MemIndex's writer: the worker when it is up, otherwise the CLI.
 *
 * A dry run does the whole import inside one transaction and rolls it back,
 * so its counts are exactly what a real run would do. A real run backs up
 * MemIndex's database first, then writes in batches.
 */
export async function importExistingMemory(opts: {
  from?: string;
  dryRun?: boolean;
  store: SessionStore;
  dbPath: string;
  /** Where the old plugin keeps its data when --from is not given (tests). */
  defaultSourceDir?: string;
  batchSize?: number;
  /** Called after each batch a real import commits, with the ids of the rows that batch inserted. */
  onRowsWritten?: (ids: ImportedRowIds) => void;
}): Promise<ExistingMemoryImportResult> {
  return writeImport(prepareImport(opts.from, opts.dbPath, opts.defaultSourceDir), opts);
}

export interface PreparedImport {
  source: { kind: ImportSourceKind; file: string };
  payload: ImportPayload;
  sourceVersion: number;
}

/** Find, read and check the source. Touches nothing of MemIndex's; a refusal is raised here. */
export function prepareImport(from: string | undefined, dbPath: string, defaultSourceDir?: string): PreparedImport {
  const source = resolveImportSource(from, dbPath, defaultSourceDir);
  return { source, ...readSource(source) };
}

function rowCount(payload: ImportPayload): number {
  return payload.sessions.length + payload.prompts.length + payload.observations.length + payload.summaries.length;
}

async function writeImport(prepared: PreparedImport, opts: {
  dryRun?: boolean;
  store: SessionStore;
  dbPath: string;
  batchSize?: number;
  onRowsWritten?: (ids: ImportedRowIds) => void;
  /** A backup the caller already took; when left out, one is taken here before the first write. */
  backupPath?: string | null;
}): Promise<ExistingMemoryImportResult> {
  const dryRun = opts.dryRun ?? false;
  const { source, payload, sourceVersion } = prepared;
  const importer = new MemoryRowImporter(opts.store, payload.stubSessions);
  const total = rowCount(payload);
  let backupPath: string | null = null;

  if (dryRun) {
    try {
      opts.store.db.transaction(() => {
        importAllRows(importer, payload);
        throw new DryRunRollback();
      })();
    } catch (error) {
      if (!(error instanceof DryRunRollback)) throw error;
    }
  } else if (total > 0) {
    backupPath = opts.backupPath !== undefined ? opts.backupPath : backupMemoryDatabase(opts.dbPath);
    await importRowsInBatches(opts.store, importer, payload, opts.batchSize ?? DEFAULT_BATCH_SIZE, opts.onRowsWritten);
    if (importer.stats.observationsImported > 0) {
      opts.store.rebuildObservationsFTSIndex();
    }
  }

  const { stats, rejected } = importer;
  const result: ExistingMemoryImportResult = {
    source: source.file,
    sourceKind: source.kind,
    sourceVersion,
    dryRun,
    sessions: counts(payload.sessions.length, stats.sessionsImported, stats.sessionsSkipped, rejected.sessions.length),
    prompts: counts(payload.prompts.length, stats.promptsImported, stats.promptsSkipped, rejected.prompts.length),
    observations: counts(payload.observations.length, stats.observationsImported, stats.observationsSkipped, rejected.observations.length),
    summaries: counts(payload.summaries.length, stats.summariesImported, stats.summariesSkipped, rejected.summaries.length),
    stubSessionsAdded: importer.stubSessionsCreated,
    rejectedExamples: (Object.keys(rejected) as ImportRowKind[])
      .flatMap(kind => rejected[kind].map(rejection => ({ kind, reason: rejection.reason })))
      .slice(0, REJECTED_EXAMPLES),
    backupPath,
  };
  logger.info('SYSTEM', dryRun ? 'Existing memory import previewed' : 'Existing memory imported', {
    source: result.source,
    sourceKind: result.sourceKind,
    sourceVersion,
    sessions: result.sessions,
    prompts: result.prompts,
    observations: result.observations,
    summaries: result.summaries,
    backupPath,
  });
  return result;
}

export type ImportedRowIds = MemoryRowImporter['importedIds'];

const ID_LOOKUP_CHUNK = 500;

/**
 * The inserted ids grouped by the project the search-index backfill files
 * them under: an observation's or summary's own project, a prompt's session
 * project (a prompt with no session is never indexed, so it is left out).
 */
function importedRowsByProject(store: SessionStore, ids: ImportedRowIds): Map<string, Partial<Record<keyof ImportedRowIds, number[]>>> {
  const byProject = new Map<string, Partial<Record<keyof ImportedRowIds, number[]>>>();
  const sql: Record<keyof ImportedRowIds, (placeholders: string) => string> = {
    observations: placeholders => `SELECT id, project FROM observations WHERE id IN (${placeholders})`,
    summaries: placeholders => `SELECT id, project FROM session_summaries WHERE id IN (${placeholders})`,
    prompts: placeholders => `SELECT up.id, s.project FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id WHERE up.id IN (${placeholders})`,
  };
  for (const kind of Object.keys(sql) as Array<keyof ImportedRowIds>) {
    for (let offset = 0; offset < ids[kind].length; offset += ID_LOOKUP_CHUNK) {
      const chunk = ids[kind].slice(offset, offset + ID_LOOKUP_CHUNK);
      const rows = store.db.prepare(sql[kind](chunk.map(() => '?').join(', '))).all(...chunk) as Array<{ id: number; project: string }>;
      for (const row of rows) {
        const entry = byProject.get(row.project) ?? {};
        (entry[kind] ??= []).push(row.id);
        byProject.set(row.project, entry);
      }
    }
  }
  return byProject;
}

/**
 * Record imported rows as pending for the search-by-meaning index. Live capture
 * between batches (or after an offline import, before the next backfill) can
 * move a project's index watermark past the imported ids, and the backfill
 * skips rows below it; pending rows are indexed whatever the watermark says.
 */
export function markImportedRowsForSearchIndex(store: SessionStore, ids: ImportedRowIds): void {
  for (const [project, kinds] of importedRowsByProject(store, ids)) {
    for (const kind of ['observations', 'summaries', 'prompts'] as const) {
      const kindIds = kinds[kind];
      if (kindIds && kindIds.length > 0) ChromaSyncState.markPending(project, kind, kindIds);
    }
  }
}

function searchIndexEnabled(dbPath: string): boolean {
  return SettingsDefaultsManager.loadFromFile(path.join(path.dirname(dbPath), 'settings.json')).MEMINDEX_CHROMA_ENABLED !== 'false';
}

export function importedAnything(result: ExistingMemoryImportResult): boolean {
  return result.sessions.imported + result.prompts.imported + result.observations.imported + result.summaries.imported > 0;
}

/** Reading and copying a large database plus the backup can take a while; the CLI waits for it. */
const WORKER_IMPORT_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * `memindex import` from the CLI. With a worker up, the import runs inside it
 * (POST /api/memory/import-existing): it is the database's writer and the one
 * that can bring the search-by-meaning index up to date. This process runs the
 * import only when no worker is listening (a refused connection); a worker too
 * old to have the route is asked to be restarted instead. Any other failure, a
 * timeout included, is raised and never retried here, so one import never runs
 * twice at once.
 */
export async function runExistingMemoryImportCommand(
  opts: { from?: string; dryRun?: boolean },
  requestWorker: typeof workerHttpRequest = workerHttpRequest,
  dbPath: string = resolveDbPath(),
  runtime: () => 'worker' | 'server' = selectRuntime,
): Promise<ExistingMemoryImportResult & { ranIn: 'worker' | 'cli' }> {
  if (runtime() === 'server') {
    throw new ImportSourceError(
      'This machine keeps its memory on a MemIndex server, and the import brings memory into MemIndex on this ' +
      'machine, so it would not reach your agents. Nothing was imported.',
    );
  }
  const dryRun = opts.dryRun ?? false;
  let response: Response | null = null;
  try {
    response = await requestWorker('/api/memory/import-existing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: opts.from, dryRun }),
      timeoutMs: WORKER_IMPORT_TIMEOUT_MS,
    });
  } catch (error: unknown) {
    if (!isConnectionRefusedError(error)) {
      throw new Error(
        `Could not get an answer from MemIndex while importing (${error instanceof Error ? error.message : String(error)}). ` +
        'It may still be working: check with `npx memindex status`, then run the import again. Running it twice adds nothing twice.',
      );
    }
    logger.info('SYSTEM', 'No worker is running; importing existing memory in this process');
  }

  if (response?.status === 404) {
    // An older worker without the import route is still running. Importing
    // beside it would leave the new rows unknown to its search index.
    throw new ImportSourceError(
      'MemIndex is running an older version that cannot import. Restart it with `npx memindex restart`, ' +
      'then run the import again. Nothing was imported.',
    );
  }

  if (response) {
    const body = await response.text();
    if (!response.ok) {
      let message: string | undefined;
      try { message = (JSON.parse(body) as { error?: string }).error; } catch { /* not JSON */ }
      if (response.status === 422 && message) throw new ImportSourceError(message);
      throw new Error(`MemIndex could not import (HTTP ${response.status}): ${message ?? body}`);
    }
    return { ...(JSON.parse(body) as ExistingMemoryImportResult), ranIn: 'worker' };
  }

  // No worker: this process writes. The source is read and checked before
  // MemIndex's database is opened, because opening it may upgrade its schema.
  const prepared = prepareImport(opts.from, dbPath);
  if (dryRun) {
    // A preview never opens the real database for writing: it runs against a copy.
    const scratch = mkdtempSync(path.join(tmpdir(), 'memindex-import-preview-'));
    try {
      const previewPath = existsSync(dbPath)
        ? snapshotDatabaseFiles(dbPath, scratch, 'MemIndex\'s memory changed while the preview was being made. Run the preview again.')
        : path.join(scratch, 'memindex.db');
      const preview = new SessionStore(previewPath);
      try {
        return { ...(await writeImport(prepared, { dryRun: true, store: preview, dbPath: previewPath })), ranIn: 'cli' };
      } finally {
        preview.close();
      }
    } finally {
      removeTree(scratch, tmpdir());
    }
  }

  const backupPath = rowCount(prepared.payload) > 0 ? backupMemoryDatabase(dbPath) : null;
  const store = new SessionStore(dbPath);
  try {
    const result = await writeImport(prepared, {
      store,
      dbPath,
      backupPath,
      // No worker is running, so this process is the only one writing the index state.
      onRowsWritten: searchIndexEnabled(dbPath) ? ids => markImportedRowsForSearchIndex(store, ids) : undefined,
    });
    return { ...result, ranIn: 'cli' };
  } finally {
    store.close();
  }
}
