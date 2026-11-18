import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { LATEST_SCHEMA_VERSION } from '../../src/services/sqlite/connection.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { LATEST_SCHEMA_VERSION } from '../../src/services/sqlite/connection.js';

for (const release of ['1.6.0', '1.7.0']) {
  describe(`session tombstones upgrading the ${release} session schema`, () => {
    it('adds migration 69 idempotently and preserves existing sessions', () => {
      const db = new Database(':memory:');
      try {
        // Both releases use schema 68 and the same platform/content session identity.
        db.run(`
          PRAGMA user_version = 68;
          CREATE TABLE schema_versions (id INTEGER PRIMARY KEY, version INTEGER UNIQUE NOT NULL, applied_at TEXT NOT NULL);
          INSERT INTO schema_versions (version, applied_at) VALUES (68, '2026-11-14T00:00:00.000Z');
          CREATE TABLE sdk_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT, content_session_id TEXT NOT NULL,
            memory_session_id TEXT UNIQUE, project TEXT NOT NULL,
            platform_source TEXT NOT NULL DEFAULT 'claude', user_prompt TEXT,
            started_at TEXT NOT NULL, started_at_epoch INTEGER NOT NULL,
            completed_at TEXT, completed_at_epoch INTEGER,
            status TEXT CHECK(status IN ('active', 'completed', 'failed')) NOT NULL DEFAULT 'active',
            worker_port INTEGER, prompt_counter INTEGER DEFAULT 0, custom_title TEXT,
            observed_model TEXT, observed_billing TEXT, cwd TEXT, project_key_source TEXT
          );
          CREATE UNIQUE INDEX ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id);
          INSERT INTO sdk_sessions (id, content_session_id, memory_session_id, project, user_prompt, started_at, started_at_epoch)
          VALUES (7, 'legacy-content', 'legacy-memory', 'legacy-project', 'keep this prompt', '2026-11-14T00:00:00.000Z', 1794614400000);
        `);
        const before = db.query('SELECT * FROM sdk_sessions').all();
        const store = new SessionStore(db);
        expect(db.query('SELECT * FROM sdk_sessions').all()).toEqual(before);
        expect(db.query('SELECT * FROM deleted_sessions').all()).toEqual([]);
        expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: LATEST_SCHEMA_VERSION });
        db.prepare(`INSERT INTO deleted_sessions (content_session_id, platform_source, project, deleted_at_epoch, reason)
          VALUES ('deleted-content', 'claude', 'legacy-project', 1794614400000, 'user')`).run();
        new SessionStore(db);
        expect(db.query('SELECT COUNT(*) AS n FROM schema_versions WHERE version = 69').get()).toEqual({ n: 1 });
        expect(store.createSDKSession('deleted-content', 'legacy-project', 'replay')).toBe(0);
        expect(db.query('SELECT * FROM sdk_sessions').all()).toEqual(before);
      } finally {
        db.close();
      }
    });
  });
}
