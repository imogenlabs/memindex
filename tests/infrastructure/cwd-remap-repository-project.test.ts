// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOneTimeCwdRemap } from '../../src/services/infrastructure/ProcessManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { openConfiguredSqliteDatabase } from '../../src/services/sqlite/connection.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const ISO = '2026-07-09T00:00:00.000Z';
let root: string | undefined;

afterEach(() => {
  if (root) removeTree(root, tmpdir());
  root = undefined;
});

describe('cwd remap preserves repository-attributed worktree sessions', () => {
  it('does not change repository-named rows or emit a remap when their pending cwd is a worktree', async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'memindex-cwd-repository-')));
    const repository = join(root, 'repos', 'inventory');
    const worktree = join(root, '_ccworktrees', 'repair-stock');
    const dataDirectory = join(root, 'data');
    mkdirSync(repository, { recursive: true });
    mkdirSync(join(root, '_ccworktrees'), { recursive: true });
    mkdirSync(dataDirectory);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', [
      '-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', ...args,
    ], { stdio: 'pipe' });
    git(repository, 'init', '-q');
    git(repository, 'commit', '--allow-empty', '-qm', 'fixture');
    git(repository, 'worktree', 'add', '-q', '-b', 'repair-stock', worktree);

    const databasePath = join(dataDirectory, 'memindex.db');
    const store = new SessionStore(databasePath);
    try {
      store.db.prepare(`
        INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
        VALUES ('canonical-session', 'canonical-memory', 'inventory', ?, 1751234567000, 'active')
      `).run(ISO);
      store.db.prepare(`
        INSERT INTO pending_messages (session_db_id, content_session_id, message_type, cwd, status, created_at_epoch)
        SELECT id, content_session_id, 'observation', ?, 'pending', 1751234567000
        FROM sdk_sessions WHERE content_session_id = 'canonical-session'
      `).run(worktree);
      store.db.prepare(`
        INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch, sync_rev, synced_at)
        VALUES ('canonical-memory', 'inventory', 'discovery', 'Stock accounting', ?, 1751234567890, 1, 100)
      `).run(ISO);
    } finally {
      store.close();
    }

    const marker = join(dataDirectory, '.cwd-remap-applied-v1');
    expect(existsSync(marker)).toBe(false);
    await runOneTimeCwdRemap(dataDirectory);
    expect(existsSync(marker)).toBe(true);

    const database = openConfiguredSqliteDatabase(databasePath);
    try {
      expect(database.prepare(`
        SELECT project FROM sdk_sessions WHERE content_session_id = 'canonical-session'
      `).get()).toEqual({ project: 'inventory' });
      expect(database.prepare(`
        SELECT project, CAST(sync_rev AS TEXT) AS sync_rev, synced_at
        FROM observations WHERE memory_session_id = 'canonical-memory'
      `).get()).toEqual({ project: 'inventory', sync_rev: '1', synced_at: 100 });
      expect(database.prepare('SELECT body FROM sync_outbox').all()).toEqual([]);
    } finally {
      database.close();
    }
  });
});
