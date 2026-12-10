import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { CloudSync } from '../../../src/services/sync/CloudSync.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

test('refuses an insecure hub without sending a token or disabling its queued identity', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'sync-url-policy-'));
  const store = new SessionStore(':memory:');
  let requests = 0;
  const sync = new CloudSync(store.db, {
    MEMINDEX_CLOUD_SYNC_TOKEN: 'fixture-token', MEMINDEX_CLOUD_SYNC_USER_ID: 'fixture-user',
    MEMINDEX_CLOUD_SYNC_DEVICE_ID: '11111111-1111-4111-8111-111111111111',
    MEMINDEX_CLOUD_SYNC_HUB_URL: 'http://remote.example',
  }, { settingsPath: join(directory, 'settings.json'), fetchImpl: (async () => {
    requests++; return Response.json({ epoch: '1', head_seq: '0', projected_seq: '0' });
  }) as typeof fetch });
  try {
    const status = await sync.statusWithHubProbe();
    expect(requests).toBe(0);
    expect(sync.isConfigured()).toBe(true);
    expect(status.deviceId).not.toBe('');
    expect(status.health.state).toBe('failing');
    expect(status.health.message).toContain('refused');
  } finally { sync.stop(); store.close(); removeTree(directory, tmpdir()); }
});

test('hub URL validation accepts secure and loopback URLs and rejects credential-bearing addresses', async () => {
  const { checkCloudSyncHubUrl } = await import('../../../src/shared/cloud-sync-hub-url.js');
  for (const raw of ['https://hub.example', 'http://127.0.0.1:4000', 'http://[::1]:4000', 'http://localhost:4000']) {
    expect(checkCloudSyncHubUrl(raw)).toEqual({ url: raw, refusal: null });
  }
  for (const raw of ['http://remote.example', 'ftp://hub.example', 'https://user:pass@hub.example', 'https://hub.example?token=fixture', 'https://hub.example#fragment', 'invalid']) {
    const result = checkCloudSyncHubUrl(raw);
    expect(result.url).toBe('');
    expect(result.refusal).toContain('refused');
    expect(result.refusal).not.toContain(raw);
  }
});
