import { describe, it, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

const CONTENT_TABLES = ['observations', 'session_summaries', 'user_prompts'] as const;

describe('SessionStore legacy origin compatibility', () => {
  it('retains legacy row metadata without creating retired queues', () => {
    const db = new Database(':memory:');
    try {
      new SessionStore(db);
      for (const table of CONTENT_TABLES) {
        const columns = (db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(column => column.name);
        expect(columns).toContain('synced_at');
        expect(columns).toContain('origin_device_id');
        expect(columns).toContain('origin_local_id');
        expect(columns).toContain('sync_rev');
      }
      expect(db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sync_%'").all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('opens an older database without clearing its retired state or changing captured rows', () => {
    const db = new Database(':memory:');
    try {
      const store = new SessionStore(db);
      const sessionId = store.createSDKSession('legacy-content', 'project', 'prompt', 'My title');
      store.updateMemorySessionId(sessionId, 'legacy-memory');
      const id = store.saveUserPrompt('legacy-content', 1, 'Keep this prompt', sessionId);
      db.query('UPDATE user_prompts SET origin_device_id = ?, origin_local_id = ?, sync_rev = ?, synced_at = ? WHERE id = ?')
        .run('legacy-device', '42', '9', 123, id);
      db.exec("CREATE TABLE sync_state (k TEXT PRIMARY KEY, v TEXT); INSERT INTO sync_state VALUES ('cursor', '99')");
      db.exec("CREATE TABLE sync_outbox (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO sync_outbox VALUES (1, 'retired operation')");
      const before = db.query('SELECT * FROM user_prompts').all();

      new SessionStore(db);

      expect(db.query('SELECT * FROM user_prompts').all()).toEqual(before);
      expect(db.query('SELECT * FROM sync_state').all()).toEqual([{ k: 'cursor', v: '99' }]);
      expect(db.query('SELECT * FROM sync_outbox').all()).toEqual([{ id: 1, body: 'retired operation' }]);
      expect(store.getSessionById(sessionId)?.custom_title).toBe('My title');
    } finally {
      db.close();
    }
  });
});
