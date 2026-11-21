// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { viewerDatabaseUrl, viewerFixture } from './viewer-test-fixture.js';

describe('server viewer sessionless event platforms', () => {
  if (!viewerDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  const f = viewerFixture();

  it('retains captured event platforms in feeds, filters and the project catalog', async () => {
    const event = await f.storage.agentEvents.create({
      projectId: f.otherProjectId, teamId: f.teamId, sourceAdapter: 'api',
      eventType: 'tool_use', platformSource: 'cursor', payload: {}, occurredAt: new Date(),
    });
    for (const kind of ['discovery', 'summary']) {
      const note = await f.storage.observations.create({
        projectId: f.otherProjectId, teamId: f.teamId, kind, content: `Cursor ${kind}`,
      });
      await f.storage.observationSources.addSource({
        observationId: note.id, projectId: f.otherProjectId, teamId: f.teamId,
        agentEventId: event.id, sourceType: 'agent_event', sourceId: event.id,
      });
    }
    await f.start();
    for (const route of ['observations', 'summaries']) {
      const body = await (await f.get(`/api/${route}?platformSource=cursor`)).json();
      expect(body.items).toHaveLength(1);
      expect(body.items[0].platform_source).toBe('cursor');
    }
    const catalog = await (await f.get('/api/projects')).json();
    expect(catalog.projectsBySource.cursor).toEqual(['other-project']);
    const scoped = await (await f.get('/api/observations?platformSource=cursor', f.projectKey)).json();
    expect(scoped.items).toEqual([]);
  });
});
