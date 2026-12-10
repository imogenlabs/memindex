// SPDX-License-Identifier: Apache-2.0
import { expect, test } from 'bun:test';
import express from 'express';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';

for (const contentType of [undefined, 'application/json']) {
  test(`registered semantic endpoint recalls query-string context without a body (${contentType ?? 'no content type'})`, async () => {
    const app = express();
    app.use(express.json());
    new SearchRoutes({ search: async () => ({ observations: [
      { id: 1, title: 'Query memory', narrative: 'Remember this detail' },
    ] }) } as any).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    const url = `http://127.0.0.1:${port}/api/context/semantic?q=Find%20the%20remembered%20detail%20from%20this%20project`;
    try {
      const response = await fetch(url, { method: 'POST', headers: contentType ? { 'Content-Type': contentType } : {} });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ count: 1, context: expect.stringContaining('Remember this detail') });
      const malformed = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' });
      expect(malformed.status).toBe(400);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}
