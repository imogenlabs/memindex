import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { DB_PATH, USER_SETTINGS_PATH } from '../../src/shared/paths.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

function writeOldViewerSettings(): void {
  writeFileSync(USER_SETTINGS_PATH, JSON.stringify({
    theme: 'dark',
    MEMINDEX_OPENROUTER_API_KEY: '****',
    MEMINDEX_CLOUD_SYNC_TOKEN: '',
    MEMINDEX_CLOUD_SYNC_USER_ID: '',
    MEMINDEX_CLOUD_SYNC_HUB_URL: '',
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

describe('DatabaseManager reads cloud sync from the settings memindex actually uses', () => {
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

  it('keeps sync on, and the queued outbox, when an old viewer left masked root copies', async () => {
    writeOldViewerSettings();
    manager = new DatabaseManager();
    await manager.initialize();
    await manager.close();

    // An op queued while sync ran, not yet acknowledged by the hub.
    const db = new Database(DB_PATH);
    db.prepare('INSERT INTO sync_outbox (op_uuid, body, created_at_epoch) VALUES (?, ?, ?)')
      .run('op-queued-while-syncing', JSON.stringify({ op: 'tombstone' }), Date.now());
    db.close();

    manager = new DatabaseManager();
    await manager.initialize();

    expect(manager.getCloudSync()).not.toBeNull();
    const reopened = new Database(DB_PATH, { readonly: true });
    const { n } = reopened.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number };
    reopened.close();
    expect(n).toBe(1);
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

describe('Chroma pacing settings in the settings file memindex uses', () => {
  let savedSettings: string | null = null;

  beforeEach(() => {
    savedSettings = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf-8') : null;
  });

  afterEach(() => {
    if (savedSettings === null) rmSync(USER_SETTINGS_PATH, { force: true });
    else writeFileSync(USER_SETTINGS_PATH, savedSettings, 'utf-8');
  });

  it('reads both keys from the env block of a wrapped settings document', () => {
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify({
      env: { MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO: '3', MEMINDEX_CHROMA_PROCESS_NICE: '5' },
    }), 'utf-8');
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    expect(settings.MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO).toBe('3');
    expect(settings.MEMINDEX_CHROMA_PROCESS_NICE).toBe('5');
  });

  it('falls back to the defaults when a settings file omits both keys', () => {
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'false' }), 'utf-8');
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    expect(settings.MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO).toBe('1');
    expect(settings.MEMINDEX_CHROMA_PROCESS_NICE).toBe('10');
  });
});
