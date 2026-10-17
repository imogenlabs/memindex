import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { LATEST_SCHEMA_VERSION } from '../../src/services/sqlite/connection.js';
import { importExistingMemory, type ExistingMemoryImportResult } from '../../src/services/import/memory-import.js';
import { ImportSourceError } from '../../src/services/import/import-payload.js';
import { formatImportReport } from '../../src/services/import/import-report.js';
import {
  buildOldPluginDatabase,
  fingerprintDir,
  makeTempDir,
  removeTempDir,
  SEARCH_WORD,
  T,
  type FixtureVersion,
} from './fixtures.js';

let root: string;
let sourceDir: string;
let targetPath: string;
let store: SessionStore;

beforeEach(() => {
  root = makeTempDir('memindex-import-test-');
  sourceDir = join(root, 'old-plugin');
  mkdirSync(join(root, 'memindex'));
  targetPath = join(root, 'memindex', 'memindex.db');
  store = new SessionStore(targetPath);
  // The worker builds its search index at start; imported rows must reach it through the triggers.
  new SessionSearch(store.db);
});

afterEach(() => {
  store.close();
  try { chmodSync(sourceDir, 0o755); } catch { /* not created */ }
  removeTempDir(root);
});

function run(opts: { dryRun?: boolean; from?: string } = {}): Promise<ExistingMemoryImportResult> {
  return importExistingMemory({ from: opts.from ?? sourceDir, dryRun: opts.dryRun, store, dbPath: targetPath, batchSize: 2 });
}

function rowCounts() {
  const count = (table: string) => (store.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { sessions: count('sdk_sessions'), prompts: count('user_prompts'), observations: count('observations'), summaries: count('session_summaries') };
}

const expectedFound: Record<FixtureVersion, { sessions: number; prompts: number; observations: number; summaries: number }> = {
  // The source's own session rows only. The observation whose session row is
  // gone gets a stand-in session, counted separately as stubSessionsAdded.
  4: { sessions: 2, prompts: 0, observations: 3, summaries: 1 },
  10: { sessions: 2, prompts: 2, observations: 3, summaries: 1 },
  66: { sessions: 2, prompts: 2, observations: 3, summaries: 1 },
};

describe.each([4, 10, 66] as FixtureVersion[])('importing an old-plugin database at schema v%d', (version) => {
  beforeEach(() => {
    buildOldPluginDatabase(sourceDir, version);
  });

  it('previews with --dry-run, copies everything with dates and projects, and adds nothing the second time', async () => {
    const before = rowCounts();
    const sourceBefore = fingerprintDir(sourceDir);
    const found = expectedFound[version];

    const preview = await run({ dryRun: true });
    expect(preview.dryRun).toBe(true);
    expect(preview.sourceKind).toBe('old-plugin');
    expect(preview.sourceVersion).toBe(version);
    for (const kind of ['sessions', 'prompts', 'observations', 'summaries'] as const) {
      expect(preview[kind]).toEqual({ found: found[kind], imported: found[kind], alreadyPresent: 0, rejected: 0 });
    }
    expect(preview.stubSessionsAdded).toBe(1);
    expect(rowCounts()).toEqual(before);
    expect(preview.backupPath).toBeNull();
    expect(existsSync(join(root, 'memindex', 'backups'))).toBe(false);

    const first = await run();
    for (const kind of ['sessions', 'prompts', 'observations', 'summaries'] as const) {
      expect(first[kind]).toEqual(preview[kind]);
    }
    expect(first.stubSessionsAdded).toBe(1);
    expect(rowCounts()).toEqual({
      sessions: before.sessions + found.sessions + 1,
      prompts: before.prompts + found.prompts,
      observations: before.observations + found.observations,
      summaries: before.summaries + found.summaries,
    });

    // Backed up before the first write: the copy holds what MemIndex had before the import.
    expect(first.backupPath).toBeTruthy();
    expect(readdirSync(join(root, 'memindex', 'backups'))).toHaveLength(1);
    const backup = new Database(first.backupPath!, { readonly: true });
    expect((backup.query('SELECT COUNT(*) AS n FROM observations').get() as { n: number }).n).toBe(before.observations);
    backup.close();

    // Original dates and projects.
    const zebra = store.db.query(`SELECT * FROM observations WHERE COALESCE(title, text) LIKE ?`).get(`%${SEARCH_WORD}%`) as Record<string, unknown>;
    expect(zebra.project).toBe('alpha');
    expect(zebra.created_at).toBe(T.obsA.iso);
    expect(zebra.created_at_epoch).toBe(T.obsA.epoch);
    const sessionA = store.db.query(`SELECT * FROM sdk_sessions WHERE content_session_id = 'content-a'`).get() as Record<string, unknown>;
    expect(sessionA).toMatchObject({ project: 'alpha', memory_session_id: 'memory-a', started_at_epoch: T.sessionA.epoch, status: 'completed' });
    const summary = store.db.query(`SELECT * FROM session_summaries WHERE memory_session_id = 'memory-a'`).get() as Record<string, unknown>;
    expect(summary).toMatchObject({ project: 'alpha', learned: 'Cache the tokens', created_at_epoch: T.summaryA.epoch });

    // The orphaned observation keeps its project under a stub session.
    const orphan = store.db.query(`SELECT o.project, s.status, s.started_at_epoch FROM observations o JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.memory_session_id = 'memory-gone'`).get();
    expect(orphan).toEqual({ project: 'gamma', status: 'completed', started_at_epoch: T.orphan.epoch });

    if (found.prompts > 0) {
      const prompts = store.db.query(`
        SELECT s.content_session_id, s.platform_source, up.prompt_text, up.created_at_epoch
        FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id ORDER BY up.created_at_epoch
      `).all();
      expect(prompts).toEqual([
        { content_session_id: 'content-a', platform_source: 'claude', prompt_text: 'Fix the flaky login test', created_at_epoch: T.promptA.epoch },
        { content_session_id: 'content-b', platform_source: version === 66 ? 'cursor' : 'claude', prompt_text: 'Why is beta slow?', created_at_epoch: T.promptB.epoch },
      ]);
    }
    // A row folded into another project keeps that link (only v66's fixture has one).
    expect(store.db.query(`SELECT project, merged_into_project FROM observations WHERE project = 'beta'`).get())
      .toEqual({ project: 'beta', merged_into_project: version === 66 ? 'beta-root' : null });
    if (version === 10) {
      // v49 dropped the "type:" prefix from concept tags; a pre-v49 source gets the same treatment.
      expect(JSON.parse(zebra.concepts as string)).toEqual(['how-it-works', 'gotcha']);
    }

    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);

    // Search finds imported memory straight away.
    const search = new SessionSearch(store.db);
    expect(search.searchObservations(SEARCH_WORD, {}).map(row => row.project)).toEqual(['alpha']);

    const second = await run();
    for (const kind of ['sessions', 'prompts', 'observations', 'summaries'] as const) {
      expect(second[kind]).toEqual({ found: found[kind], imported: 0, alreadyPresent: found[kind], rejected: 0 });
    }
    expect(second.stubSessionsAdded).toBe(0);
    expect(rowCounts()).toEqual({
      sessions: before.sessions + found.sessions + 1,
      prompts: before.prompts + found.prompts,
      observations: before.observations + found.observations,
      summaries: before.summaries + found.summaries,
    });
    expect(formatImportReport(second).join('\n')).toContain('Nothing new was added');

    // The source was only ever read: same files, same bytes, nothing added beside it.
    expect(fingerprintDir(sourceDir)).toEqual(sourceBefore);
  });
});

describe('a MemIndex restored from the same old database', () => {
  // Michael's case (AMEM-69 real-install proof): MemIndex was restored from the
  // old plugin's database, orphaned observations and all, so it holds every row
  // already, including memory whose session row never existed. The import must
  // count the source's session rows and add nothing: no stand-in sessions for
  // orphans MemIndex already holds.
  it('finds every row already here and adds no sessions', async () => {
    store.close();
    buildOldPluginDatabase(sourceDir, 66);
    // A fresh folder: nothing of the empty target's files may sit beside the restored copy.
    mkdirSync(join(root, 'restored'));
    targetPath = join(root, 'restored', 'memindex.db');
    // The fixture's rows may still sit in its WAL, so the restore copies that too.
    for (const suffix of ['', '-wal']) {
      if (existsSync(join(sourceDir, `claude-mem.db${suffix}`))) copyFileSync(join(sourceDir, `claude-mem.db${suffix}`), `${targetPath}${suffix}`);
    }
    store = new SessionStore(targetPath);
    new SessionSearch(store.db);
    const before = rowCounts();
    expect(before).toEqual({ sessions: 2, prompts: 2, observations: 3, summaries: 1 });
    expect(store.db.query(`SELECT COUNT(*) AS n FROM sdk_sessions WHERE memory_session_id = 'memory-gone'`).get()).toEqual({ n: 0 });

    for (const dryRun of [true, false]) {
      const result = await run({ dryRun });
      expect(result.sessions).toEqual({ found: 2, imported: 0, alreadyPresent: 2, rejected: 0 });
      expect(result.observations).toEqual({ found: 3, imported: 0, alreadyPresent: 3, rejected: 0 });
      expect(result.summaries).toEqual({ found: 1, imported: 0, alreadyPresent: 1, rejected: 0 });
      expect(result.prompts).toEqual({ found: 2, imported: 0, alreadyPresent: 2, rejected: 0 });
      expect(result.stubSessionsAdded).toBe(0);
      expect(rowCounts()).toEqual(before);
    }
  });
});

describe('a stand-in session that MemIndex already has under another identity', () => {
  it('attaches the orphaned row to the existing session instead of refusing it', async () => {
    buildOldPluginDatabase(sourceDir, 66);
    // The stand-in's content id is the orphan's memory id; MemIndex already has
    // that content session, registered under its own memory id.
    const existing = store.createSDKSession('memory-gone', 'gamma', 'Earlier prompt');
    store.ensureMemorySessionIdRegistered(existing, 'local-gamma');
    const result = await run();
    expect(result.observations).toEqual({ found: 3, imported: 3, alreadyPresent: 0, rejected: 0 });
    expect(result.stubSessionsAdded).toBe(0);
    expect(store.db.query(`SELECT project FROM observations WHERE memory_session_id = 'local-gamma'`).all()).toEqual([{ project: 'gamma' }]);
    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});

describe('the source stays untouched', () => {
  it('finishes building the source before fingerprinting, even across garbage collection', () => {
    buildOldPluginDatabase(sourceDir, 66);
    const sourceBefore = fingerprintDir(sourceDir);
    Bun.gc(true);
    expect(fingerprintDir(sourceDir)).toEqual(sourceBefore);
  });

  it('imports from a folder that cannot be written to', async () => {
    buildOldPluginDatabase(sourceDir, 66);
    const sourceBefore = fingerprintDir(sourceDir);
    chmodSync(sourceDir, 0o555);
    const result = await run();
    expect(result.observations.imported).toBe(3);
    chmodSync(sourceDir, 0o755);
    expect(fingerprintDir(sourceDir)).toEqual(sourceBefore);
  });

  it.each(['live', 'detached'])('never changes a %s WAL source during preview, import or repeat import', async (mode) => {
    const writerDir = mode === 'live' ? sourceDir : join(root, 'writer');
    const dbFile = buildOldPluginDatabase(writerDir, 66);
    const live = new Database(dbFile);
    live.run('PRAGMA journal_mode = WAL');
    live.run('PRAGMA wal_autocheckpoint = 0');
    try {
      const mainBefore = fingerprintDir(writerDir)['claude-mem.db'];
      live.run(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch) VALUES ('memory-a', 'alpha', 'discovery', 'Only in the WAL', ?, ?)`,
        [T.obsB.iso, T.obsB.epoch + 1]);
      expect(fingerprintDir(writerDir)['claude-mem.db']).toBe(mainBefore);
      if (mode === 'detached') {
        // A stopped plugin's files, with no connection left to prevent an accidental checkpoint.
        mkdirSync(sourceDir);
        for (const suffix of ['', '-wal', '-shm']) {
          copyFileSync(dbFile + suffix, join(sourceDir, 'claude-mem.db') + suffix);
        }
        live.close();
      }
      const sourceBefore = fingerprintDir(sourceDir);
      expect(Object.keys(sourceBefore).sort()).toEqual(['claude-mem.db', 'claude-mem.db-shm', 'claude-mem.db-wal']);
      const before = rowCounts();
      for (const [dryRun, imported] of [[true, 4], [false, 4], [false, 0]] as const) {
        const result = await run({ dryRun });
        expect(result.observations).toEqual({ found: 4, imported, alreadyPresent: 4 - imported, rejected: 0 });
        if (dryRun) expect(rowCounts()).toEqual(before);
        Bun.gc(true);
        expect(fingerprintDir(sourceDir)).toEqual(sourceBefore);
      }
      expect(store.db.query(`SELECT COUNT(*) AS n FROM observations WHERE title = 'Only in the WAL'`).get()).toEqual({ n: 1 });
    } finally {
      live.close();
    }
  });
});

describe('sources that are refused', () => {
  async function refusal(): Promise<string> {
    try {
      await run();
    } catch (error) {
      expect(error).toBeInstanceOf(ImportSourceError);
      return (error as Error).message;
    }
    throw new Error('expected the import to be refused');
  }

  it('refuses a database newer than this MemIndex reads, naming the version, and writes nothing', async () => {
    buildOldPluginDatabase(sourceDir, 66);
    const db = new Database(join(sourceDir, 'claude-mem.db'));
    db.prepare('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)').run(LATEST_SCHEMA_VERSION + 1, '2026-12-01T00:00:00.000Z');
    db.close();
    const before = rowCounts();
    const message = await refusal();
    expect(message).toContain(`database version ${LATEST_SCHEMA_VERSION + 1}`);
    expect(message).toContain(`4 to ${LATEST_SCHEMA_VERSION}`);
    expect(rowCounts()).toEqual(before);
    expect(existsSync(join(root, 'memindex', 'backups'))).toBe(false);
  });

  it('refuses a database whose writer stamp is newer, even when its version rows are not', async () => {
    buildOldPluginDatabase(sourceDir, 66);
    const db = new Database(join(sourceDir, 'claude-mem.db'));
    db.run(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 3}`);
    db.close();
    expect(await refusal()).toContain(`database version ${LATEST_SCHEMA_VERSION + 3}`);
  });

  it('refuses the early format that stored memory differently', async () => {
    mkdirSync(sourceDir);
    const db = new Database(join(sourceDir, 'claude-mem.db'));
    db.run('CREATE TABLE schema_versions (id INTEGER PRIMARY KEY, version INTEGER UNIQUE NOT NULL, applied_at TEXT NOT NULL)');
    db.run('CREATE TABLE memories (id INTEGER PRIMARY KEY, text TEXT NOT NULL)');
    db.prepare('INSERT INTO schema_versions (version, applied_at) VALUES (3, ?)').run('2025-09-01T00:00:00.000Z');
    db.close();
    const message = await refusal();
    expect(message).toContain('database version 3');
    expect(message).toContain('early format');
  });

  it('says so plainly when the folder holds no memory', async () => {
    mkdirSync(sourceDir);
    expect(await refusal()).toContain('No existing memory found');
  });

  it('refuses to import MemIndex into itself', async () => {
    const message = await (async () => {
      try { await importExistingMemory({ from: targetPath, store, dbPath: targetPath }); } catch (error) { return (error as Error).message; }
      return '';
    })();
    expect(message).toContain('MemIndex\'s own memory');
  });

  it('never names another product in what the person reads', async () => {
    buildOldPluginDatabase(sourceDir, 66);
    const lines = formatImportReport(await run({ dryRun: true })).filter(line => !line.includes(sourceDir));
    expect(lines.join('\n')).not.toMatch(/claude-mem/i);
  });
});
