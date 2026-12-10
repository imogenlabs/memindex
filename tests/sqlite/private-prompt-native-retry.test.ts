import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { readSchemaWriterStamp } from '../../src/services/sqlite/connection.js';

describe('private native prompt identity storage', () => {
  it('upgrades the earlier private-anchor table and retains anchors across reopen', () => {
    const db = new Database(':memory:');
    db.run(`CREATE TABLE private_prompt_turns (
      session_db_id INTEGER NOT NULL,
      prompt_number INTEGER NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      PRIMARY KEY (session_db_id, prompt_number)
    )`);
    db.run('INSERT INTO private_prompt_turns VALUES (1, 1, 1000)');
    const store = new SessionStore(db, { syncOpsEnabled: false });
    try {
      const id = store.createSDKSession('old-layout', 'fixture', '', undefined, 'hermes');
      expect(store.getUserPrompt('old-layout', 1, id)).toBe('');
      expect(store.savePrivatePromptTurn('old-layout', id, 2000, 'private-native')).toBe(2);
      const reopened = new SessionStore(db, { syncOpsEnabled: false });
      expect(reopened.savePrivatePromptTurn('old-layout', id, 3000, 'private-native')).toBe(2);
      expect(readSchemaWriterStamp(db)).toBe(73);
      expect(db.query('SELECT COUNT(*) AS n FROM user_prompts').get()).toEqual({ n: 0 });
      expect(db.query('SELECT COUNT(*) AS n FROM private_prompt_turns').get()).toEqual({ n: 2 });
    } finally { store.close(); }
  });

  it('scopes the same private native ID to its session', () => {
    const store = new SessionStore(':memory:', { syncOpsEnabled: false });
    try {
      const first = store.createSDKSession('first', 'fixture', '', undefined, 'hermes');
      const second = store.createSDKSession('second', 'fixture', '', undefined, 'hermes');
      expect(store.savePrivatePromptTurn('first', first, 1000, 'shared-id')).toBe(1);
      store.saveUserPrompt('second', 1, 'public', second);
      expect(store.savePrivatePromptTurn('second', second, 2000, 'shared-id')).toBe(2);
      expect(store.savePrivatePromptTurn('first', first, 3000, 'shared-id')).toBe(1);
    } finally { store.close(); }
  });
});
