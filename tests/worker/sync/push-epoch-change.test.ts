import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { CloudSync } from '../../../src/services/sync/CloudSync.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

test('keeps a push pending when the hub epoch changes while it is in flight', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'sync-push-epoch-'));
  const store = new SessionStore(':memory:');
  const session = store.createSDKSession('epoch-content', 'epoch-project', 'test');
  store.ensureMemorySessionIdRegistered(session, 'epoch-memory');
  const id = store.storeObservation('epoch-memory', 'epoch-project', {
    type: 'discovery', title: 'Epoch race', subtitle: null, narrative: 'Keep pending',
    facts: [], concepts: [], files_read: [], files_modified: [],
  }, 1, 0).id;
  store.db.query("INSERT OR REPLACE INTO sync_state (k,v) VALUES ('epoch','1')").run();
  let requests = 0;
  const sync = new CloudSync(store.db, { MEMINDEX_CLOUD_SYNC_TOKEN: 'fixture', MEMINDEX_CLOUD_SYNC_USER_ID: 'user',
    MEMINDEX_CLOUD_SYNC_DEVICE_ID: 'device-fixture', MEMINDEX_CLOUD_SYNC_HUB_URL: 'https://hub.example',
  }, { settingsPath: join(directory, 'settings.json'), fetchImpl: (async (_url, options) => {
    requests++;
    const request = JSON.parse(String(options?.body));
    store.db.query("UPDATE sync_state SET v='2' WHERE k='epoch'").run();
    return Response.json({ protocol_version: 2, head_seq: String(request.ops.length), projected_seq: String(request.ops.length), acked: request.ops.map((op: any, index: number) => {
      const envelope = JSON.parse(op.body);
      return { id: envelope.id, kind: envelope.kind, origin_local_id: envelope.origin_local_id,
        entity_rev: envelope.entity_rev, operation_sha256: op.operation_sha256, seq: String(index + 1) };
    }) });
  }) as typeof fetch });
  try {
    await sync.flush();
    expect(sync.status().lastError).toContain('history changed');
    expect(requests).toBe(1);
    expect(store.db.query('SELECT synced_at FROM observations WHERE id=?').get(id)).toEqual({ synced_at: null });
    expect((store.db.query('SELECT COUNT(*) AS n FROM sync_content_outbox').get() as { n: number }).n).toBeGreaterThan(0);
  } finally { sync.stop(); store.close(); removeTree(directory, tmpdir()); }
});
