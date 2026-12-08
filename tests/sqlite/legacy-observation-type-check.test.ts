import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('opening a legacy store removes its six-type constraint without losing observations or indexes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-observation-type-'));
  const path = join(directory, 'fixture.db');
  let store: SessionStore | undefined;
  try {
    store = new SessionStore(path);
    const session = store.createSDKSession('legacy-content', 'project', 'test');
    store.ensureMemorySessionIdRegistered(session, 'legacy-memory');
    const observation = (type: string) => ({ type, title: type, subtitle: null, narrative: 'Saved evidence', facts: [], concepts: [], files_read: [], files_modified: [] });
    const oldId = store.storeObservation('legacy-memory', 'project', observation('discovery'), 1, 0).id;
    store.close(); store = undefined;
    const raw = new Database(path);
    try {
      const ddl = (raw.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='observations'").get() as { sql: string }).sql;
      const dependents = raw.query("SELECT sql FROM sqlite_master WHERE tbl_name='observations' AND type IN ('index','trigger') AND sql IS NOT NULL").all() as { sql: string }[];
      raw.run('CREATE TEMP TABLE original_observations AS SELECT * FROM observations');
      raw.run('DROP TABLE observations');
      raw.run(ddl.replace('type TEXT NOT NULL', "type TEXT NOT NULL CHECK(type IN ('decision','bugfix','feature','refactor','discovery','change'))"));
      raw.run('INSERT INTO observations SELECT * FROM original_observations');
      for (const dependent of dependents) raw.run(dependent.sql);
      raw.run('DELETE FROM schema_versions WHERE version >= 73');
      raw.run('PRAGMA user_version = 72');

    } finally { raw.close(); }
    store = new SessionStore(path);
    for (const type of ['security_alert', 'security_note', 'sensitive']) {
      expect(() => store!.storeObservation('legacy-memory', 'project', observation(type), 2, 0)).not.toThrow();
    }
    expect(store.db.query('SELECT title FROM observations WHERE id = ?').get(oldId)).toEqual({ title: 'discovery' });
    expect(store.db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_observations_type'").get()).toBeTruthy();
    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { store?.close(); removeTree(directory, tmpdir()); }
});
