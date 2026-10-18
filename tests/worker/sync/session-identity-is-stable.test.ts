// A session keeps its memory identity across provider turns; deliberate changes cascade to its memories.

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const ISO = '2026-09-11T00:00:00.000Z';
const EPOCH = 1757548800000;

function storedId(db: Database): string | null {
  return (db.prepare('SELECT memory_session_id AS id FROM sdk_sessions WHERE id = 1').get() as { id: string | null }).id;
}

function addObservation(db: Database, memorySessionId: string): void {
  db.prepare(`
    INSERT INTO observations (memory_session_id, project, text, type, created_at, created_at_epoch)
    VALUES (?, 'proj-x', 'a memory', 'discovery', ?, ?)
  `).run(memorySessionId, ISO, EPOCH);
}

describe('a session keeps the identity it was given', () => {
  let db: Database;
  let store: SessionStore;

  beforeEach(() => {
    db = new Database(':memory:');
    store = new SessionStore(db);
    db.prepare(`
      INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, platform_source, started_at, started_at_epoch, status)
      VALUES ('sess-1', NULL, 'proj-x', 'claude', ?, ?, 'active')
    `).run(ISO, EPOCH);
    for (let n = 1; n <= 4; n++) {
      db.prepare(`
        INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, synced_at)
        VALUES (1, 'sess-1', ?, ?, ?, ?, 111)
      `).run(n, `prompt ${n}`, ISO, EPOCH);
    }
  });

  afterEach(() => db.close());

  it('registers an id that is missing', () => {
    store.ensureMemorySessionIdRegistered(1, 'msid-A');

    expect(storedId(db)).toBe('msid-A');
  });

  it('re-registering the same id is free', () => {
    store.ensureMemorySessionIdRegistered(1, 'msid-A');

    for (let i = 0; i < 10; i++) store.ensureMemorySessionIdRegistered(1, 'msid-A');

    expect(storedId(db)).toBe('msid-A');
  });

  it('refuses to re-register a session that already has an identity', () => {
    store.ensureMemorySessionIdRegistered(1, 'msid-A');
    addObservation(db, 'msid-A');

    for (let turn = 0; turn < 10; turn++) {
      store.ensureMemorySessionIdRegistered(1, `msid-turn-${turn}`);
    }

    expect(storedId(db)).toBe('msid-A');
    // And the memory still hangs off the identity it was written under.
    const observed = (db.prepare('SELECT memory_session_id AS id FROM observations').get() as { id: string }).id;
    expect(observed).toBe('msid-A');
  });

  it('a deliberate identity change cascades to observations', () => {
    store.ensureMemorySessionIdRegistered(1, 'msid-A');
    addObservation(db, 'msid-A');

    store.updateMemorySessionId(1, 'msid-B');

    expect(storedId(db)).toBe('msid-B');
    // ON UPDATE CASCADE carried the change into the memory too.
    const observed = (db.prepare('SELECT memory_session_id AS id FROM observations').get() as { id: string }).id;
    expect(observed).toBe('msid-B');
  });

  it('a session with no prompts still registers', () => {
    db.prepare('DELETE FROM user_prompts').run();

    store.ensureMemorySessionIdRegistered(1, 'msid-A');

    expect(storedId(db)).toBe('msid-A');
  });
});
