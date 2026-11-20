// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, spyOn } from 'bun:test';
import { viewerDatabaseUrl, viewerFixture } from './viewer-test-fixture.js';

const STREAM_KEEPALIVE_MS = 15_000;

describe('server viewer read endpoints', () => {
  if (!viewerDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  const f = viewerFixture();

  it('requires read scope for every viewer endpoint', async () => {
    await f.start();
    for (const path of ['/api/projects', '/api/observations', '/api/summaries', '/api/sessions',
      '/api/processing-status', '/api/prompts', '/api/settings', '/api/backup/status', '/api/logs', '/stream']) {
      expect((await f.get(path, null)).status).toBe(401);
      expect((await f.get(path, f.writeOnlyKey)).status).toBe(403);
    }
  });

  it('maps observations and summaries to viewer shapes without exposing another team', async () => {
    await f.start();
    const response = await f.get('/api/observations');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.hasMore).toBe(false);
    expect(body.items.map((item: { text: string }) => item.text).sort()).toEqual(['A manual note.', 'Fixed login redirect loop.']);
    expect(body.items.find((item: { type: string }) => item.type === 'bugfix')).toMatchObject({
      project: 'repo-a', platform_source: 'codex', content_session_id: 'content-session-1',
      title: 'Login redirect fixed', narrative: 'The callback dropped the return URL.',
      facts: JSON.stringify(['return URL was dropped']), files_modified: JSON.stringify(['/repo-a/src/auth.ts']),
      created_at_epoch: expect.any(Number),
    });
    const summaries = await (await f.get('/api/summaries')).json();
    expect(summaries.items).toEqual([expect.objectContaining({
      project: 'repo-a', request: 'Fix login', completed: 'Redirect fixed', next_steps: 'Add a test',
    })]);
  });

  it('restricts project keys and respects label, platform and session filters', async () => {
    await f.start();
    for (const path of ['/api/observations', '/api/observations?project=repo-a',
      '/api/observations?contentSessionId=content-session-1&platformSource=codex']) {
      const body = await (await f.get(path, f.projectKey)).json();
      expect(body.items).toHaveLength(1);
      expect(body.items[0].text).toBe('Fixed login redirect loop.');
    }
    const other = await (await f.get('/api/observations?project=other-project', f.projectKey)).json();
    expect(other.items).toEqual([]);
    const first = await (await f.get('/api/observations?limit=1')).json();
    const next = await (await f.get('/api/observations?limit=1&offset=1')).json();
    expect(first.items).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    expect(next.items).toHaveLength(1);
    expect(next.hasMore).toBe(false);
  });

  it('serves scoped catalogs, sessions, processing state and unavailable panels', async () => {
    await f.start();
    const sessions = await (await f.get('/api/sessions')).json();
    expect(sessions.sessions).toEqual([expect.objectContaining({
      content_session_id: 'content-session-1', project: 'repo-a', platform_source: 'codex',
      custom_title: 'Fix the login redirect', item_count: 2,
    })]);
    const catalog = await (await f.get('/api/projects')).json();
    expect(catalog.projects.sort()).toEqual(['other-project', 'repo-a']);
    expect(catalog.projectsBySource.codex).toEqual(['repo-a']);
    expect(catalog.projectsBySource.claude).toEqual(['other-project']);
    expect(await (await f.get('/api/processing-status')).json()).toEqual({ isProcessing: false, queueDepth: 0 });
    expect(await (await f.get('/api/prompts')).json()).toEqual({ items: [], hasMore: false });
    expect(await (await f.get('/api/settings')).json()).toEqual({});
    expect(await (await f.get('/api/backup/status')).json()).toEqual({ configured: false });
  });

  it('refuses an unbound local-dev bypass and scopes a bound bypass to its team', async () => {
    await f.start({ authMode: 'local-dev', allowLocalDevBypass: true });
    expect((await f.get('/api/observations', null)).status).toBe(403);
    expect((await f.get('/api/projects', null)).status).toBe(403);
    await f.server!.close();
    f.server = null;
    await f.start({ authMode: 'local-dev', allowLocalDevBypass: true, localDevTeamId: f.teamId });
    const body = await (await f.get('/api/observations', null)).json();
    expect(body.items).toHaveLength(2);
    expect(JSON.stringify(body)).not.toContain('Foreign secret');
  });

  it('does not expose or clear shared server logs', async () => {
    await f.start();
    expect((await f.get('/api/logs')).status).toBe(404);
    expect((await fetch(`${f.baseUrl}/api/logs/clear`, { method: 'POST' })).status).toBe(401);
    const clear = await fetch(`${f.baseUrl}/api/logs/clear`, {
      method: 'POST', headers: { Authorization: `Bearer ${f.teamKey}` },
    });
    expect(clear.status).toBe(404);
    expect((await clear.json()).success).toBeUndefined();
  });

  it('opens a scoped stream and releases keepalive resources on disconnect', async () => {
    await f.start();
    const controller = new AbortController();
    const interval = spyOn(globalThis, 'setInterval');
    const clear = spyOn(globalThis, 'clearInterval');
    try {
      const response = await fetch(`${f.baseUrl}/stream`, {
        headers: { Authorization: `Bearer ${f.projectKey}` }, signal: controller.signal,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const reader = response.body!.getReader();
      let text = '';
      while (!text.includes('processing_status')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value);
      }
      const events = text.split('\n\n').filter(row => row.startsWith('data: ')).map(row => JSON.parse(row.slice(6)));
      expect(events[0]).toMatchObject({ type: 'initial_load', projects: ['repo-a'] });
      expect(events[1]).toEqual({ type: 'processing_status', isProcessing: false, queueDepth: 0 });
      controller.abort();
      const deadline = Date.now() + 2000;
      const allCleared = () => interval.mock.calls.every((call, i) => call[1] !== STREAM_KEEPALIVE_MS
        || clear.mock.calls.some(entry => entry[0] === interval.mock.results[i]?.value));
      while (!allCleared() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      expect(allCleared()).toBe(true);
    } finally {
      controller.abort();
      interval.mockRestore();
      clear.mockRestore();
    }
  });
});
