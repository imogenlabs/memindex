import express from 'express';
import { describe, expect, it, mock } from 'bun:test';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';

describe('/api/search/by-file ascending order', () => {
  it('renders days and rows oldest-first when orderBy=date_asc', async () => {
    const older = {
      id: 1,
      memory_session_id: 's1',
      project: 'proj',
      type: 'discovery',
      title: 'Older finding',
      subtitle: null,
      narrative: null,
      facts: null,
      concepts: null,
      files_read: '["src/a.ts"]',
      files_modified: null,
      prompt_number: 1,
      discovery_tokens: 10,
      created_at: '2026-01-01T10:00:00.000Z',
      created_at_epoch: Date.parse('2026-01-01T10:00:00.000Z'),
    };
    const newer = {
      ...older,
      id: 2,
      title: 'Newer finding',
      created_at: '2026-01-03T10:00:00.000Z',
      created_at_epoch: Date.parse('2026-01-03T10:00:00.000Z'),
    };

    const searchManager = {
      getOrchestrator: () => ({
        findByFile: mock(async () => ({ observations: [newer, older], sessions: [] })),
      }),
      getFormatter: () => ({
        formatTableHeader: () => '| ID | Title |',
        formatObservationIndex: (obs: any) => `| #${obs.id} | ${obs.title} |`,
        formatSessionIndex: () => '',
      }),
    };
    const routes = new SearchRoutes(searchManager as any);
    const app = express();
    routes.setupRoutes(app);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('no TCP address');
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/search/by-file?filePath=src/a.ts&orderBy=date_asc`);
      expect(res.status).toBe(200);
      const body = await res.json() as { content: Array<{ text: string }> };
      const text = body.content[0].text;
      expect(text.indexOf('Older finding')).toBeLessThan(text.indexOf('Newer finding'));
    } finally {
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
  });
});
