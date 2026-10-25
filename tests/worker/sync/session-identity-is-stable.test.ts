import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const ISO = '2026-09-11T00:00:00.000Z';
const EPOCH = 1757548800000;

function outboxCount(db: Database): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number }).n;
}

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

  it('registers an id that is missing, and repairs each prompt once', () => {
    store.ensureMemorySessionIdRegistered(1, 'msid-A');

    expect(storedId(db)).toBe('msid-A');
    expect(outboxCount(db)).toBe(4); // the one-time repair: one op per prompt
  });

  it('re-registering the same id is free', () => {
    store.ensureMemorySessionIdRegistered(1, 'msid-A');
    const afterFirst = outboxCount(db);

    for (let i = 0; i < 10; i++) store.ensureMemorySessionIdRegistered(1, 'msid-A');

    expect(outboxCount(db)).toBe(afterFirst);
  });

  it('refuses to re-register a session that already has an identity', () => {
    // The regression. Ten turns, ten SDK session ids, the shape ClaudeProvider
    // produces. Before this change each one rewrote the session's identity and
    // re-enqueued all four prompts: 40 ops instead of 4.
    store.ensureMemorySessionIdRegistered(1, 'msid-A');
    addObservation(db, 'msid-A');
    const afterFirst = outboxCount(db);

    for (let turn = 0; turn < 10; turn++) {
      store.ensureMemorySessionIdRegistered(1, `msid-turn-${turn}`);
    }

    expect(outboxCount(db)).toBe(afterFirst);
    expect(storedId(db)).toBe('msid-A');
    const observed = (db.prepare('SELECT memory_session_id AS id FROM observations').get() as { id: string }).id;
    expect(observed).toBe('msid-A');
  });

  it('a deliberate change is still available, and shows what it costs', () => {
    // `updateMemorySessionId` is the route for a genuine re-identification, and
    // this pins the price so anything that starts calling it per turn has a
    // number to be measured against instead of a 393 MB table nobody looks at.
    store.ensureMemorySessionIdRegistered(1, 'msid-A');
    addObservation(db, 'msid-A');
    const afterFirst = outboxCount(db);

    store.updateMemorySessionId(1, 'msid-B');

    expect(storedId(db)).toBe('msid-B');
    expect(outboxCount(db)).toBe(afterFirst);
    const observed = (db.prepare('SELECT memory_session_id AS id FROM observations').get() as { id: string }).id;
    expect(observed).toBe('msid-B');
  });

  it('a session with no prompts registers without emitting anything', () => {
    db.prepare('DELETE FROM user_prompts').run();

    store.ensureMemorySessionIdRegistered(1, 'msid-A');

    expect(storedId(db)).toBe('msid-A');
    expect(outboxCount(db)).toBe(0);
  });
});
