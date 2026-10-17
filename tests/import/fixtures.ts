import { Database } from 'bun:sqlite';
import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { removeTree } from '../../src/shared/safe-remove.js';

/**
 * Old-plugin memory databases at the versions `memindex import` must read,
 * built in temp folders from the historical schema SQL. Nothing here touches a
 * real home folder.
 *
 * - v4:  the first schema with sessions/observations/summaries (upstream
 *        migration004, verbatim): claude_session_id / sdk_session_id names,
 *        observations.text NOT NULL, no prompts table, plus the v1-v3 tables.
 * - v10: v4 plus the changes of v5, v6, v8 and v9 and the original
 *        user_prompts table (keyed by claude_session_id). Old names still.
 * - v66: the current chain (a fresh SessionStore), the newest readable version.
 *
 * Every fixture holds the same memory: two sessions, two observations, one
 * observation whose session row is gone, one summary, and (v10+) two prompts.
 */

export const T = {
  sessionA: { iso: '2025-11-02T10:00:00.000Z', epoch: Date.parse('2025-11-02T10:00:00.000Z') },
  sessionB: { iso: '2025-11-03T09:30:00.000Z', epoch: Date.parse('2025-11-03T09:30:00.000Z') },
  obsA: { iso: '2025-11-02T10:05:00.000Z', epoch: Date.parse('2025-11-02T10:05:00.000Z') },
  obsB: { iso: '2025-11-03T09:40:00.000Z', epoch: Date.parse('2025-11-03T09:40:00.000Z') },
  orphan: { iso: '2025-11-04T08:00:00.000Z', epoch: Date.parse('2025-11-04T08:00:00.000Z') },
  summaryA: { iso: '2025-11-02T11:00:00.000Z', epoch: Date.parse('2025-11-02T11:00:00.000Z') },
  promptA: { iso: '2025-11-02T10:00:01.000Z', epoch: Date.parse('2025-11-02T10:00:01.000Z') },
  promptB: { iso: '2025-11-03T09:30:01.000Z', epoch: Date.parse('2025-11-03T09:30:01.000Z') },
};

/** A word only the first observation holds, for search-after-import. */
export const SEARCH_WORD = 'zebrafish';

export function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeTempDir(dir: string): void {
  removeTree(dir, tmpdir());
}

const V4_DDL = `
  CREATE TABLE schema_versions (id INTEGER PRIMARY KEY, version INTEGER UNIQUE NOT NULL, applied_at TEXT NOT NULL);
  CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, text TEXT NOT NULL, document_id TEXT UNIQUE, keywords TEXT, created_at TEXT NOT NULL, created_at_epoch INTEGER NOT NULL, project TEXT NOT NULL, archive_basename TEXT, origin TEXT NOT NULL DEFAULT 'transcript');

  CREATE TABLE IF NOT EXISTS sdk_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    claude_session_id TEXT UNIQUE NOT NULL,
    sdk_session_id TEXT UNIQUE,
    project TEXT NOT NULL,
    user_prompt TEXT,
    started_at TEXT NOT NULL,
    started_at_epoch INTEGER NOT NULL,
    completed_at TEXT,
    completed_at_epoch INTEGER,
    status TEXT CHECK(status IN ('active', 'completed', 'failed')) NOT NULL DEFAULT 'active'
  );
  CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(claude_session_id);
  CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(sdk_session_id);
  CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project);
  CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status);
  CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC);

  CREATE TABLE IF NOT EXISTS observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sdk_session_id TEXT NOT NULL,
    project TEXT NOT NULL,
    text TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('decision', 'bugfix', 'feature', 'refactor', 'discovery')),
    created_at TEXT NOT NULL,
    created_at_epoch INTEGER NOT NULL,
    FOREIGN KEY(sdk_session_id) REFERENCES sdk_sessions(sdk_session_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_observations_sdk_session ON observations(sdk_session_id);
  CREATE INDEX IF NOT EXISTS idx_observations_project ON observations(project);
  CREATE INDEX IF NOT EXISTS idx_observations_type ON observations(type);
  CREATE INDEX IF NOT EXISTS idx_observations_created ON observations(created_at_epoch DESC);

  CREATE TABLE IF NOT EXISTS session_summaries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sdk_session_id TEXT UNIQUE NOT NULL,
    project TEXT NOT NULL,
    request TEXT,
    investigated TEXT,
    learned TEXT,
    completed TEXT,
    next_steps TEXT,
    files_read TEXT,
    files_edited TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    created_at_epoch INTEGER NOT NULL,
    FOREIGN KEY(sdk_session_id) REFERENCES sdk_sessions(sdk_session_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_session_summaries_sdk_session ON session_summaries(sdk_session_id);
  CREATE INDEX IF NOT EXISTS idx_session_summaries_project ON session_summaries(project);
  CREATE INDEX IF NOT EXISTS idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
`;

// v5 worker_port, v6 prompt tracking, v8 hierarchical observation fields,
// v9 the rebuild that made observations.text nullable (the table is still
// empty here, so it is recreated in its v9 shape rather than copied), and
// v10 the first user_prompts table (claude_session_id, no session_db_id).
const V5_TO_V10_DDL = `
  ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER;
  ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0;
  ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER;
  DROP TABLE observations;
  CREATE TABLE observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sdk_session_id TEXT NOT NULL,
    project TEXT NOT NULL,
    text TEXT,
    type TEXT NOT NULL,
    title TEXT,
    subtitle TEXT,
    facts TEXT,
    narrative TEXT,
    concepts TEXT,
    files_read TEXT,
    files_modified TEXT,
    prompt_number INTEGER,
    created_at TEXT NOT NULL,
    created_at_epoch INTEGER NOT NULL,
    FOREIGN KEY(sdk_session_id) REFERENCES sdk_sessions(sdk_session_id) ON DELETE CASCADE
  );
  CREATE INDEX idx_observations_sdk_session ON observations(sdk_session_id);
  CREATE INDEX idx_observations_project ON observations(project);
  CREATE INDEX idx_observations_type ON observations(type);
  CREATE INDEX idx_observations_created ON observations(created_at_epoch DESC);
  CREATE TABLE user_prompts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    claude_session_id TEXT NOT NULL,
    prompt_number INTEGER NOT NULL,
    prompt_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_at_epoch INTEGER NOT NULL,
    FOREIGN KEY(claude_session_id) REFERENCES sdk_sessions(claude_session_id) ON DELETE CASCADE
  );
  CREATE INDEX idx_user_prompts_claude_session ON user_prompts(claude_session_id);
  CREATE INDEX idx_user_prompts_created ON user_prompts(created_at_epoch DESC);
  CREATE INDEX idx_user_prompts_prompt_number ON user_prompts(prompt_number);
`;

function stampVersions(db: Database, versions: number[]): void {
  const insert = db.prepare('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)');
  for (const version of versions) insert.run(version, '2025-11-01T00:00:00.000Z');
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

export type FixtureVersion = 4 | 10 | 66;

/** Build `<dir>/claude-mem.db` at the given version, holding the fixture memory. */
export function buildOldPluginDatabase(dir: string, version: FixtureVersion): string {
  mkdirSync(dir, { recursive: true });
  const dbFile = join(dir, 'claude-mem.db');
  if (version === 66) {
    // Build in memory: close() can defer a WAL checkpoint until prepared
    // statements are collected. No writer may outlive a source fingerprint.
    const store = new SessionStore(':memory:');
    try {
      seedCurrentSchema(store.db);
      writeFileSync(dbFile, store.db.serialize());
    } finally {
      store.close();
    }
    return dbFile;
  }

  const db = new Database(dbFile);
  try {
    db.run(V4_DDL);
    if (version === 10) db.run(V5_TO_V10_DDL);
    stampVersions(db, range(1, version));
    seedLegacySchema(db, version);
  } finally {
    db.close();
  }
  return dbFile;
}

function seedLegacySchema(db: Database, version: 4 | 10): void {
  const session = db.prepare(`
    INSERT INTO sdk_sessions (claude_session_id, sdk_session_id, project, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed')
  `);
  session.run('content-a', 'memory-a', 'alpha', 'Fix the flaky login test', T.sessionA.iso, T.sessionA.epoch, T.sessionA.iso, T.sessionA.epoch);
  session.run('content-b', 'memory-b', 'beta', 'Why is beta slow?', T.sessionB.iso, T.sessionB.epoch, T.sessionB.iso, T.sessionB.epoch);

  if (version === 4) {
    const obs = db.prepare('INSERT INTO observations (sdk_session_id, project, text, type, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?)');
    obs.run('memory-a', 'alpha', `The ${SEARCH_WORD} cache warms on boot`, 'discovery', T.obsA.iso, T.obsA.epoch);
    obs.run('memory-b', 'beta', 'Beta was slow because of N+1 queries', 'bugfix', T.obsB.iso, T.obsB.epoch);
    // Written while foreign keys were off: its session row is gone.
    db.run('PRAGMA foreign_keys = OFF');
    obs.run('memory-gone', 'gamma', 'Chose SQLite over Postgres for local use', 'decision', T.orphan.iso, T.orphan.epoch);
  } else {
    const obs = db.prepare(`
      INSERT INTO observations (sdk_session_id, project, text, type, title, narrative, concepts, facts, prompt_number, created_at, created_at_epoch)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    // v10 rows are older than v49, so their concept tags still carry the prefix.
    obs.run('memory-a', 'alpha', 'discovery', `The ${SEARCH_WORD} cache warms on boot`, 'It fills on first request.',
      JSON.stringify(['how-it-works: cache warmup', 'gotcha']), JSON.stringify(['Cache fills at boot']), T.obsA.iso, T.obsA.epoch);
    obs.run('memory-b', 'beta', 'bugfix', 'Beta was slow because of N+1 queries', null, JSON.stringify([]), JSON.stringify([]), T.obsB.iso, T.obsB.epoch);
    db.run('PRAGMA foreign_keys = OFF');
    obs.run('memory-gone', 'gamma', 'decision', 'Chose SQLite over Postgres for local use', null, null, null, T.orphan.iso, T.orphan.epoch);
    const prompt = db.prepare('INSERT INTO user_prompts (claude_session_id, prompt_number, prompt_text, created_at, created_at_epoch) VALUES (?, 1, ?, ?, ?)');
    prompt.run('content-a', 'Fix the flaky login test', T.promptA.iso, T.promptA.epoch);
    prompt.run('content-b', 'Why is beta slow?', T.promptB.iso, T.promptB.epoch);
  }
  db.prepare(`
    INSERT INTO session_summaries (sdk_session_id, project, request, learned, created_at, created_at_epoch)
    VALUES ('memory-a', 'alpha', 'Speed up login', 'Cache the tokens', ?, ?)
  `).run(T.summaryA.iso, T.summaryA.epoch);
}

function seedCurrentSchema(db: Database): void {
  const session = db.prepare(`
    INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed')
  `);
  const a = session.run('content-a', 'memory-a', 'alpha', 'claude', 'Fix the flaky login test', T.sessionA.iso, T.sessionA.epoch, T.sessionA.iso, T.sessionA.epoch).lastInsertRowid;
  const b = session.run('content-b', 'memory-b', 'beta', 'cursor', 'Why is beta slow?', T.sessionB.iso, T.sessionB.epoch, T.sessionB.iso, T.sessionB.epoch).lastInsertRowid;
  const obs = db.prepare(`
    INSERT INTO observations (memory_session_id, project, type, title, narrative, concepts, facts, prompt_number, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  obs.run('memory-a', 'alpha', 'discovery', `The ${SEARCH_WORD} cache warms on boot`, 'It fills on first request.',
    JSON.stringify(['how-it-works', 'gotcha']), JSON.stringify(['Cache fills at boot']), T.obsA.iso, T.obsA.epoch);
  obs.run('memory-b', 'beta', 'bugfix', 'Beta was slow because of N+1 queries', null, JSON.stringify([]), JSON.stringify([]), T.obsB.iso, T.obsB.epoch);
  db.run('PRAGMA foreign_keys = OFF');
  obs.run('memory-gone', 'gamma', 'decision', 'Chose SQLite over Postgres for local use', null, null, null, T.orphan.iso, T.orphan.epoch);
  db.run('PRAGMA foreign_keys = ON');
  // beta was a worktree, later folded into its repository's project.
  db.run(`UPDATE observations SET merged_into_project = 'beta-root' WHERE memory_session_id = 'memory-b'`);
  db.prepare(`
    INSERT INTO session_summaries (memory_session_id, project, request, learned, created_at, created_at_epoch)
    VALUES ('memory-a', 'alpha', 'Speed up login', 'Cache the tokens', ?, ?)
  `).run(T.summaryA.iso, T.summaryA.epoch);
  const prompt = db.prepare('INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch) VALUES (?, ?, 1, ?, ?, ?)');
  prompt.run(a, 'content-a', 'Fix the flaky login test', T.promptA.iso, T.promptA.epoch);
  prompt.run(b, 'content-b', 'Why is beta slow?', T.promptB.iso, T.promptB.epoch);
}

/** Every file in `dir` with its bytes' hash: what "the source was never touched" is checked against. */
export function fingerprintDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    out[name] = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
  }
  return out;
}

/** A small MemIndex export file (format version 1) holding the same memory as the database fixtures. */
export function writeExportFile(path: string, header: Record<string, unknown> = { format: 'memindex-export', version: 1, exported_at: '2026-10-16T12:00:00.000Z' }): string {
  const lines: unknown[] = [
    header,
    { kind: 'session', row: { content_session_id: 'content-a', memory_session_id: 'memory-a', project: 'alpha', platform_source: 'claude', user_prompt: 'Fix the flaky login test', custom_title: null, started_at: T.sessionA.iso, started_at_epoch: T.sessionA.epoch, completed_at: T.sessionA.iso, completed_at_epoch: T.sessionA.epoch, status: 'completed' } },
    { kind: 'prompt', row: { content_session_id: 'content-a', platform_source: 'claude', prompt_number: 1, prompt_text: 'Fix the flaky login test', created_at: T.promptA.iso, created_at_epoch: T.promptA.epoch } },
    { kind: 'observation', row: { memory_session_id: 'memory-a', project: 'alpha', text: null, type: 'discovery', title: `The ${SEARCH_WORD} cache warms on boot`, subtitle: null, facts: ['Cache fills at boot'], narrative: 'It fills on first request.', concepts: ['how-it-works'], files_read: [], files_modified: [], prompt_number: 1, discovery_tokens: 0, created_at: T.obsA.iso, created_at_epoch: T.obsA.epoch } },
    { kind: 'summary', row: { memory_session_id: 'memory-a', project: 'alpha', request: 'Speed up login', investigated: null, learned: 'Cache the tokens', completed: null, next_steps: null, files_read: null, files_edited: null, notes: null, prompt_number: null, discovery_tokens: 0, created_at: T.summaryA.iso, created_at_epoch: T.summaryA.epoch } },
  ];
  writeFileSync(path, `${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
  return path;
}
