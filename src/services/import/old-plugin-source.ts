import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'fs';
import { join } from 'path';
import { LATEST_SCHEMA_VERSION, SQLITE_BUSY_TIMEOUT_MS } from '../sqlite/connection.js';
import { normalizeStoredPromptText } from '../sqlite/prompt-storage.js';
import { ImportSourceError, type ImportPayload } from './import-payload.js';

/**
 * Reads the memory database of the plugin MemIndex grew from (claude-mem) so
 * `memindex import` can copy it across.
 *
 * MemIndex shares that database's whole schema history, so every version the
 * SessionStore migration chain knows is readable here. The chain itself is not
 * run on the source: its early table rebuilds (v7, v9) assume the v17 column
 * names, so it cannot carry a pre-v17 database to the current shape in one go.
 * Instead each table is read by what its columns are actually called, using
 * the renames the chain records (v17: claude_session_id -> content_session_id,
 * sdk_session_id -> memory_session_id), with columns added after the source's
 * version read as empty.
 *
 * Versions: tables for sessions, observations and summaries arrived in schema
 * v4 (v1-v3 stored memory in a different shape and cannot be read); prompts
 * arrived in v10. The newest readable version is LATEST_SCHEMA_VERSION.
 *
 * The source is never opened by SQLite where it lives: its files are copied
 * into a scratch folder and only the copy is opened. Opening even read-only can
 * leave -wal/-shm files beside a database, and the source must stay untouched.
 */

export const OLDEST_READABLE_SCHEMA_VERSION = 4;
const CONCEPT_PREFIX_NORMALIZED_VERSION = 49;
const SNAPSHOT_ATTEMPTS = 3;

/** The SQLite companion files a database may have beside it. */
const COMPANION_SUFFIXES = ['', '-wal', '-journal'] as const;

function fileStamp(path: string): string {
  try {
    const stats = statSync(path);
    return `${stats.size}:${stats.mtimeMs}`;
  } catch {
    return 'absent';
  }
}

/**
 * Copy the database (and its WAL or rollback journal, which may hold its most
 * recent writes) into a folder under `scratchDir`. Retried when the files change while being
 * copied; a source that keeps changing is still in use and is refused.
 */
export function snapshotOldPluginDatabase(dbFile: string, scratchDir: string): string {
  return snapshotDatabaseFiles(dbFile, scratchDir,
    'Your existing memory changed while it was being read, so something is still using it. ' +
    'Close the memory plugin you used before (and the apps running it), then run the import again.');
}

/** The copy behind snapshotOldPluginDatabase, for any SQLite database whose files must not be opened in place. */
export function snapshotDatabaseFiles(dbFile: string, scratchDir: string, busyMessage: string): string {
  for (let attempt = 0; attempt < SNAPSHOT_ATTEMPTS; attempt++) {
    // A fresh folder each attempt: a journal copied by a failed attempt must
    // never sit beside a later copy, where SQLite would roll the copy back with it.
    const attemptDir = join(scratchDir, `attempt-${attempt}`);
    mkdirSync(attemptDir);
    const copy = join(attemptDir, 'source.db');
    const before = COMPANION_SUFFIXES.map(suffix => fileStamp(dbFile + suffix));
    for (const suffix of COMPANION_SUFFIXES) {
      if (existsSync(dbFile + suffix)) copyFileSync(dbFile + suffix, copy + suffix);
    }
    const after = COMPANION_SUFFIXES.map(suffix => fileStamp(dbFile + suffix));
    if (before.every((stamp, index) => stamp === after[index])) return copy;
  }
  throw new ImportSourceError(busyMessage);
}

type Columns = Set<string>;

function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function tableColumns(db: Database, table: string): Columns {
  return new Set((db.query(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as Array<{ name: string }>).map(col => col.name));
}

/** The first of `names` the table has, as a select expression, or NULL. */
function column(columns: Columns, ...names: string[]): string {
  const found = names.find(name => columns.has(name));
  return found ? quoteIdentifier(found) : 'NULL';
}

function requireColumns(table: string, columns: Columns, version: number, required: string[][]): void {
  for (const names of required) {
    if (!names.some(name => columns.has(name))) {
      throw new ImportSourceError(
        `Your existing memory (database version ${version}) is missing ${table}.${names[0]}, ` +
        'so it cannot be brought across safely. Nothing was imported.',
      );
    }
  }
}

function versionError(version: number | null, stamp: number): ImportSourceError | null {
  const newest = Math.max(version ?? 0, stamp);
  if (newest > LATEST_SCHEMA_VERSION) {
    return new ImportSourceError(
      `Your existing memory was saved by a newer version of the memory plugin you used before ` +
      `(database version ${newest}). This MemIndex reads versions ${OLDEST_READABLE_SCHEMA_VERSION} to ` +
      `${LATEST_SCHEMA_VERSION}. Update MemIndex (npx memindex@latest install), then run the import again. Nothing was imported.`,
    );
  }
  if (version === null || version < OLDEST_READABLE_SCHEMA_VERSION) {
    return new ImportSourceError(
      `Your existing memory is in an early format (database version ${version ?? 'unknown'}) that stored ` +
      `memory differently. This MemIndex reads versions ${OLDEST_READABLE_SCHEMA_VERSION} to ${LATEST_SCHEMA_VERSION}, ` +
      'so it cannot be brought across. Nothing was imported.',
    );
  }
  return null;
}

/** v49 dropped the "type:" prefix from concept tags; older rows still carry it. */
function stripConceptPrefixes(concepts: unknown): unknown {
  if (typeof concepts !== 'string' || !concepts.includes(':')) return concepts;
  try {
    const parsed = JSON.parse(concepts);
    if (!Array.isArray(parsed)) return concepts;
    return JSON.stringify(parsed.map(value => {
      if (typeof value !== 'string') return value;
      const colon = value.indexOf(':');
      return colon > 0 ? value.slice(0, colon).trim() : value;
    }));
  } catch {
    return concepts;
  }
}

function capPrompt(text: unknown): unknown {
  return typeof text === 'string' ? normalizeStoredPromptText(text) : text;
}

type Row = Record<string, unknown>;

/**
 * Read every session, prompt, observation and summary from a snapshot made by
 * snapshotOldPluginDatabase, shaped as the store's import methods take them.
 * Refuses, with a plain message, a database whose version it cannot read.
 */
export function readOldPluginSnapshot(snapshotPath: string): { payload: ImportPayload; schemaVersion: number } {
  const db = new Database(snapshotPath);
  try {
    db.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    const tables = new Set((db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(row => row.name));
    const version = tables.has('schema_versions')
      ? (db.query('SELECT MAX(version) AS version FROM schema_versions').get() as { version: number | null }).version
      : null;
    const stamp = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

    if (!tables.has('sdk_sessions') || !tables.has('observations')) {
      if (tables.has('memories') || version !== null) {
        throw versionError(version, stamp) ?? new ImportSourceError(
          `Your existing memory (database version ${version}) has no sessions or observations to bring across. Nothing was imported.`,
        );
      }
      throw new ImportSourceError('That folder does not hold memory MemIndex can read. Nothing was imported.');
    }
    const refused = versionError(version, stamp);
    if (refused) throw refused;
    const schemaVersion = version as number;

    const sessionCols = tableColumns(db, 'sdk_sessions');
    const observationCols = tableColumns(db, 'observations');
    const summaryCols = tables.has('session_summaries') ? tableColumns(db, 'session_summaries') : null;
    const promptCols = tables.has('user_prompts') ? tableColumns(db, 'user_prompts') : null;

    requireColumns('sdk_sessions', sessionCols, schemaVersion, [
      ['id'], ['content_session_id', 'claude_session_id'], ['project'], ['started_at'], ['started_at_epoch'],
    ]);
    requireColumns('observations', observationCols, schemaVersion, [
      ['memory_session_id', 'sdk_session_id'], ['project'], ['type'], ['created_at'], ['created_at_epoch'],
    ]);
    if (summaryCols) {
      requireColumns('session_summaries', summaryCols, schemaVersion, [
        ['memory_session_id', 'sdk_session_id'], ['project'], ['created_at'], ['created_at_epoch'],
      ]);
    }
    if (promptCols) {
      requireColumns('user_prompts', promptCols, schemaVersion, [
        ['content_session_id', 'claude_session_id'], ['prompt_number'], ['prompt_text'], ['created_at'], ['created_at_epoch'],
      ]);
    }

    const sessionContent = column(sessionCols, 'content_session_id', 'claude_session_id');
    const sessionPlatform = column(sessionCols, 'platform_source');
    const sessions = (db.query(`
      SELECT ${sessionContent} AS content_session_id,
             ${column(sessionCols, 'memory_session_id', 'sdk_session_id')} AS memory_session_id,
             project,
             COALESCE(NULLIF(${sessionPlatform}, ''), 'claude') AS platform_source,
             ${column(sessionCols, 'user_prompt')} AS user_prompt,
             ${column(sessionCols, 'custom_title')} AS custom_title,
             started_at, started_at_epoch,
             ${column(sessionCols, 'completed_at')} AS completed_at,
             ${column(sessionCols, 'completed_at_epoch')} AS completed_at_epoch,
             COALESCE(${column(sessionCols, 'status')}, 'completed') AS status
      FROM sdk_sessions ORDER BY id
    `).all() as Row[]).map(row => ({ ...row, user_prompt: capPrompt(row.user_prompt) }));

    const conceptsNeedNormalizing = !(db.query('SELECT 1 FROM schema_versions WHERE version = ?')
      .get(CONCEPT_PREFIX_NORMALIZED_VERSION));
    const observations = (db.query(`
      SELECT ${column(observationCols, 'memory_session_id', 'sdk_session_id')} AS memory_session_id,
             project,
             ${column(observationCols, 'text')} AS text,
             type,
             ${column(observationCols, 'title')} AS title,
             ${column(observationCols, 'subtitle')} AS subtitle,
             ${column(observationCols, 'facts')} AS facts,
             ${column(observationCols, 'narrative')} AS narrative,
             ${column(observationCols, 'concepts')} AS concepts,
             ${column(observationCols, 'files_read')} AS files_read,
             ${column(observationCols, 'files_modified')} AS files_modified,
             ${column(observationCols, 'prompt_number')} AS prompt_number,
             COALESCE(${column(observationCols, 'discovery_tokens')}, 0) AS discovery_tokens,
             ${column(observationCols, 'agent_type')} AS agent_type,
             ${column(observationCols, 'agent_id')} AS agent_id,
             ${column(observationCols, 'merged_into_project')} AS merged_into_project,
             created_at, created_at_epoch
      FROM observations ORDER BY id
    `).all() as Row[]).map(row => conceptsNeedNormalizing ? { ...row, concepts: stripConceptPrefixes(row.concepts) } : row);

    const summaries = summaryCols ? db.query(`
      SELECT ${column(summaryCols, 'memory_session_id', 'sdk_session_id')} AS memory_session_id,
             project,
             ${column(summaryCols, 'request')} AS request,
             ${column(summaryCols, 'investigated')} AS investigated,
             ${column(summaryCols, 'learned')} AS learned,
             ${column(summaryCols, 'completed')} AS completed,
             ${column(summaryCols, 'next_steps')} AS next_steps,
             ${column(summaryCols, 'files_read')} AS files_read,
             ${column(summaryCols, 'files_edited')} AS files_edited,
             ${column(summaryCols, 'notes')} AS notes,
             ${column(summaryCols, 'prompt_number')} AS prompt_number,
             COALESCE(${column(summaryCols, 'discovery_tokens')}, 0) AS discovery_tokens,
             ${column(summaryCols, 'merged_into_project')} AS merged_into_project,
             created_at, created_at_epoch
      FROM session_summaries ORDER BY id
    `).all() as Row[] : [];

    let prompts: Row[] = [];
    if (promptCols) {
      const promptContent = column(promptCols, 'content_session_id', 'claude_session_id');
      // A prompt's platform comes from its session: by session_db_id once v34
      // added it, by content id before (when every session was Claude's).
      const platform = sessionPlatform === 'NULL'
        ? "'claude'"
        : promptCols.has('session_db_id')
          ? `(SELECT ${sessionPlatform} FROM sdk_sessions s WHERE s.id = up.session_db_id)`
          : `(SELECT ${sessionPlatform} FROM sdk_sessions s WHERE s.${sessionContent} = up.${promptContent} ORDER BY s.id LIMIT 1)`;
      prompts = (db.query(`
        SELECT up.${promptContent} AS content_session_id,
               COALESCE(NULLIF(${platform}, ''), 'claude') AS platform_source,
               up.prompt_number, up.prompt_text, up.created_at, up.created_at_epoch
        FROM user_prompts up ORDER BY up.id
      `).all() as Row[]).map(row => ({ ...row, prompt_text: capPrompt(row.prompt_text) }));
    }

    return {
      payload: { sessions, summaries, observations, prompts, stubSessions: stubSessionsForOrphans(sessions, [observations, summaries]) },
      schemaVersion,
    };
  } finally {
    db.close();
  }
}

/**
 * Old databases hold observations and summaries whose session row is gone
 * (written while foreign keys were off, #3378). They are still the user's
 * memory, so each orphaned session id has a minimal completed session ready,
 * the same stub the migration chain creates before its rebuilds
 * (repairOrphanedSessionParents). These are not rows of the source: the
 * importer adds one only when a row it is inserting needs it (see
 * MemoryRowImporter), never for memory MemIndex already holds. Its content id
 * is the memory id, so a second import finds it again.
 */
function stubSessionsForOrphans(sessions: Row[], children: Row[][]): Row[] {
  const known = new Set(sessions.map(session => session.memory_session_id).filter(id => typeof id === 'string'));
  const stubs = new Map<string, Row>();
  for (const rows of children) {
    for (const row of rows) {
      const memoryId = row.memory_session_id;
      if (typeof memoryId !== 'string' || memoryId.trim() === '' || known.has(memoryId)) continue;
      const stub = stubs.get(memoryId);
      if (!stub) {
        stubs.set(memoryId, {
          content_session_id: memoryId,
          memory_session_id: memoryId,
          project: row.project,
          platform_source: 'claude',
          user_prompt: null,
          custom_title: null,
          started_at: row.created_at,
          started_at_epoch: row.created_at_epoch,
          completed_at: null,
          completed_at_epoch: null,
          status: 'completed',
        });
        continue;
      }
      if (String(row.project) < String(stub.project)) stub.project = row.project;
      if (Number(row.created_at_epoch) < Number(stub.started_at_epoch)) {
        stub.started_at = row.created_at;
        stub.started_at_epoch = row.created_at_epoch;
      }
    }
  }
  return [...stubs.values()];
}
