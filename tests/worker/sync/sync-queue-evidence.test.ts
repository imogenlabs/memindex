import { afterEach, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readSyncQueueInventory, type SyncQueueFlags } from '../../../src/services/sync/SyncQueueEvidence.js';

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const enabled: SyncQueueFlags = { deviceId: 'local-test' };

function fixture(path = ':memory:'): Database {
  const db = new Database(path);
  cleanup.push(() => { if (db.inTransaction) db.exec('ROLLBACK'); db.close(); });
  for (const table of ['observations', 'session_summaries', 'user_prompts']) {
    db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, sync_rev TEXT NOT NULL DEFAULT '1',
      synced_at INTEGER, origin_device_id TEXT, list_name TEXT, created_at_epoch INTEGER NOT NULL,
      memory_session_id TEXT, project TEXT, merged_into_project TEXT, content_session_id TEXT, session_db_id INTEGER)`);
  }
  db.exec(`CREATE TABLE sync_content_outbox (id INTEGER PRIMARY KEY, kind TEXT, origin_local_id TEXT,
    entity_rev TEXT, body TEXT, deleted INTEGER DEFAULT 0, created_at_epoch INTEGER);
    CREATE TABLE sync_outbox (id INTEGER PRIMARY KEY, created_at_epoch INTEGER, rev TEXT DEFAULT '1', body TEXT DEFAULT '{}', canonical_body TEXT);
    CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, memory_session_id TEXT, content_session_id TEXT, project TEXT)`);
  return db;
}

function frozen(db: Database, kind: string, local: string, rev: string, at: number, deleted = 0, list?: string): void {
  db.prepare(`INSERT INTO sync_content_outbox(kind, origin_local_id, entity_rev, body, deleted, created_at_epoch)
    VALUES (?, ?, ?, ?, ?, ?)`).run(kind, local, rev, JSON.stringify({ payload: list ? { list_name: list } : null }), deleted, at);
}

it('counts distinct native revisions, frozen rows, and true queue ages without changing source rows', () => {
  const db = fixture();
  db.exec(`INSERT INTO observations(id,sync_rev,synced_at,origin_device_id,list_name,created_at_epoch) VALUES (1,'1',NULL,NULL,NULL,10), (2,'2',NULL,NULL,NULL,20),
    (3,'1',90,NULL,NULL,30), (4,'1',NULL,'remote',NULL,40);
    INSERT INTO session_summaries(id,sync_rev,synced_at,origin_device_id,list_name,created_at_epoch) VALUES (1,'1',NULL,NULL,NULL,50);
    INSERT INTO sync_outbox(id,created_at_epoch) VALUES (1,600), (2,700)`);
  frozen(db, 'observation', '1', '1', 1000);
  frozen(db, 'observation', '2', '1', 1100);
  frozen(db, 'observation', '99', '2', 1200, 1);
  const before = db.serialize();
  const inventory = readSyncQueueInventory(db, enabled);
  expect(inventory.kinds.observation).toEqual({ nativePending: 1, frozenPending: 3, eligiblePending: 4,
    heldPending: 0, heldSharedState: 0, heldUnsupportedKind: 0, heldMutation: 0, oldestMutationHeldQueuedAt: null, tombstones: 1,
    oldestQueuedAt: 1000, oldestEligibleQueuedAt: 1000, oldestNativeCreatedAt: 20 });
  expect(inventory.kinds.summary.oldestQueuedAt).toBeNull();
  expect(inventory.kinds.summary.oldestNativeCreatedAt).toBe(50);
  expect(inventory.mutations).toEqual({ pending: 2, oldestQueuedAt: 600 });
  expect(inventory.tombstones).toEqual({ pending: 1, eligiblePending: 1, oldestQueuedAt: 1200 });
  expect(db.serialize()).toEqual(before);


});

it('counts mutation-held revisions while leaving unrelated rows and frozen prerequisites eligible', () => {
  const db = fixture();
  db.exec(`INSERT INTO observations(id,sync_rev,project,created_at_epoch) VALUES
    (1,'2','new',10), (2,'1','unrelated',20);`);
  const mutation = { op: 'remap_project', where: { project: 'old' }, fields: { project: 'new' } };
  db.prepare('INSERT INTO sync_outbox(id,created_at_epoch,rev,body) VALUES (1,100,?,?)').run('2', JSON.stringify(mutation));
  frozen(db, 'observation', '3', '1', 1000);
  frozen(db, 'observation', '4', '2', 2000);
  db.prepare('UPDATE sync_content_outbox SET body = ? WHERE origin_local_id = ?').run(JSON.stringify({ payload: { project: 'old', memory_session_id: 'memory-1' } }), '3');
  db.prepare('UPDATE sync_content_outbox SET body = ? WHERE origin_local_id = ?').run(JSON.stringify({ payload: { project: 'new', memory_session_id: 'memory-1' } }), '4');
  const inventory = readSyncQueueInventory(db, enabled);
  expect(inventory.kinds.observation).toMatchObject({ nativePending: 2, frozenPending: 2, eligiblePending: 2,
    heldPending: 2, heldMutation: 2, oldestMutationHeldQueuedAt: 2000, oldestEligibleQueuedAt: 1000 });

  // A later title also affects the old bytes, but cannot hold the prerequisite
  // of the FIFO remap ahead of it: that would report a queue that cannot advance.
  db.prepare('INSERT INTO sync_outbox(id,created_at_epoch,rev,body) VALUES (2,200,?,?)').run('1', JSON.stringify({
    op: 'set_title', target: { memory_session_id: 'memory-1' }, fields: { custom_title: 'Title' },
  }));
  expect(readSyncQueueInventory(db, enabled).kinds.observation).toMatchObject({
    eligiblePending: 2, heldPending: 2, heldMutation: 2,
    oldestMutationHeldQueuedAt: 2000, oldestEligibleQueuedAt: 1000,
  });
});

