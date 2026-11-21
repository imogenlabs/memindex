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
  let conflicts = 0, unavailable = false;
  const hub = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    if (unavailable) return new Response('offline', { status: 503 });
    const url = new URL(req.url);
    if (url.pathname === '/v1/sync/changes') {
      const since = Number(url.searchParams.get('since'));
      const ops = log.slice(since, since + 2);
      return Response.json({ protocol_version: 2, epoch: '1', head_seq: String(log.length), more: since + ops.length < log.length, ops });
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
  const manager = new DatabaseManager();
  try {
    seed('snapshot note');
    await flush();
    const snapshots = new SnapshotService({ dataDir: dir });
    const snapshot = snapshots.takeSnapshot();
    // A peer operation arrives before this device's missing rows. Recovery
    // must reserve native IDs before allocating replica row IDs.
    const peer = buildContentOperation({ kind: 'observation', originDeviceId: 'peer-device', originLocalId: '1', entityRev: '1', payload: {
      memory_session_id: 'peer-memory', project: 'restore-project', type: 'discovery', title: 'peer note', created_at: '2026-01-01', created_at_epoch: '1'
    } });
    const peerChange = { ...peer, seq: String(log.length + 1), server_ts: String(Date.now()) };
    log.push(peerChange);
    seed('later note');
    await flush();
    // Revise an existing published identity after the snapshot as well.
    store.db.prepare("UPDATE observations SET title = 'revised snapshot note', sync_rev = '2', synced_at = NULL WHERE id = 1").run();
    await flush();
    store.close();
    snapshots.restore(snapshot.path);
    let blocked = false;
    try { const early = new SessionStore(path); early.close(); } catch { blocked = true; }
    if (mode === 'offline') unavailable = true;
    let firstError = null;
    try { await manager.initialize(); } catch (error) { firstError = error.message; }
    if (mode === 'offline') {
      unavailable = false;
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
    await manager.getCloudSync().flush();
    const peerStore = new SessionStore(':memory:');
    try {
      const applied = new SyncApply(peerStore.db, { deviceId: 'observer-device' }).applyOps(decodeChanges(log), { epoch: '1', requireContiguous: true });
      console.log(JSON.stringify({ blocked, firstError, recovered, ownership, local: rows(store.db), remote: rows(peerStore.db), conflicts, quarantines: quarantine(store.db), remoteQuarantines: quarantine(peerStore.db), applied }));
    } finally { peerStore.close(); }
  } finally {
    await manager.close();
    hub.stop(true);
  }
`;

async function run(mode: string) {
  const dir = mkdtempSync(join(tmpdir(), 'memindex-restore-sync-'));
  try {
    const child = Bun.spawn([process.execPath, '--eval', fixture], {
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
  for (const mode of ['online', 'offline']) {
    it(`recovers published notes before accepting new writes (${mode})`, async () => {
      const result = await run(mode);
      expect(result.recovered).toEqual([
        ['later note', 'peer note', 'revised snapshot note'],
        ['later note', 'snapshot note'],
        ['later note', 'snapshot note'],
      ]);
      expect(result.blocked).toBe(true);
      if (mode === 'offline') expect(result.firstError).toContain('503');
      else expect(result.firstError).toBeNull();
      for (const owners of result.ownership) expect(owners).toEqual([
        { id: 1, origin_device_id: null }, { id: 2, origin_device_id: null },
      ]);
      expect(result.local).toEqual(result.remote);
      expect(result.local.map((texts: string[]) => texts.includes('new note'))).toEqual([true, true, true]);
      expect(result.conflicts).toBe(0);
      expect(result.quarantines).toEqual([0, 0]);
      expect(result.remoteQuarantines).toEqual([0, 0]);
    });
  }
});
