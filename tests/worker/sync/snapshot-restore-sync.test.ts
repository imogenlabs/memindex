import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

// Run the real startup path in its own data folder. Only the external hub is
// replaced: it enforces immutable revision hashes and serves a paginated log.
const fixture = String.raw`
  import { writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { openConfiguredSqliteDatabase } from './src/services/sqlite/connection.ts';
  import { SnapshotService } from './src/services/infrastructure/SnapshotService.ts';
  import { DatabaseManager } from './src/services/worker/DatabaseManager.ts';
  import { CloudSync } from './src/services/sync/CloudSync.ts';
  import { SyncApply } from './src/services/sync/SyncApply.ts';
  import { decodeChanges, SyncClient } from './src/services/sync/SyncClient.ts';
  import { buildContentOperation } from './src/services/sync/CanonicalContent.ts';
  const dir = process.env.MEMINDEX_DATA_DIR;
  const mode = process.env.RECOVERY_MODE;
  const path = join(dir, 'memindex.db');
  const settingsPath = join(dir, 'settings.json');
  const device = 'snapshot-device';
  const tables = ['observations', 'session_summaries', 'user_prompts'];
  const log = [], accepted = new Map();
  let conflicts = 0, unavailable = false, scans = 0, injectedFailure = false, loseAck = mode === 'retry';
  const hub = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    if (unavailable) return new Response('offline', { status: 503 });
    const url = new URL(req.url);
    if (url.pathname === '/v1/sync/changes') {
      const since = Number(url.searchParams.get('since'));
      if (since === 0) scans++;
      const ops = log.slice(since, since + 2);
      let epoch = '1';
      if (!injectedFailure && mode === 'interrupted' && scans === 2 && since === 4) {
        injectedFailure = true;
        return new Response('connection lost', { status: 503 });
      }
      if (!injectedFailure && since === 2 && ['epoch-change', 'gap', 'invalid-op', 'unapplicable'].includes(mode)
          && (mode !== 'unapplicable' || scans === 2)) {
        injectedFailure = true;
        if (mode === 'epoch-change') epoch = '2';
        if (mode === 'gap') ops[0] = { ...ops[0], seq: String(since + 2) };
        if (mode === 'invalid-op') ops[0] = { ...ops[0], body: 'invalid' };
        if (mode === 'unapplicable') {
          const body = JSON.parse(ops[1].body);
          ops[1] = { ...ops[1], ...buildContentOperation({ kind: body.kind, originDeviceId: body.origin_device_id,
            originLocalId: body.origin_local_id, entityRev: body.entity_rev, payload: { ...body.payload, type: null } }) };
        }
      }
      return Response.json({ protocol_version: 2, epoch, head_seq: String(log.length), more: since + ops.length < log.length, ops });
    }
    if (url.pathname !== '/v1/sync/ops') return new Response('unexpected route', { status: 404 });
    const { ops } = await req.json();
    const acked = [];
    for (const op of ops) {
      const body = JSON.parse(op.body), key = body.id + ':' + body.entity_rev;
      if (body.origin_device_id !== req.headers.get('X-Device-Id')) return new Response('wrong owner', { status: 400 });
      const prior = accepted.get(key);
      if (prior && prior.operation_sha256 !== op.operation_sha256) {
        conflicts++;
        return new Response('revision_hash_conflict:' + body.id + ':' + body.entity_rev, { status: 409 });
      }
      let seq = prior?.seq;
      if (!prior) { seq = String(log.length + 1); const change = { ...op, seq, server_ts: String(Date.now()) }; accepted.set(key, change); log.push(change); }
      acked.push({ id: body.id, kind: body.kind, origin_local_id: body.origin_local_id, entity_rev: body.entity_rev, operation_sha256: op.operation_sha256, seq });
    }
    if (loseAck) { loseAck = false; return new Response('acknowledgment lost', { status: 503 }); }
    return Response.json({ acked, head_seq: String(log.length), projected_seq: String(log.length) });
  } });
  const settings = { MEMINDEX_CLOUD_SYNC_TOKEN: 'fixture-token', MEMINDEX_CLOUD_SYNC_USER_ID: 'fixture-user', MEMINDEX_CLOUD_SYNC_HUB_URL: hub.url.href,
    MEMINDEX_CLOUD_SYNC_DEVICE_ID: device, MEMINDEX_CHROMA_ENABLED: 'false', MEMINDEX_CLOUD_SYNC_WS: 'false' };
  writeFileSync(settingsPath, JSON.stringify(settings));
  let store = new SessionStore(path);
  function seed(label) {
    store.db.prepare("INSERT OR IGNORE INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch, status) VALUES ('local-session', 'local-memory', 'restore-project', '2026-01-01', 1, 'active')").run();
    const session = store.db.query("SELECT id FROM sdk_sessions WHERE memory_session_id = 'local-memory'").get();
    store.db.prepare("INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch) VALUES ('local-memory', 'restore-project', 'discovery', ?, '2026-01-01', 1)").run(label);
    store.db.prepare("INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch) VALUES ('local-memory', 'restore-project', ?, '2026-01-01', 1)").run(label);
    store.db.prepare("INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch) VALUES (?, 'local-session', ?, ?, '2026-01-01', 1)").run(session.id, Number(store.db.query('SELECT COUNT(*) AS n FROM user_prompts').get().n) + 1, label);
  }
  async function flush() {
    const sync = new CloudSync(store.db, settings, { settingsPath, backoffInitialMs: 100000, backoffMaxMs: 100000 });
    try { await sync.flush(); } finally { sync.stop(); }
  }
  function rows(db) {
    return tables.map((table, i) => db.query('SELECT ' + ['title', 'request', 'prompt_text'][i] + ' AS text FROM ' + table + ' ORDER BY text').all().map(row => row.text));
  }
  function quarantine(db) {
    return ['sync_dead_letter', 'sync_pull_quarantine'].map(table => db.query('SELECT COUNT(*) AS n FROM ' + table).get().n);
  }
  function identities(db) {
    return tables.map((table, i) => db.query('SELECT COALESCE(r.origin_device_id, ?) AS device, COALESCE(r.origin_local_id, CAST(r.id AS TEXT)) AS origin, r.sync_rev, '
      + (i === 2 ? 's.memory_session_id, s.project, r.prompt_text' : 'r.memory_session_id, r.project, r.' + ['title', 'request'][i])
      + ' FROM ' + table + ' r ' + (i === 2 ? 'LEFT JOIN sdk_sessions s ON s.id = r.session_db_id ' : '') + 'ORDER BY device, origin').all(device));
  }
  const manager = new DatabaseManager();
  try {
    seed('snapshot note');
    await flush();
    const snapshots = new SnapshotService({ dataDir: dir });
    const snapshot = snapshots.takeSnapshot();
    const snapshotRetries = store.db.query('SELECT COUNT(*) AS n FROM sync_content_outbox').get().n;
    await flush();
    // A peer operation arrives before this device's missing rows. Recovery
    // must reserve native IDs before allocating replica row IDs.
    const peer = buildContentOperation({ kind: 'observation', originDeviceId: 'peer-device', originLocalId: '1', entityRev: '1', payload: {
      memory_session_id: 'peer-memory', project: 'restore-project', type: 'discovery', title: 'peer note', created_at: '2026-01-01', created_at_epoch: '1'
    } });
    const peerChange = { ...peer, seq: String(log.length + 1), server_ts: String(Date.now()) };
    log.push(peerChange);
    seed('later note');
    await flush();
    seed('deleted note');
    await flush();
    const deletions = new CloudSync(store.db, settings, { settingsPath });
    try {
      for (const kind of ['observation', 'summary', 'prompt']) deletions.queueDelete(kind, '3');
      await deletions.flush();
    } finally { deletions.stop(); }
    // Revise an existing published identity after the snapshot as well.
    store.db.prepare("UPDATE observations SET title = 'revised snapshot note', sync_rev = '2', synced_at = NULL WHERE id = 1").run();
    await flush();
    store.close();
    snapshots.restore(snapshot.path);
    let blocked = false;
    try { const early = new SessionStore(path); early.close(); } catch { blocked = true; }
    let blockedCommand = false;
    try { const early = openConfiguredSqliteDatabase(path); early.close(); } catch { blockedCommand = true; }
    if (mode === 'offline') unavailable = true;
    if (mode === 'credentials') writeFileSync(settingsPath, JSON.stringify({ ...settings, MEMINDEX_CLOUD_SYNC_TOKEN: '' }));
    if (mode === 'device-change') writeFileSync(settingsPath, JSON.stringify({ ...settings, MEMINDEX_CLOUD_SYNC_DEVICE_ID: 'different-device' }));
    let firstError = null;
    try { await manager.initialize(); } catch (error) { firstError = error.message; }
    let blockedAfterFailure = false;
    if (firstError) {
      try { const early = new SessionStore(path); early.close(); } catch { blockedAfterFailure = true; }
      unavailable = false;
      writeFileSync(settingsPath, JSON.stringify(settings));
      await manager.initialize();
    }
    store = manager.getSessionStore();
    const pull = new SyncClient(new SyncApply(store.db, { deviceId: device }), {
      hubUrl: settings.MEMINDEX_CLOUD_SYNC_HUB_URL, token: 'fixture-token', userId: 'fixture-user', deviceId: device,
      wsEnabled: false,
    });
    try { await pull.pullOnce({ force: true }); } finally { pull.stop(); }
    const recovered = rows(store.db);
    const ownership = tables.map(table => store.db.query('SELECT id, origin_device_id FROM ' + table + ' WHERE origin_device_id IS NULL ORDER BY id').all());
    seed('new note');
    const newIds = tables.map(table => store.db.query('SELECT MAX(id) AS id FROM ' + table + ' WHERE origin_device_id IS NULL').get().id);
    store.db.prepare("UPDATE observations SET title = 'edited recovered note', sync_rev = '3', synced_at = NULL WHERE id = 1").run();
    store.createSDKSession('local-session', 'restore-project', 'prompt', 'Recovered session');
    await manager.getCloudSync().flush();
    const peerStore = new SessionStore(':memory:');
    try {
      const applied = new SyncApply(peerStore.db, { deviceId: 'observer-device' }).applyOps(decodeChanges(log), { epoch: '1', requireContiguous: true });
      const revisions = store.db.query('SELECT entity_rev FROM sync_entity_heads WHERE origin_device_id = ? AND kind = ? AND origin_local_id = ?').get(device, 'observation', '1');
      const title = peerStore.db.query("SELECT custom_title FROM sdk_sessions WHERE content_session_id = 'local-session'").get();
      console.log(JSON.stringify({ blocked, blockedCommand, blockedAfterFailure, firstError, recovered, ownership, newIds, revisions, title, snapshotRetries,
        local: rows(store.db), remote: rows(peerStore.db), localIdentities: identities(store.db), remoteIdentities: identities(peerStore.db),
        conflicts, quarantines: quarantine(store.db), remoteQuarantines: quarantine(peerStore.db), applied }));
    } finally { peerStore.close(); }
  } finally {
    await manager.close();
    hub.stop(true);
  }
`;

async function run(mode: string, script = fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'memindex-restore-sync-'));
  try {
    const child = Bun.spawn([process.execPath, '--eval', script], {
      cwd: join(import.meta.dir, '../../..'),
      env: { ...process.env, MEMINDEX_DATA_DIR: dir, RECOVERY_MODE: mode },
      stdout: 'pipe', stderr: 'pipe', timeout: 25000,
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    if (code !== 0) throw new Error(`Recovery fixture exited ${code}: ${stderr}`);
    return JSON.parse(stdout.trim().split('\n').at(-1)!);
  } finally {
    removeTree(dir, tmpdir());
  }
}

describe('cloud sync after snapshot restore', () => {
  for (const mode of ['online', 'retry', 'offline', 'interrupted', 'epoch-change', 'gap', 'invalid-op', 'unapplicable', 'credentials', 'device-change']) {
    it(`recovers published notes before accepting new writes (${mode})`, async () => {
      const result = await run(mode);
      expect(result.recovered).toEqual([
        ['later note', 'peer note', 'revised snapshot note'],
        ['later note', 'snapshot note'],
        ['later note', 'snapshot note'],
      ]);
      expect(result.blocked).toBe(true);
      expect(result.blockedCommand).toBe(true);
      if (mode === 'online' || mode === 'retry') expect(result.firstError).toBeNull();
      else {
        const errorText: Record<string, string> = { offline: '503', interrupted: '503', 'epoch-change': 'history changed',
          gap: 'sequence gap', 'invalid-op': 'cannot decode', unapplicable: 'could not apply', credentials: 'credentials', 'device-change': 'device identity' };
        expect(result.firstError).toContain(errorText[mode]);
        expect(result.blockedAfterFailure).toBe(true);
      }
      for (const owners of result.ownership) expect(owners).toEqual([
        { id: 1, origin_device_id: null }, { id: 2, origin_device_id: null },
      ]);
      expect(result.local).toEqual(result.remote);
      expect(result.localIdentities).toEqual(result.remoteIdentities);
      expect(result.title).toEqual({ custom_title: 'Recovered session' });
      if (mode === 'retry') expect(result.snapshotRetries).toBeGreaterThan(0);
      expect(result.newIds.every((id: number) => id > 3)).toBe(true);
      expect(result.revisions).toEqual({ entity_rev: '3' });
      expect(result.local[0]).toContain('edited recovered note');
      expect(result.local.map((texts: string[]) => texts.includes('new note'))).toEqual([true, true, true]);
      expect(result.conflicts).toBe(0);
      expect(result.quarantines).toEqual([0, 0]);
      expect(result.remoteQuarantines).toEqual([0, 0]);
    });
  }
});

const historyFixture = String.raw`
  import { writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { SnapshotService } from './src/services/infrastructure/SnapshotService.ts';
  import { DatabaseManager } from './src/services/worker/DatabaseManager.ts';
  import { SyncApply } from './src/services/sync/SyncApply.ts';
  import { CloudSync } from './src/services/sync/CloudSync.ts';
  import { DataRoutes } from './src/services/worker/http/routes/DataRoutes.ts';
  import { SyncClient } from './src/services/sync/SyncClient.ts';
  import { emitRemapProject } from './src/services/sync/remap-outbox.ts';
  import { decodeChanges } from './src/services/sync/SyncClient.ts';
  import { buildContentOperation, buildMutationOperation } from './src/services/sync/CanonicalContent.ts';
  const dir = process.env.MEMINDEX_DATA_DIR, device = 'snapshot-device';
  const mode = process.env.RECOVERY_MODE;
  let epoch = '1', log = [];
  const add = op => log.push({ ...op, seq: String(log.length + 1), server_ts: '1' });
  const hashMode = ['hash-replacement', 'hash-swap', 'deleted-target'].includes(mode);
  function note(id, project, rev, hash = hashMode ? (id === '1' ? 'hash-a' : 'hash-b') : null,
    memory = hashMode ? 'shared-memory' : 'memory-' + id) { return buildContentOperation({ kind: 'observation', originDeviceId: device, originLocalId: id, entityRev: rev,
    payload: { memory_session_id: memory, project, type: 'discovery', title: 'note ' + id,
      content_hash: hash, created_at: '2026-01-01', created_at_epoch: '1' } }); }
  add(note('1', 'source', '1'));
  add(buildMutationOperation({ originDeviceId: device, entityRev: '2', mutation: { op: 'remap_project', where: { project: 'source' }, fields: { project: 'archive' } } }));
  add(note('1', 'archive', '2'));
  add(note('2', 'source', '1'));
  const hub = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    if (new URL(req.url).pathname === '/v1/sync/changes') {
      const since = Number(new URL(req.url).searchParams.get('since'));
      return Response.json({ protocol_version: 2, epoch, head_seq: String(log.length), more: false, ops: log.slice(since) });
    }
    const { ops } = await req.json();
    const acked = ops.map(op => { add(op); const body = JSON.parse(op.body); return { id: body.id, kind: body.kind, origin_local_id: body.origin_local_id,
      entity_rev: body.entity_rev, operation_sha256: op.operation_sha256, seq: String(log.length) }; });
    return Response.json({ acked, head_seq: String(log.length), projected_seq: String(log.length) });
  } });
  const settings = { MEMINDEX_CLOUD_SYNC_TOKEN: 'test-token', MEMINDEX_CLOUD_SYNC_USER_ID: 'test-user',
    MEMINDEX_CLOUD_SYNC_HUB_URL: hub.url.href, MEMINDEX_CLOUD_SYNC_DEVICE_ID: device, MEMINDEX_CHROMA_ENABLED: 'false' };
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
  const store = new SessionStore(join(dir, 'memindex.db'));
  const seedApply = new SyncApply(store.db, { deviceId: 'observer' });
  seedApply.applyOps(decodeChanges(log), { epoch: '1', requireContiguous: true });
  if (mode === 'pending-project') {
    add(buildMutationOperation({ originDeviceId: device, entityRev: '3', mutation: { op: 'remap_project', where: { memory_session_id: 'memory-1' }, fields: { project: 'cloud-project' } } }));
    add(note('1', 'cloud-project', '3'));
    seedApply.applyOps(decodeChanges(log.slice(4)), { requireContiguous: true });
  }
  // Materialized native state after pushes, before a pull has advanced its cursor.
  store.db.exec("UPDATE observations SET origin_device_id = NULL, origin_local_id = NULL; UPDATE sync_state SET v = '0' WHERE k = 'cursor'");
  if (mode === 'pending-project') {
    store.db.transaction(() => {
      emitRemapProject(store.db, { memory_session_id: 'memory-1' }, { project: 'pending-project' });
      store.db.exec("UPDATE sdk_sessions SET project = 'pending-project' WHERE memory_session_id = 'memory-1'");
    })();
  }
  const pendingRemaps = {
    'pending-project-wide': [{ project: 'source' }, { project: 'pending-archive' }, "project = 'source'"],
    'pending-intersection': [{ project: 'source', memory_session_id: 'memory-2', merged_into_project_is_null: true }, { project: 'pending-archive' }, "project = 'source' AND memory_session_id = 'memory-2'"],
    'pending-merged-only': [{ merged_into_project_is_null: true }, { project: 'pending-archive' }, '1 = 1'],
    'pending-merged-field': [{ project: 'source', merged_into_project_is_null: true }, { merged_into_project: 'archive' }, null],
  };
  if (pendingRemaps[mode]) {
    store.db.transaction(() => {
      const [where, fields, sessionWhere] = pendingRemaps[mode];
      emitRemapProject(store.db, where, fields);
      if (sessionWhere) store.db.exec("UPDATE sdk_sessions SET project = 'pending-archive' WHERE " + sessionWhere);
    })();
  }
  if (mode === 'pending-title') {
    add(buildMutationOperation({ originDeviceId: 'peer', entityRev: '1', mutation: { op: 'set_title', target: { content_session_id: 'memory-1', platform_source: 'claude' }, fields: { custom_title: 'Cloud title' } } }));
    store.createSDKSession('memory-1', 'archive', 'prompt', 'Pending title');
  }
  if (mode === 'parked-title') {
    store.createSDKSession('title-only', 'source', 'prompt');
    add(buildMutationOperation({ originDeviceId: 'peer', entityRev: '1', mutation: { op: 'set_title', target: { content_session_id: 'title-only', platform_source: 'claude' }, fields: { custom_title: 'Cloud title' } } }));
  }
  if (mode === 'pending-delete') {
    const deletion = new CloudSync(store.db, settings, { settingsPath: join(dir, 'settings.json') });
    try { deletion.queueDelete('observation', '2'); } finally { deletion.stop(); }
  }
  if (mode === 'deleted-target') store.db.query("INSERT INTO deleted_sessions VALUES ('deleted-content', 'claude', 'deleted-memory', 'source', 1, 'test')").run();
  const snapshots = new SnapshotService({ dataDir: dir });
  const snapshot = snapshots.takeSnapshot();
  if (mode === 'session-deleted-after-snapshot') {
    const sync = new CloudSync(store.db, settings, { settingsPath: join(dir, 'settings.json') });
    try {
      const handlers = new Map();
      const routes = new DataRoutes({}, { getSessionStore: () => store, getCloudSync: () => sync, getChromaSync: () => null },
        { getSession: () => undefined }, { broadcast: () => {} }, {}, Date.now());
      routes.setupRoutes({ get() {}, post() {}, delete(path, handler) { handlers.set(path, handler); } });
      let status = 200, response;
      handlers.get('/api/sessions/:platformSource/:contentSessionId')(
        { params: { platformSource: 'claude', contentSessionId: 'memory-2' }, query: {}, path: '/api/sessions', get() {} },
        { status(code) { status = code; return this; }, json(body) { response = body; return this; } });
      if (status !== 200 || !response?.success) throw new Error('Session deletion failed: ' + JSON.stringify(response));
      await sync.flush();
    } finally { sync.stop(); }
  }
  store.close();
  if (mode === 'hash-replacement') {
    add(buildContentOperation({ kind: 'observation', originDeviceId: device, originLocalId: '1', entityRev: '3', payload: null, deleted: true, deletedAt: '2026-01-02T00:00:00.000Z' }));
    add(note('3', 'source', '1', 'hash-a'));
  }
  if (mode === 'hash-swap') {
    add(note('1', 'archive', '3', 'hash-c'));
    add(note('2', 'source', '2', 'hash-a'));
    add(note('1', 'archive', '4', 'hash-b'));
  }
  if (mode === 'deleted-target') add(note('1', 'archive', '3', 'hash-c', 'deleted-memory'));
  if (mode === 'rebuilt-epoch') { log = []; epoch = '2'; }
  snapshots.restore(snapshot.path);
  const manager = new DatabaseManager();
  try {
    await manager.initialize();
    const db = manager.getConnection();
    if (mode === 'session-deleted-after-snapshot') {
      const pull = new SyncClient(new SyncApply(db, { deviceId: device }), {
        hubUrl: settings.MEMINDEX_CLOUD_SYNC_HUB_URL, token: 'test-token', userId: 'test-user', deviceId: device, wsEnabled: false,
      });
      try { await pull.pullOnce({ force: true }); } finally { pull.stop(); }
    }
    const recovered = db.query('SELECT id, project, sync_rev FROM observations ORDER BY id').all();
    const recoveredSessions = db.query('SELECT memory_session_id, project FROM sdk_sessions ORDER BY memory_session_id').all();
    await manager.getCloudSync().flush();
    const peer = new SessionStore(':memory:');
    try {
      new SyncApply(peer.db, { deviceId: 'observer' }).applyOps(decodeChanges(log), { epoch, requireContiguous: true });
      const session = db.query("SELECT project, custom_title FROM sdk_sessions WHERE content_session_id = ?").get(mode === 'parked-title' ? 'title-only' : 'memory-1');
      console.log(JSON.stringify({ recovered, recoveredSessions, session, local: db.query('SELECT title, project, content_hash FROM observations ORDER BY title').all(),
        remote: peer.db.query('SELECT title, project, content_hash FROM observations ORDER BY title').all() }));
    } finally { peer.close(); }
  } finally { await manager.close(); hub.stop(true); }
`;

for (const mode of ['historical-remap', 'rebuilt-epoch', 'pending-project', 'pending-title', 'pending-delete', 'parked-title', 'hash-replacement', 'hash-swap', 'deleted-target']) {
  it(`reconciles snapshot state with ${mode}`, async () => {
    const result = await run(mode, historyFixture);
    expect(result.recovered).toEqual([
      ...(mode === 'hash-replacement' ? [] : [mode === 'pending-project' ? { id: 1, project: 'pending-project', sync_rev: '4' }
        : { id: 1, project: 'archive', sync_rev: mode === 'hash-swap' ? '4' : '2' }]),
      ...(mode === 'pending-delete' ? [] : [{ id: 2, project: 'source', sync_rev: mode === 'hash-swap' ? '2' : '1' }]),
      ...(mode === 'hash-replacement' ? [{ id: 3, project: 'source', sync_rev: '1' }] : []),
    ]);
    if (mode === 'pending-project') expect(result.session.project).toBe('pending-project');
    if (mode === 'pending-title') expect(result.session.custom_title).toBe('Pending title');
    if (mode === 'parked-title') expect(result.session.custom_title).toBe('Cloud title');
    if (mode === 'hash-swap') expect(result.local.map((row: { content_hash: string }) => row.content_hash)).toEqual(['hash-b', 'hash-a']);
    if (mode === 'hash-replacement') expect(result.local.map((row: { content_hash: string }) => row.content_hash)).toEqual(['hash-b', 'hash-a']);
    if (mode === 'deleted-target') expect(result.local.map((row: { content_hash: string }) => row.content_hash)).toEqual(['hash-a', 'hash-b']);
    else expect(result.local).toEqual(result.remote);
  });
}

it('preserves pending project-wide remaps in session metadata after snapshot recovery', async () => {
  const result = await run('pending-project-wide', historyFixture);
  expect(result.recovered).toEqual([
    { id: 1, project: 'archive', sync_rev: '2' },
    { id: 2, project: 'pending-archive', sync_rev: '2' },
  ]);
  expect(result.recoveredSessions).toEqual([
    { memory_session_id: 'memory-1', project: 'pending-archive' },
    { memory_session_id: 'memory-2', project: 'pending-archive' },
  ]);
  expect(result.local).toEqual(result.remote);
});


it('intersects project and memory selectors when preserving pending session remaps', async () => {
  const result = await run('pending-intersection', historyFixture);
  expect(result.recovered).toEqual([
    { id: 1, project: 'archive', sync_rev: '2' },
    { id: 2, project: 'pending-archive', sync_rev: '2' },
  ]);
  expect(result.recoveredSessions).toEqual([
    { memory_session_id: 'memory-1', project: 'source' },
    { memory_session_id: 'memory-2', project: 'pending-archive' },
  ]);
  expect(result.local).toEqual(result.remote);
});

it('preserves pending merged-only selectors in session project metadata', async () => {
  const result = await run('pending-merged-only', historyFixture);
  expect(result.recovered).toEqual([
    { id: 1, project: 'pending-archive', sync_rev: '3' },
    { id: 2, project: 'pending-archive', sync_rev: '3' },
  ]);
  expect(result.recoveredSessions).toEqual([
    { memory_session_id: 'memory-1', project: 'pending-archive' },
    { memory_session_id: 'memory-2', project: 'pending-archive' },
  ]);
  expect(result.local).toEqual(result.remote);
});

it('keeps session projects when a pending remap changes only merged_into_project', async () => {
  const result = await run('pending-merged-field', historyFixture);
  expect(result.recovered).toEqual([
    { id: 1, project: 'archive', sync_rev: '2' },
    { id: 2, project: 'source', sync_rev: '2' },
  ]);
  expect(result.recoveredSessions).toEqual([
    { memory_session_id: 'memory-1', project: 'source' },
    { memory_session_id: 'memory-2', project: 'source' },
  ]);
  expect(result.local).toEqual(result.remote);
});


it('keeps memories deleted by a post-snapshot session deletion absent after restore and pull', async () => {
  const result = await run('session-deleted-after-snapshot', historyFixture);
  expect(result.recovered).toEqual([{ id: 1, project: 'archive', sync_rev: '2' }]);
  expect(result.local).toEqual([{ title: 'note 1', project: 'archive', content_hash: null }]);
  expect(result.local).toEqual(result.remote);
});
