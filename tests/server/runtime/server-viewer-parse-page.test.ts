// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { viewerDatabaseUrl, viewerFixture } from './viewer-test-fixture.js';

describe('server viewer pagination bounds', () => {
  if (!viewerDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  const f = viewerFixture();

  it('rejects malformed pagination and offsets beyond the shared cap', async () => {
    await f.start();
    for (const route of ['observations', 'summaries', 'sessions']) {
      for (const query of ['offset=10001', 'offset=-1', 'offset=0.5', 'offset=9007199254740992', 'limit=101', 'limit=0']) {
        const response = await f.get(`/api/${route}?${query}`);
        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe('BadRequest');
      }
      expect((await f.get(`/api/${route}?offset=10000&limit=100`)).status).toBe(200);
    }
  });

  it('ends each feed at its last allowed page instead of sending an unreachable next offset', async () => {
    const fakePool = new Proxy(f.pool, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property !== 'query') return typeof value === 'function' ? value.bind(target) : value;
        return (sql: string, ...args: unknown[]) => {
          if (!sql.includes(' OFFSET ')) return value.call(target, sql, ...args);
          return Promise.resolve({ rows: Array.from({ length: 3 }, (_, i) => ({
            id: `row-${i}`, server_session_id: null, content_session_id: null,
            project: 'project', platform_source: 'claude', kind: 'manual', content: 'note',
            metadata: {}, created_at: new Date(), item_count: '0', custom_title: null,
          })) });
        };
      },
    });
    await f.start({}, fakePool);
    for (const route of ['observations', 'summaries', 'sessions']) {
      const body = await (await f.get(`/api/${route}?offset=10000&limit=2`)).json();
      expect(body).toMatchObject({ hasMore: false, offsetCapReached: true, maxOffset: 10000 });
      expect(body.items ?? body.sessions).toHaveLength(2);
    }
  });
});
