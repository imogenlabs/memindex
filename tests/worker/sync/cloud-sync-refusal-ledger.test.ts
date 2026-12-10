import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { CloudSync } from '../../../src/services/sync/CloudSync.js';
import { readSyncHealth, shouldWarnSyncHealth, SYNC_FAILING_WARN_AFTER_MS } from '../../../src/shared/sync-health.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

test('refused sync records a delayed session warning without contacting the hub', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'sync-refusal-ledger-'));
  const store = new SessionStore(':memory:');
  const healthFilePath = join(directory, 'health.json');
  let requests = 0;
  const sync = new CloudSync(store.db, {
    MEMINDEX_CLOUD_SYNC_TOKEN: 'fixture-token', MEMINDEX_CLOUD_SYNC_USER_ID: 'fixture-user',
    MEMINDEX_CLOUD_SYNC_DEVICE_ID: '11111111-1111-4111-8111-111111111111',
    MEMINDEX_CLOUD_SYNC_HUB_URL: 'http://remote.example',
  }, { healthFilePath, settingsPath: join(directory, 'settings.json'), fetchImpl: (async () => {
    requests++; return Response.json({});
  }) as typeof fetch });
  try {
    sync.start();
    sync.notify();
    await sync.flush();
    await sync.statusWithHubProbe();
    const health = readSyncHealth(healthFilePath);
    expect(health?.state).toBe('failing');
    expect(health?.failingSinceAt).toBeNumber();
    expect(shouldWarnSyncHealth(health, health!.failingSinceAt! + SYNC_FAILING_WARN_AFTER_MS)).toBe(true);
    expect(requests).toBe(0);
  } finally { sync.stop(); store.close(); removeTree(directory, tmpdir()); }
});
