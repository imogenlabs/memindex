
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import express from 'express';
import http from 'http';
import { createCorsMiddleware, createMiddleware } from '../../../src/services/worker/http/middleware.js';

interface CorsAnswer {
  status: number;
  allowOrigin: string | null;
  sent?: string;
}

async function askWithOrigin(origin: string | undefined, method = 'GET'): Promise<CorsAnswer> {
  const app = express();
  app.use(createCorsMiddleware());
  app.all('/api/export', (_req, res) => { res.json({ every: 'note' }); });
  const server = await new Promise<http.Server>(resolve => {
    const started = app.listen(0, '127.0.0.1', () => resolve(started));
  });
  try {
    const { port } = server.address() as { port: number };
    const sent = origin?.replace('<port>', String(port));
    const response = await fetch(`http://127.0.0.1:${port}/api/export`, {
      method,
      headers: sent === undefined ? {} : { Origin: sent },
    });
    const answer: CorsAnswer = { status: response.status, allowOrigin: response.headers.get('access-control-allow-origin') };
    return sent === undefined || answer.status === 403 ? answer : { ...answer, sent };
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe('CORS Restriction', () => {
  describe('allowed origins', () => {
    it('allows requests without Origin header (hooks, curl, CLI)', async () => {
      expect((await askWithOrigin(undefined)).status).toBe(200);
    });

    it("allows the worker's own page, by either loopback name", async () => {
      for (const origin of ['http://127.0.0.1:<port>', 'http://localhost:<port>']) {
        const answer = await askWithOrigin(origin);
        expect(answer.status).toBe(200);
        expect(answer.allowOrigin).toBe(answer.sent!);
      }
    });
  });

  describe('blocked origins', () => {
    it('blocks a page served from any other local port, so it cannot read memory', async () => {
      for (const origin of ['http://localhost:3000', 'http://127.0.0.1:8080', 'http://localhost:5173']) {
        expect(await askWithOrigin(origin)).toEqual({ status: 403, allowOrigin: null });
      }
    });

    it('blocks external domains', async () => {
      for (const origin of ['http://evil.com', 'https://attacker.io', 'http://malicious-site.net:8080']) {
        expect(await askWithOrigin(origin)).toEqual({ status: 403, allowOrigin: null });
      }
    });

    it('blocks localhost-like domains (subdomain attacks)', async () => {
      for (const origin of ['http://localhost.evil.com', 'http://localhost.attacker.io:8080']) {
        expect(await askWithOrigin(origin)).toEqual({ status: 403, allowOrigin: null });
      }
    });

    it('blocks file:// and null origins', async () => {
      for (const origin of ['file://', 'null']) {
        expect(await askWithOrigin(origin)).toEqual({ status: 403, allowOrigin: null });
      }
    });
  });

  describe('preflight CORS headers (#1029)', () => {
    let app: express.Application;
    let server: http.Server;
    let testPort: number;

    beforeEach(async () => {
      app = express();
      createMiddleware().forEach(middleware => app.use(middleware));
      app.use(createCorsMiddleware());

      app.all('/api/settings', (_req, res) => {
        res.json({ ok: true });
      });

      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server = app.listen(0, '127.0.0.1', () => {
          server.removeListener('error', onError);
          const address = server.address();
          if (!address || typeof address === 'string') {
            reject(new Error('Test server did not expose an assigned port'));
            return;
          }
          testPort = address.port;
          resolve();
        });
        server.once('error', onError);
      });
    });

    afterEach(async () => {
      if (server?.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close(err => err ? reject(err) : resolve());
        });
      }
    });

    it('preflight response includes PUT in allowed methods', async () => {
      const response = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
        method: 'OPTIONS',
        headers: {
          'Origin': `http://localhost:${testPort}`,
          'Access-Control-Request-Method': 'PUT',
        },
      });

      expect([200, 204]).toContain(response.status);
      const allowedMethods = response.headers.get('access-control-allow-methods');
      expect(allowedMethods).toContain('PUT');
    });

    it('preflight response includes PATCH in allowed methods', async () => {
      const response = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
        method: 'OPTIONS',
        headers: {
          'Origin': `http://localhost:${testPort}`,
          'Access-Control-Request-Method': 'PATCH',
        },
      });

      expect([200, 204]).toContain(response.status);
      const allowedMethods = response.headers.get('access-control-allow-methods');
      expect(allowedMethods).toContain('PATCH');
    });

    it('preflight response includes DELETE in allowed methods', async () => {
      const response = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
        method: 'OPTIONS',
        headers: {
          'Origin': `http://localhost:${testPort}`,
          'Access-Control-Request-Method': 'DELETE',
        },
      });

      expect([200, 204]).toContain(response.status);
      const allowedMethods = response.headers.get('access-control-allow-methods');
      expect(allowedMethods).toContain('DELETE');
    });

    it('preflight response includes Content-Type in allowed headers', async () => {
      const response = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
        method: 'OPTIONS',
        headers: {
          'Origin': `http://localhost:${testPort}`,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type',
        },
      });

      expect([200, 204]).toContain(response.status);
      const allowedHeaders = response.headers.get('access-control-allow-headers');
      expect(allowedHeaders).toContain('Content-Type');
    });

    it('preflight response includes Authorization in allowed headers', async () => {
      const response = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
        method: 'OPTIONS',
        headers: {
          'Origin': `http://localhost:${testPort}`,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization',
        },
      });

      expect([200, 204]).toContain(response.status);
      const allowedHeaders = response.headers.get('access-control-allow-headers');
      expect(allowedHeaders).toContain('Authorization');
    });

    it('preflight from localhost includes allow-origin header', async () => {
      const response = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
        method: 'OPTIONS',
        headers: {
          'Origin': `http://localhost:${testPort}`,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type',
        },
      });

      expect([200, 204]).toContain(response.status);
      const origin = response.headers.get('access-control-allow-origin');
      expect(origin).toBe(`http://localhost:${testPort}`);
    });

    it('preflight from external origin omits allow-origin header', async () => {
      const response = await fetch(`http://127.0.0.1:${testPort}/api/settings`, {
        method: 'OPTIONS',
        headers: {
          'Origin': 'http://evil.com',
          'Access-Control-Request-Method': 'POST',
        },
      });

      const origin = response.headers.get('access-control-allow-origin');
      expect(origin).toBeNull();
    });
  });
});
