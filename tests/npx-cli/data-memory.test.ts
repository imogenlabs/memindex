import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../src/shared/paths.js';
import { buildOldPluginDatabase, fingerprintDir, writeExportFile } from '../import/fixtures.js';
import { createCliFixture } from './data-cli-fixture.js';

let f: ReturnType<typeof createCliFixture>;
beforeEach(() => { f = createCliFixture(); });
afterEach(() => { f.dispose(); });

function rows(file: string, sql: string): any[] {
  const db = new Database(file, { readonly: true });
  try { return db.query(sql).all(); } finally { db.close(); }
}
const tables = ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts'];
function memory(file = join(f.data, 'memindex.db')) {
  return tables.map(table => rows(file, `SELECT * FROM ${table} ORDER BY id`));
}

describe('npx-cli import and export user memory', () => {
  it('previews, imports and repeats an old database without altering any source bytes', async () => {
    const source = join(f.cwd, 'old-memory');
    buildOldPluginDatabase(source, 66);
    const before = fingerprintDir(source);
    const preview = await f.run(['import', '--from', 'old-memory', '--dry-run']);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toContain('3 to add');
    expect(existsSync(join(f.data, 'memindex.db'))).toBe(false);
    expect(fingerprintDir(source)).toEqual(before);

    const existing = new SessionStore(':memory:');
    writeFileSync(join(f.data, 'memindex.db'), existing.db.serialize());
    existing.close();

    const imported = await f.run(['import', '--from=old-memory']);
    expect(imported.code).toBe(0);
    expect(imported.stdout).toContain('3 added');
    const saved = memory();
    expect(saved.map(table => table.length)).toEqual([3, 3, 1, 2]);
    expect(fingerprintDir(source)).toEqual(before);
    const backups = readdirSync(join(f.data, 'backups'));
    expect(backups.length).toBeGreaterThan(0);
    expect(rows(join(f.data, 'backups', backups[0]), 'SELECT * FROM observations')).toHaveLength(0);

    const again = await f.run(['import', '--from', source]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Nothing new was added');
    expect(memory()).toEqual(saved);
    expect(fingerprintDir(source)).toEqual(before);
    // Offline import backs up an existing destination even on a deduped run.
    for (const backup of backups) expect(existsSync(join(f.data, 'backups', backup))).toBe(true);
  }, 60_000);

  it('refuses missing, malformed and invalid-argument imports without changing memory', async () => {
    const source = writeExportFile(join(f.cwd, 'source.jsonl'));
    expect((await f.run(['import', '--from', source])).code).toBe(0);
    const saved = memory();
    const bad = join(f.cwd, 'bad.jsonl');
    writeFileSync(bad, '{broken\n');
    for (const args of [
      ['import', '--from', 'absent'], ['import', '--from', bad], ['import', '--from'], ['import', '--unknown'],
    ]) {
      const result = await f.run(args);
      expect(result.code).toBe(1);
      expect(result.stderr.length).toBeGreaterThan(0);
      expect(memory()).toEqual(saved);
      expect(readFileSync(bad, 'utf8')).toBe('{broken\n');
    }
  }, 60_000);

  it('round-trips a real export, scopes projects, writes stdout and protects existing output', async () => {
    const source = join(f.cwd, 'old-memory');
    buildOldPluginDatabase(source, 66);
    const before = fingerprintDir(source);
    expect((await f.run(['import', '--from', source])).code).toBe(0);
    const saved = memory();
    const databaseBytes = readFileSync(join(f.data, 'memindex.db'));
    const out = join(f.cwd, 'all.jsonl');
    expect((await f.run(['export', '--out=all.jsonl'])).code).toBe(0);
    const bytes = readFileSync(out);
    const exported = bytes.toString().trim().split('\n').map(line => JSON.parse(line));
    expect(exported[0]).toMatchObject({ format: 'memindex-export', version: 1 });
    expect(exported.filter(line => line.kind === 'observation')).toHaveLength(3);
    expect(existsSync(out + '.partial')).toBe(false);
    const refuse = await f.run(['export', '--out', 'all.jsonl']);
    expect(refuse.code).toBe(1);
    expect(refuse.stderr).toContain('already exists');
    expect(readFileSync(out)).toEqual(bytes);
    expect((await f.run(['export', '--out', 'missing-parent/out.jsonl'])).code).toBe(1);
    expect(existsSync(join(f.cwd, 'missing-parent'))).toBe(false);

    const stdout = await f.run(['export', '--project=alpha', '--out', '-']);
    expect(stdout.code).toBe(0);
    const scoped = stdout.stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(scoped.filter(line => line.kind === 'observation')).toHaveLength(1);
    expect(scoped.filter(line => line.kind === 'observation')[0].row.project).toBe('alpha');
    const empty = await f.run(['export', '--project', 'no-such-project', '--out', '-']);
    expect(empty.code).toBe(0);
    expect(empty.stdout.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(empty.stdout)).toMatchObject({ format: 'memindex-export' });
    expect(memory()).toEqual(saved);
    expect(readFileSync(join(f.data, 'memindex.db'))).toEqual(databaseBytes);
    expect(fingerprintDir(source)).toEqual(before);

    const target = join(f.root, 'round-trip');
    mkdirSync(target);
    expect((await f.run(['import', '--from', out], { MEMINDEX_DATA_DIR: target })).code).toBe(0);
    const roundTrip = join(target, 'memindex.db');
    expect(rows(roundTrip, 'SELECT title, project FROM observations ORDER BY title'))
      .toEqual(rows(join(f.data, 'memindex.db'), 'SELECT title, project FROM observations ORDER BY title'));
    expect(readFileSync(out)).toEqual(bytes);
  }, 60_000);

  it('handles an empty export file and a missing database without inventing memory', async () => {
    const empty = join(f.cwd, 'empty.jsonl');
    writeFileSync(empty, JSON.stringify({ format: 'memindex-export', version: 1 }) + '\n');
    const bytes = readFileSync(empty);
    const absent = await f.run(['export', '--out', 'out.jsonl']);
    expect(absent.code).toBe(1);
    expect(existsSync(join(f.cwd, 'out.jsonl'))).toBe(false);
    expect(existsSync(join(f.cwd, 'out.jsonl.partial'))).toBe(false);
    const result = await f.run(['import', '--from', empty]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Nothing new was added');
    expect(readFileSync(empty)).toEqual(bytes);
  }, 60_000);
});

describe('npx-cli cleanup user data', () => {
  const marker = () => join(f.data, '.cleanup-v12.4.3-applied');

  it('previews, backs up and purges only pollution; a repeat does nothing', async () => {
    const store = new SessionStore(':memory:');
    const observer = store.createSDKSession('observer', OBSERVER_SESSIONS_PROJECT, 'noise');
    store.updateMemorySessionId(observer, 'observer-memory');
    store.saveUserPrompt('observer', 1, 'noise');
    const keep = store.createSDKSession('keep', 'my-project', 'keep this');
    store.updateMemorySessionId(keep, 'keep-memory');
    store.saveUserPrompt('keep', 1, 'keep this');
    for (let n = 0; n < 11; n++) store.db.run(`INSERT INTO pending_messages
      (session_db_id, content_session_id, message_type, status, created_at_epoch)
      VALUES (?, 'keep', 'observation', 'processing', 1)`, [keep]);
    store.db.run(`INSERT INTO pending_messages
      (session_db_id, content_session_id, message_type, status, created_at_epoch)
      VALUES (?, 'keep', 'observation', 'pending', 1)`, [keep]);
    const db = join(f.data, 'memindex.db');
    writeFileSync(db, store.db.serialize());
    store.close();
    const original = readFileSync(db);
    const keepPrompt = rows(db, "SELECT * FROM user_prompts WHERE content_session_id = 'keep'");
    const outside = join(f.root, 'unrelated.txt');
    writeFileSync(outside, 'untouched');
    mkdirSync(join(f.data, 'chroma'));
    writeFileSync(join(f.data, 'chroma', 'index'), 'derived');
    const preview = await f.run(['cleanup', '--dry-run']);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toContain('Observer sessions:        1');
    expect(preview.stdout).toContain('Stuck pending_messages:   11');
    expect(readFileSync(db)).toEqual(original);
    expect(existsSync(marker())).toBe(false);
    expect(existsSync(join(f.data, 'chroma', 'index'))).toBe(true);

    expect((await f.run(['cleanup'])).code).toBe(0);
    const applied = JSON.parse(readFileSync(marker(), 'utf8'));
    expect(applied.counts).toEqual({ observerSessions: 1, observerCascadeRows: 1, stuckPendingMessages: 11 });
    expect(applied.backupPath).toStartWith(join(f.data, 'backups'));
    expect(rows(applied.backupPath, 'SELECT * FROM sdk_sessions')).toHaveLength(2);
    expect(rows(applied.backupPath, 'SELECT * FROM pending_messages')).toHaveLength(12);
    expect(rows(db, 'SELECT content_session_id FROM sdk_sessions')).toEqual([{ content_session_id: 'keep' }]);
    expect(rows(db, 'SELECT status FROM pending_messages')).toEqual([{ status: 'pending' }]);
    expect(rows(db, 'SELECT * FROM user_prompts')).toEqual(keepPrompt);
    expect(existsSync(join(f.data, 'chroma'))).toBe(false);
    const savedMarker = readFileSync(marker());
    const saved = memory();
    const repeat = await f.run(['cleanup']);
    expect(repeat.code).toBe(0);
    expect(repeat.stdout).toContain('Already applied');
    expect(readFileSync(marker())).toEqual(savedMarker);
    expect(memory()).toEqual(saved);
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
  }, 60_000);

  it('does nothing without a database and refuses a corrupt database without marking success', async () => {
    const preview = await f.run(['cleanup', '--dry-run']);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toContain('Observer sessions:        0');
    expect(existsSync(marker())).toBe(false);
    const db = join(f.data, 'memindex.db');
    writeFileSync(db, 'not sqlite');
    const bad = await f.run(['cleanup', '--dry-run']);
    expect(bad.stdout).toContain('Scan failed');
    expect(readFileSync(db, 'utf8')).toBe('not sqlite');
    expect(existsSync(marker())).toBe(false);
    // Cleanup reports failures in the log and retains its existing exit-0 contract.
    expect((await f.run(['cleanup'])).code).toBe(0);
    expect(existsSync(marker())).toBe(false);
    expect(readFileSync(db, 'utf8')).toBe('not sqlite');
  }, 60_000);
});
