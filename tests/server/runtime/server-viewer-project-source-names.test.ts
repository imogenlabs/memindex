// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { viewerDatabaseUrl, viewerFixture } from './viewer-test-fixture.js';

describe('server viewer prototype-named project sources', () => {
  if (!viewerDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  const f = viewerFixture();

  it('returns project catalogs for valid platform names that match object properties', async () => {
    for (const platformSource of ['__proto__', 'constructor', 'toString']) {
      await f.storage.sessions.create({
        projectId: f.projectId, teamId: f.teamId, contentSessionId: `session-${platformSource}`,
        platformSource, metadata: { project: `repo-${platformSource}` },
      });
    }
    await f.start();
    const response = await f.get('/api/projects');
    expect(response.status).toBe(200);
    const body = await response.json();
    for (const source of ['__proto__', 'constructor', 'tostring']) {
      expect(Object.hasOwn(body.projectsBySource, source)).toBe(true);
      expect(body.projectsBySource[source]).toHaveLength(1);
    }
  });
});
