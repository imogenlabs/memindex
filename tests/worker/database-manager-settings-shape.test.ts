import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { DB_PATH, USER_SETTINGS_PATH } from '../../src/shared/paths.js';

// Old viewer documents wrapped their settings under `env` and also saved root copies.
function writeOldViewerSettings(): void {
  writeFileSync(USER_SETTINGS_PATH, JSON.stringify({
    theme: 'dark',
    MEMINDEX_OPENROUTER_API_KEY: '****',
    MEMINDEX_CLOUD_SYNC_TOKEN: 'legacy-root-token',
    MEMINDEX_CLOUD_SYNC_USER_ID: 'legacy-root-user',
    MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://legacy-root.invalid',
    MEMINDEX_CHROMA_ENABLED: 'false',
    env: {
      MEMINDEX_OPENROUTER_API_KEY: 'sk-or-v1-real',
      MEMINDEX_CLOUD_SYNC_TOKEN: 'sync-token',
      MEMINDEX_CLOUD_SYNC_USER_ID: 'user-1',
      MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://sync.example',
      MEMINDEX_CLOUD_SYNC_DEVICE_ID: '00000000-0000-4000-8000-000000000001',
      MEMINDEX_CHROMA_ENABLED: 'false',
    },
  }), 'utf-8');
}

function removeDatabaseFiles(): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_PATH}${suffix}`, { force: true });
}

describe('DatabaseManager startup settings compatibility', () => {
  let savedSettings: string | null = null;
  let manager: DatabaseManager | null = null;

  beforeEach(() => {
    savedSettings = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf-8') : null;
    removeDatabaseFiles();
  });

  afterEach(async () => {
    await manager?.close();
    manager = null;
    removeDatabaseFiles();
    if (savedSettings === null) rmSync(USER_SETTINGS_PATH, { force: true });
    else writeFileSync(USER_SETTINGS_PATH, savedSettings, 'utf-8');
  });

  it('ignores retired Cloud Sync keys while starting and storing captured memory', async () => {
    writeOldViewerSettings();
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('retired sync must never contact a hub');
    });
    try {
      manager = new DatabaseManager();
      await manager.initialize();
      const store = manager.getSessionStore();
      const sessionId = store.createSDKSession('legacy-settings-capture', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(sessionId, 'legacy-settings-memory');
      store.storeObservation('legacy-settings-memory', 'test-project', {
        type: 'discovery', title: 'Capture still works', subtitle: null,
        facts: [], narrative: 'Stored after startup with retired keys.', concepts: [],
        files_read: [], files_modified: [],
      }, 1);
      expect(store.db.prepare('SELECT title FROM observations').all()).toEqual([{ title: 'Capture still works' }]);
      expect(manager.getSessionSearch()).toBeDefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
  it('purges linked tool_uses past MEMINDEX_TOOL_USES_RETENTION_DAYS at start, and keeps unlinked ones', async () => {
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify({ MEMINDEX_TOOL_USES_RETENTION_DAYS: '30' }), 'utf-8');
    manager = new DatabaseManager();
    await manager.initialize();
    await manager.close();

    const dayMs = 24 * 60 * 60 * 1000;
    const db = new Database(DB_PATH);
    const insert = db.prepare(
      `INSERT INTO tool_uses (tool_use_id, content_session_id, project, tool_name, observation_id, created_at, created_at_epoch)
       VALUES (?, 'content-session-a', 'memindex', 'Read', ?, ?, ?)`
    );
    const old = Date.now() - 90 * dayMs;
    const recent = Date.now() - dayMs;
    const insertObservation = db.prepare(
      "INSERT INTO observations (id, memory_session_id, project, type, created_at, created_at_epoch) VALUES (?, 'm', 'p', 'discovery', ?, ?)"
    );
    insertObservation.run(7, new Date(old).toISOString(), old);
    insertObservation.run(8, new Date(recent).toISOString(), recent);
    insert.run('old-linked', 7, new Date(old).toISOString(), old);
    insert.run('old-unlinked', null, new Date(old).toISOString(), old);
    insert.run('recent-linked', 8, new Date(recent).toISOString(), recent);
    db.close();

    manager = new DatabaseManager();
    await manager.initialize();

    const reopened = new Database(DB_PATH, { readonly: true });
    const ids = (reopened.prepare('SELECT tool_use_id FROM tool_uses ORDER BY id').all() as Array<{ tool_use_id: string }>)
      .map(row => row.tool_use_id);
    reopened.close();
    expect(ids).toEqual(['old-unlinked', 'recent-linked']);
  });

  it('keeps every tool_uses row when the retention setting is left at its default', async () => {
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify({}), 'utf-8');
    manager = new DatabaseManager();
    await manager.initialize();
    await manager.close();

    const old = Date.now() - 400 * 24 * 60 * 60 * 1000;
    const db = new Database(DB_PATH);
    db.prepare(
      `INSERT INTO tool_uses (tool_use_id, content_session_id, project, tool_name, observation_id, created_at, created_at_epoch)
       VALUES ('old-linked', 'content-session-a', 'memindex', 'Read', 7, ?, ?)`
    ).run(new Date(old).toISOString(), old);
    db.close();

    manager = new DatabaseManager();
    await manager.initialize();

    const reopened = new Database(DB_PATH, { readonly: true });
    const { n } = reopened.prepare('SELECT COUNT(*) AS n FROM tool_uses').get() as { n: number };
    reopened.close();
    expect(n).toBe(1);
  });
  it('starts with an unquoted numeric MEMINDEX_TOOL_USES_RETENTION_DAYS and applies it', async () => {
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify({ MEMINDEX_TOOL_USES_RETENTION_DAYS: 30 }), 'utf-8');
    manager = new DatabaseManager();
    await manager.initialize();
    await manager.close();

    const old = Date.now() - 90 * 24 * 60 * 60 * 1000;
    const db = new Database(DB_PATH);
    db.prepare("INSERT INTO observations (id, memory_session_id, project, type, created_at, created_at_epoch) VALUES (7, 'm', 'p', 'discovery', ?, ?)")
      .run(new Date(old).toISOString(), old);
    db.prepare(
      `INSERT INTO tool_uses (tool_use_id, content_session_id, project, tool_name, observation_id, created_at, created_at_epoch)
       VALUES ('old-linked', 'content-session-a', 'memindex', 'Read', 7, ?, ?)`
    ).run(new Date(old).toISOString(), old);
    db.close();

    manager = new DatabaseManager();
    await manager.initialize();

    const reopened = new Database(DB_PATH, { readonly: true });
    const { n } = reopened.prepare('SELECT COUNT(*) AS n FROM tool_uses').get() as { n: number };
    reopened.close();
    expect(n).toBe(0);
  });
});
