// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { viewerDatabaseUrl, viewerFixture } from './viewer-test-fixture.js';

describe('server viewer manual-memory platforms', () => {
  if (!viewerDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  const f = viewerFixture();

  it('uses metadata platform only for sessionless memories', async () => {
    await f.storage.observations.create({
      projectId: f.otherProjectId, teamId: f.teamId, kind: 'manual',
      content: 'Cursor manual note', metadata: { platformSource: 'cursor' },
    });
    await f.storage.observations.create({
      projectId: f.projectId, teamId: f.teamId, serverSessionId: f.sessionId, kind: 'manual',
      content: 'Session stays authoritative', metadata: { platformSource: 'cursor' },
    });
    await f.start();
    const cursor = await (await f.get('/api/observations?platformSource=cursor')).json();
    expect(cursor.items.map((row: { text: string }) => row.text)).toEqual(['Cursor manual note']);
    const codex = await (await f.get('/api/observations?platformSource=codex')).json();
    expect(codex.items.map((row: { text: string }) => row.text)).toContain('Session stays authoritative');
    const catalog = await (await f.get('/api/projects')).json();
    expect(catalog.projectsBySource.cursor).toEqual(['other-project']);
  });
});
