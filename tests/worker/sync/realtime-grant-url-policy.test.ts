import { expect, test } from 'bun:test';
import { SyncClient } from '../../../src/services/sync/SyncClient.js';

for (const [url, accepted] of [
  ['ws://remote.example/realtime', false], ['wss://remote.example/realtime', true],
  ['ws://127.0.0.1:4000/realtime', true], ['ws://[::1]:4000/realtime', true],
  ['https://remote.example/realtime', false],
] as const) {
  test(`realtime grant URL policy for ${url}`, async () => {
    const client = new SyncClient({} as any, { hubUrl: 'https://hub.example', deviceId: 'fixture-device',
      fetchImpl: (async () => Response.json({ access_token: 'fixture-access', expires_at: 2000000000,
        realtime_url: url, apikey: 'fixture-key', topic: 'fixture-topic' })) as typeof fetch });
    try {
      const grant = (client as any).fetchRealtimeGrant();
      if (accepted) expect((await grant).socketUrl).toContain('apikey=fixture-key');
      else await expect(grant).rejects.toThrow('malformed');
    } finally { client.stop(); }
  });
}
