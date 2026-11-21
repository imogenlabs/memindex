import { afterEach, beforeEach, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { mergeSnapshotProjection } from '../../../src/services/sync/SnapshotSyncRecovery.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { SyncClient } from '../../../src/services/sync/SyncClient.js';
import { buildContentOperation } from '../../../src/services/sync/CanonicalContent.js';

let snapshot: SessionStore;
let projection: SessionStore;
const device = 'snapshot-device';

beforeEach(() => {
  snapshot = new SessionStore(':memory:');
  projection = new SessionStore(':memory:');
  projection.db.exec('CREATE TABLE recovered_mutations (op_uuid TEXT PRIMARY KEY, rev TEXT NOT NULL)');
});
afterEach(() => { snapshot.close(); projection.close(); });

function seed(store: SessionStore, content: string, memory: string, platform = 'claude') {
  const db = store.db;
  db.query(`INSERT INTO sdk_sessions
    (content_session_id, memory_session_id, platform_source, project, started_at, started_at_epoch, status)
    VALUES (?, ?, ?, 'project', '2026-01-01', 1, 'completed')`).run(content, memory, platform);
  const session = db.query('SELECT id FROM sdk_sessions WHERE memory_session_id = ?').get(memory) as { id: number };
  db.query(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
    VALUES (?, 'project', 'discovery', ?, '2026-01-01', 1)`).run(memory, memory);
  const observation = db.query('SELECT id FROM observations WHERE memory_session_id = ?').get(memory) as { id: number };
  db.query(`INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
    VALUES (?, 'project', ?, '2026-01-01', 1)`).run(memory, memory);
  db.query(`INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
    VALUES (?, ?, 1, ?, '2026-01-01', 1)`).run(session.id, content, memory);
  db.query(`INSERT INTO tool_uses (tool_use_id, content_session_id, memory_session_id, session_db_id, platform_source, project,
    tool_name, tool_input, created_at, created_at_epoch) VALUES ('tool', ?, ?, ?, ?, 'project', 'Read', 'private input', '2026-01-01', 1)`)
    .run(content, memory, session.id, platform);
  db.query('INSERT INTO committed_observation_tool_uses VALUES (?, ?, ?, 1)').run(platform, content, 'tool');
  return observation.id;
}

function tombstone(store: SessionStore, content: string, memory: string | null, platform = 'claude') {
  store.db.query('INSERT INTO deleted_sessions VALUES (?, ?, ?, ?, 2, ?)').run(content, platform, memory, 'project', 'user');
}
function merge() {
  snapshot.db.transaction(() => mergeSnapshotProjection(snapshot.db, projection.db, device, '1', '9'))();
}

it('reconciles projected session deletions before advancing the snapshot cursor and keeps them deleted on pull', async () => {
  const removedId = seed(snapshot, 'shared-content', 'deleted-memory');
  const retainedId = seed(snapshot, 'shared-content', 'retained-memory', 'codex');
  snapshot.createSDKSession('empty-content', 'project', 'empty session');
  tombstone(projection, 'empty-content', null);
  tombstone(projection, 'shared-content', 'deleted-memory');
  tombstone(projection, 'unseen-content', 'unseen-memory');
  tombstone(snapshot, 'pending-local-delete', 'pending-local-memory');
  for (const id of [removedId, retainedId]) {
    const op = buildContentOperation({ kind: 'observation', originDeviceId: device, originLocalId: String(id), entityRev: '1', payload: {
      memory_session_id: id === removedId ? 'deleted-memory' : 'retained-memory', project: 'project', type: 'discovery',
      title: 'pending bytes', created_at: '2026-01-01', created_at_epoch: '1',
    } });
    snapshot.db.query(`INSERT INTO sync_content_outbox
      (entity_id, kind, origin_local_id, entity_rev, body, operation_sha256, deleted, created_at_epoch)
      VALUES (?, 'observation', ?, '1', ?, ?, 0, 1)`)
      .run(JSON.parse(op.body).id, String(id), op.body, op.operation_sha256);
  }

  const queuedDeletion = buildContentOperation({ kind: 'observation', originDeviceId: device, originLocalId: String(removedId),
    entityRev: '2', payload: null, deleted: true, deletedAt: '2026-01-02T00:00:00.000Z' });
  snapshot.db.query(`INSERT INTO sync_content_outbox
    (entity_id, kind, origin_local_id, entity_rev, body, operation_sha256, deleted, created_at_epoch)
    VALUES (?, 'observation', ?, '2', ?, ?, 1, 2)`)
    .run(JSON.parse(queuedDeletion.body).id, String(removedId), queuedDeletion.body, queuedDeletion.operation_sha256);

  merge();

  expect(snapshot.db.query('SELECT memory_session_id FROM sdk_sessions').all()).toEqual([{ memory_session_id: 'retained-memory' }]);
  for (const table of ['observations', 'session_summaries']) {
    expect(snapshot.db.query(`SELECT memory_session_id FROM ${table}`).all()).toEqual([{ memory_session_id: 'retained-memory' }]);
  }
  expect(snapshot.db.query('SELECT prompt_text FROM user_prompts').all()).toEqual([{ prompt_text: 'retained-memory' }]);
  expect(snapshot.db.query('SELECT platform_source FROM tool_uses').all()).toEqual([{ platform_source: 'codex' }]);
  expect(snapshot.db.query('SELECT platform_source FROM committed_observation_tool_uses').all()).toEqual([{ platform_source: 'codex' }]);
  expect(snapshot.db.query('SELECT origin_local_id, deleted FROM sync_content_outbox ORDER BY deleted').all()).toEqual([
    { origin_local_id: String(retainedId), deleted: 0 }, { origin_local_id: String(removedId), deleted: 1 },
  ]);
  expect(snapshot.db.query('SELECT content_session_id FROM deleted_sessions ORDER BY content_session_id').all()).toEqual([
    { content_session_id: 'empty-content' }, { content_session_id: 'pending-local-delete' },
    { content_session_id: 'shared-content' }, { content_session_id: 'unseen-content' },
  ]);
  expect(snapshot.createSDKSession('shared-content', 'project', 'replay')).toBe(0);
  expect(snapshot.createSDKSession('unseen-content', 'project', 'replay')).toBe(0);
  expect(snapshot.db.query("SELECT v FROM sync_state WHERE k = 'cursor'").get()).toEqual({ v: '9' });

  const live = [
    buildContentOperation({ kind: 'observation', originDeviceId: 'peer', originLocalId: '1', entityRev: '1', payload: {
      memory_session_id: 'deleted-memory', project: 'project', type: 'discovery', title: 'stale note', created_at: '2026-01-01', created_at_epoch: '1',
    } }),
    buildContentOperation({ kind: 'summary', originDeviceId: 'peer', originLocalId: '1', entityRev: '1', payload: {
      memory_session_id: 'deleted-memory', project: 'project', request: 'stale summary', created_at: '2026-01-01', created_at_epoch: '1',
    } }),
    buildContentOperation({ kind: 'prompt', originDeviceId: 'peer', originLocalId: '1', entityRev: '1', payload: {
      memory_session_id: 'deleted-memory', content_session_id: 'shared-content', platform_source: 'claude', project: 'project',
      prompt_number: '1', prompt_text: 'stale prompt', created_at: '2026-01-01', created_at_epoch: '1',
    } }),
  ].map((op, index) => ({ ...op, seq: String(10 + index), server_ts: '1' }));
  const pull = new SyncClient(new SyncApply(snapshot.db, { deviceId: device }), {
    hubUrl: 'https://fixture.invalid', token: 'fixture-token', userId: 'fixture-user', deviceId: device, wsEnabled: false,
    fetchImpl: (async url => new URL(String(url)).searchParams.get('since') === '9'
      ? Response.json({ protocol_version: 2, epoch: '1', head_seq: '12', more: false, ops: live })
      : new Response('unexpected cursor', { status: 500 })) as typeof fetch,
  });
  try { await pull.pullOnce({ force: true }); } finally { pull.stop(); }
  expect(snapshot.db.query('SELECT memory_session_id FROM sdk_sessions').all()).toEqual([{ memory_session_id: 'retained-memory' }]);
  expect(snapshot.db.query('SELECT title FROM observations').all()).toEqual([{ title: 'retained-memory' }]);
  expect(snapshot.db.query('SELECT request FROM session_summaries').all()).toEqual([{ request: 'retained-memory' }]);
  expect(snapshot.db.query('SELECT prompt_text FROM user_prompts').all()).toEqual([{ prompt_text: 'retained-memory' }]);
  expect(snapshot.db.query("SELECT v FROM sync_state WHERE k = 'cursor'").get()).toEqual({ v: '12' });
  expect(snapshot.db.query('SELECT COUNT(*) AS n FROM sync_pull_quarantine').get()).toEqual({ n: 0 });
});

it('uses final projection tombstones without inferring deletion from missing children', () => {
  seed(snapshot, 'recreated-content', 'recreated-memory');
  // A prior deletion was explicitly cleared by recreation in the final state.
  // Its historical absence of content must not become a permanent tombstone.
  const id = projection.createSDKSession('recreated-content', 'project', 'recreated');
  projection.db.query('UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?').run('recreated-memory', id);
  merge();
  expect(snapshot.db.query('SELECT title FROM observations').all()).toEqual([{ title: 'recreated-memory' }]);
  expect(snapshot.isSessionDeleted('recreated-content', 'claude', 'recreated-memory')).toBe(false);
});

it('rolls back reconciled deletions and cursor together when a later merge step fails', () => {
  seed(snapshot, 'deleted-content', 'deleted-memory');
  tombstone(projection, 'deleted-content', 'deleted-memory');
  snapshot.db.query("INSERT INTO sync_state (k, v) VALUES ('cursor', '3')").run();
  snapshot.db.exec(`CREATE TRIGGER fail_recovery_cursor BEFORE INSERT ON sync_state
    WHEN NEW.k = 'cursor' AND NEW.v = '9' BEGIN SELECT RAISE(ABORT, 'fixture interruption'); END`);
  expect(merge).toThrow('fixture interruption');
  expect(snapshot.db.query('SELECT title FROM observations').all()).toEqual([{ title: 'deleted-memory' }]);
  expect(snapshot.isSessionDeleted('deleted-content', 'claude', 'deleted-memory')).toBe(false);
  expect(snapshot.db.query("SELECT v FROM sync_state WHERE k = 'cursor'").get()).toEqual({ v: '3' });
});

for (const selector of ['content', 'memory'] as const) {
  it(`reconciles a projected deletion matched only by ${selector} identity`, () => {
    seed(snapshot, 'snapshot-content', 'snapshot-memory');
    tombstone(projection, selector === 'content' ? 'snapshot-content' : 'cloud-content',
      selector === 'memory' ? 'snapshot-memory' : null);
    merge();
    expect(snapshot.db.query('SELECT id FROM sdk_sessions').all()).toEqual([]);
    expect(snapshot.db.query('SELECT id FROM observations').all()).toEqual([]);
    expect(snapshot.db.query('SELECT id FROM tool_uses').all()).toEqual([]);
    expect(snapshot.isSessionDeleted(null, null, 'snapshot-memory')).toBe(true);
  });
}


it('fails closed on conflicting local and projected deletion memory identities', () => {
  seed(snapshot, 'retained-content', 'retained-memory');
  tombstone(snapshot, 'deleted-content', 'local-deleted-memory');
  tombstone(projection, 'deleted-content', 'cloud-deleted-memory');
  snapshot.db.query("INSERT INTO sync_state (k, v) VALUES ('cursor', '3')").run();
  expect(merge).toThrow('conflicting session deletion identities');
  expect(snapshot.db.query('SELECT memory_session_id FROM deleted_sessions').all()).toEqual([{ memory_session_id: 'local-deleted-memory' }]);
  expect(snapshot.db.query('SELECT title FROM observations').all()).toEqual([{ title: 'retained-memory' }]);
  expect(snapshot.db.query("SELECT v FROM sync_state WHERE k = 'cursor'").get()).toEqual({ v: '3' });
});


function frozen(kind: 'observation' | 'prompt', id: number, payload: Record<string, unknown>) {
  const op = buildContentOperation({ kind, originDeviceId: device, originLocalId: String(id), entityRev: '1', payload });
  snapshot.db.query(`INSERT INTO sync_content_outbox
    (entity_id, kind, origin_local_id, entity_rev, body, operation_sha256, deleted, created_at_epoch)
    VALUES (?, ?, ?, '1', ?, ?, 0, 1)`).run(JSON.parse(op.body).id, kind, String(id), op.body, op.operation_sha256);
}

it('retires orphan prompts and rowless uploads with a proven deleted session identity', () => {
  const id = seed(snapshot, 'shared-content', 'deleted-memory');
  const prompt = snapshot.db.query('SELECT id FROM user_prompts').get() as { id: number };
  snapshot.db.query('UPDATE user_prompts SET session_db_id = NULL WHERE id = ?').run(prompt.id);
  frozen('prompt', prompt.id, { memory_session_id: 'deleted-memory', content_session_id: 'shared-content', platform_source: 'claude',
    project: 'project', prompt_number: '1', prompt_text: 'deleted pending prompt', created_at: '2026-01-01', created_at_epoch: '1' });
  frozen('observation', id, { memory_session_id: 'deleted-memory', project: 'project', type: 'discovery',
    title: 'rowless pending note', created_at: '2026-01-01', created_at_epoch: '1' });
  snapshot.db.query('DELETE FROM observations WHERE id = ?').run(id);
  // Another platform's orphan shares the content id but carries its exact
  // platform in the immutable bytes; it must remain available for upload.
  snapshot.db.query(`INSERT INTO user_prompts (content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
    VALUES ('shared-content', 2, 'retained Codex prompt', '2026-01-01', 1)`).run();
  const retained = snapshot.db.query("SELECT id FROM user_prompts WHERE prompt_text = 'retained Codex prompt'").get() as { id: number };
  frozen('prompt', retained.id, { memory_session_id: 'retained-memory', content_session_id: 'shared-content', platform_source: 'codex',
    project: 'project', prompt_number: '2', prompt_text: 'retained Codex prompt', created_at: '2026-01-01', created_at_epoch: '1' });
  tombstone(projection, 'shared-content', 'deleted-memory');
  merge();
  expect(snapshot.db.query('SELECT prompt_text FROM user_prompts').all()).toEqual([{ prompt_text: 'retained Codex prompt' }]);
  expect(snapshot.db.query('SELECT kind, origin_local_id FROM sync_content_outbox').all()).toEqual([{ kind: 'prompt', origin_local_id: String(retained.id) }]);
});

it('fails closed when a matching orphan prompt has no platform identity', () => {
  seed(snapshot, 'shared-content', 'deleted-memory');
  snapshot.db.query('UPDATE user_prompts SET session_db_id = NULL').run();
  tombstone(projection, 'shared-content', 'deleted-memory');
  snapshot.db.query("INSERT INTO sync_state (k, v) VALUES ('cursor', '3')").run();
  expect(merge).toThrow('cannot resolve an orphan prompt');
  expect(snapshot.db.query('SELECT title FROM observations').all()).toEqual([{ title: 'deleted-memory' }]);
  expect(snapshot.db.query('SELECT prompt_text FROM user_prompts').all()).toEqual([{ prompt_text: 'deleted-memory' }]);
  expect(snapshot.db.query('SELECT content_session_id FROM deleted_sessions').all()).toEqual([]);
  expect(snapshot.db.query("SELECT v FROM sync_state WHERE k = 'cursor'").get()).toEqual({ v: '3' });
});

it('retires rowless uploads using the existing local deletion memory identity', () => {
  tombstone(snapshot, 'deleted-content', 'deleted-memory');
  tombstone(projection, 'deleted-content', null);
  frozen('observation', 1, { memory_session_id: 'deleted-memory', project: 'project', type: 'discovery',
    title: 'deleted rowless note', created_at: '2026-01-01', created_at_epoch: '1' });
  frozen('observation', 2, { memory_session_id: 'retained-memory', project: 'project', type: 'discovery',
    title: 'retained rowless note', created_at: '2026-01-01', created_at_epoch: '1' });
  merge();
  expect(snapshot.db.query('SELECT origin_local_id FROM sync_content_outbox').all()).toEqual([{ origin_local_id: '2' }]);
  expect(snapshot.db.query('SELECT memory_session_id FROM deleted_sessions').all()).toEqual([{ memory_session_id: 'deleted-memory' }]);
});

it('fails closed when one projected deletion resolves to two live memory identities', () => {
  seed(snapshot, 'shared-content', 'snapshot-memory');
  tombstone(projection, 'shared-content', 'cloud-memory');
  expect(merge).toThrow('conflicting session deletion identities');
  expect(snapshot.db.query('SELECT memory_session_id FROM sdk_sessions').all()).toEqual([{ memory_session_id: 'snapshot-memory' }]);
  expect(snapshot.db.query('SELECT content_session_id FROM deleted_sessions').all()).toEqual([]);
});
