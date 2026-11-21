// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { viewerDatabaseUrl, viewerFixture } from './viewer-test-fixture.js';

describe('server viewer salvaged summary content', () => {
  if (!viewerDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  const f = viewerFixture();

  it('shows salvaged bodies while keeping structured summary fields authoritative', async () => {
    for (const [content, metadata] of [
      ['Salvaged summary body', { title: 'Salvaged title', notes: '  ' }],
      ['Do not duplicate structured content', { completed: 'Actual completion' }],
    ] as const) {
      await f.storage.observations.create({
        projectId: f.projectId, teamId: f.teamId, kind: 'summary', content, metadata,
      });
    }
    await f.start();
    const body = await (await f.get('/api/summaries')).json();
    expect(body.items.find((row: { notes: string }) => row.notes === 'Salvaged summary body')).toBeDefined();
    const structured = body.items.find((row: { completed: string }) => row.completed === 'Actual completion');
    expect(structured.notes).toBeNull();
  });
});
