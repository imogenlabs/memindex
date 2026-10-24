import { Database } from 'bun:sqlite';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, statSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { logger } from '../../utils/logger.js';
import { resolveDbPath } from '../../shared/paths.js';
import { removeTree } from '../../shared/safe-remove.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { selectRuntime, readServerConnectionSettings } from '../hooks/runtime-selector.js';
import { ServerClient } from '../hooks/server-client.js';
import { importPayloadToServer } from './server-import.js';
import { SessionStore } from '../sqlite/SessionStore.js';
import { ChromaSyncState } from '../sync/ChromaSyncState.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { readExportFile } from './export-file.js';
import { ImportSourceError, type ImportPayload } from './import-payload.js';
import { readDatabaseSnapshot, snapshotDatabaseFiles, snapshotImportDatabase } from './database-source.js';
import { MemoryRowImporter, type ImportRowKind } from './row-importer.js';

export type ImportSourceKind = 'database' | 'export-file';

export interface ImportKindCounts {
  found: number;
  imported: number;
  alreadyPresent: number;
  rejected: number;
}

export interface ExistingMemoryImportResult {
  source: string;
  sourceKind: ImportSourceKind;
  sourceVersion: number;
  dryRun: boolean;
  sessions: ImportKindCounts;
  prompts: ImportKindCounts;
  observations: ImportKindCounts;
  summaries: ImportKindCounts;
  stubSessionsAdded: number;
  rejectedExamples: Array<{ kind: ImportRowKind; reason: string }>;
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

export function resolveImportSource(
  from: string | undefined,
  memindexDbPath: string,
): { kind: ImportSourceKind; file: string } {
  if (!from) {
    throw new ImportSourceError('Say which file to import: memindex import --from <file>');
  }
  const target = path.resolve(from);
  if (!existsSync(target)) {
    throw new ImportSourceError(`Nothing to import at ${target}.`);
  }
  if (statSync(target).isDirectory()) {
    throw new ImportSourceError(`${target} is a folder. Point --from at a MemIndex export file or a SQLite database file.`);
  }
  const source: { kind: ImportSourceKind; file: string } = {
    kind: startsWithSqliteHeader(target) ? 'database' : 'export-file',
    file: target,
  };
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
    const { payload, schemaVersion } = readDatabaseSnapshot(snapshotImportDatabase(source.file, scratch));
    return { payload, sourceVersion: schemaVersion };
  } finally {
    removeTree(scratch, tmpdir());
  }
}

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

export async function importExistingMemory(opts: {
  from?: string;
  dryRun?: boolean;
  store: SessionStore;
  dbPath: string;
  batchSize?: number;
  onRowsWritten?: (ids: ImportedRowIds) => void;
}): Promise<ExistingMemoryImportResult> {
  return writeImport(prepareImport(opts.from, opts.dbPath), opts);
}

export interface PreparedImport {
  source: { kind: ImportSourceKind; file: string };
  payload: ImportPayload;
  sourceVersion: number;
}

export function prepareImport(from: string | undefined, dbPath: string): PreparedImport {
  const source = resolveImportSource(from, dbPath);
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

const WORKER_IMPORT_TIMEOUT_MS = 60 * 60 * 1000;

async function importIntoServer(
  from: string,
  dbPath: string,
  dryRun: boolean,
): Promise<ExistingMemoryImportResult & { ranIn: 'server' }> {
  const { serverBaseUrl, apiKey, projectId } = readServerConnectionSettings();
  if (!serverBaseUrl || !apiKey || !projectId) {
    throw new ImportSourceError(
      'This machine is set to use a MemIndex server, but the server address, key or project is missing. Nothing was imported.',
    );
  }
  const prepared = prepareImport(from, dbPath);
  const sent = await importPayloadToServer(prepared.payload, new ServerClient({ serverBaseUrl, apiKey }), projectId, { dryRun });
  return {
    source: prepared.source.file,
    sourceKind: prepared.source.kind,
    sourceVersion: prepared.sourceVersion,
    dryRun,
    sessions: counts(0, 0, 0, 0),
    prompts: sent.prompts,
    observations: sent.observations,
    summaries: sent.summaries,
    stubSessionsAdded: 0,
    rejectedExamples: sent.rejectedExamples,
    backupPath: null,
    ranIn: 'server',
  };
}

export async function runExistingMemoryImportCommand(
  opts: { from?: string; dryRun?: boolean },
  requestWorker: typeof workerHttpRequest = workerHttpRequest,
  dbPath: string = resolveDbPath(),
  runtime: () => 'worker' | 'server' = selectRuntime,
): Promise<ExistingMemoryImportResult & { ranIn: 'worker' | 'cli' | 'server' }> {
  if (!opts.from) {
    throw new ImportSourceError('Say which file to import: memindex import --from <file>');
  }
  const dryRun = opts.dryRun ?? false;
  if (runtime() === 'server') {
    return importIntoServer(opts.from, dbPath, dryRun);
  }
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
    throw new ImportSourceError(
      'MemIndex is running an older version that cannot import. Restart it with `npx memindex restart`, ' +
      'then run the import again. Nothing was imported.',
    );
  }

  if (response) {
    const body = await response.text();
    if (!response.ok) {
      let message: string | undefined;
      try { message = (JSON.parse(body) as { error?: string }).error; } catch { }
      if (response.status === 422 && message) throw new ImportSourceError(message);
      throw new Error(`MemIndex could not import (HTTP ${response.status}): ${message ?? body}`);
    }
    return { ...(JSON.parse(body) as ExistingMemoryImportResult), ranIn: 'worker' };
  }

  const prepared = prepareImport(opts.from, dbPath);
  if (dryRun) {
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
      onRowsWritten: searchIndexEnabled(dbPath) ? ids => markImportedRowsForSearchIndex(store, ids) : undefined,
    });
    return { ...result, ranIn: 'cli' };
  } finally {
    store.close();
  }
}
