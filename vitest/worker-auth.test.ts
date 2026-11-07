import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { Server } from '../src/services/server/Server';
import { authenticatedViewerUrl, forgetVerifiedWorker, getOrCreateWorkerSecret, readWorkerSecret, recordVerifiedWorker, withWorkerAuth, WORKER_SECRET_HEADER } from '../src/shared/worker-auth';
import { clearPortCache, workerHttpRequest } from '../src/shared/worker-utils';
import { createHarnessWorkerClient } from '../src/integrations/harness-worker';
import { buildWorkerOriginPolicy } from '../src/services/worker/http/middleware';

const fixtureRoot = path.resolve('.scratch/auth-tests');
mkdirSync(fixtureRoot, { recursive: true });
const fixture = () => mkdtempSync(path.join(fixtureRoot, 'install-'));
const dataDir = fixture();
let restarts = 0;
let earlyWrites = 0;
const server = new Server({
  localWorkerDataDir: dataDir,
  originPolicy: buildWorkerOriginPolicy({
    MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_PUBLIC_URL: 'https://viewer.example:8443/memory/',
  }),
  getInitializationComplete: () => true, getMcpReady: () => true,
  onShutdown: async () => {}, onRestart: async () => { restarts++; },
  workerPath: 'test', getAiStatus: () => ({ provider: 'test', authMethod: 'test', lastInteraction: null }),
  preBodyParserRoutes: [{ setupRoutes(app) {
    app.post('/early', (_req, res) => { earlyWrites++; res.json({ written: true }); });
  } }],
});
let writes = 0;
for (const method of ['post', 'put', 'patch', 'delete'] as const) {
  server.app[method]('/write', (_req, res) => { writes++; res.json({ written: true }); });
}
server.app.get('/read', (_req, res) => res.json({ readable: true }));
server.app.get('/api/search', (_req, res) => res.json({ memories: ['private'] }));
server.app.get('/stream', (_req, res) => res.json({ memories: ['private'] }));
let base: string;
const secret = readWorkerSecret(dataDir);
const authHeaders = () => ({ [WORKER_SECRET_HEADER]: secret });
beforeAll(async () => {
  await server.listen(0, '127.0.0.1');
  const address = server.getHttpServer()!.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
  vi.stubEnv('MEMINDEX_DATA_DIR', dataDir);
  vi.stubEnv('MEMINDEX_WORKER_HOST', '127.0.0.1');
  vi.stubEnv('MEMINDEX_WORKER_PORT', String(address.port));
  vi.stubEnv('MEMINDEX_MANAGED', 'false');
  clearPortCache();
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.getHttpServer()!.close(err => err ? reject(err) : resolve()));
  vi.unstubAllEnvs();
  clearPortCache();
});

describe('local worker write boundary', () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    it(`refuses unauthenticated ${method} before the handler`, async () => {
      const before = writes;
      expect([401, 403]).toContain((await fetch(`${base}/write`, { method })).status);
      expect(writes).toBe(before);
    });
    it(`accepts authenticated ${method}`, async () => {
      const before = writes;
      const response = await fetch(`${base}/write`, { method, headers: authHeaders() });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ written: true });
      expect(writes).toBe(before + 1);
    });
  }
  it('refuses a wrong secret', async () => {
    const before = writes;
    const wrong = `${secret[0] === '0' ? '1' : '0'}${secret.slice(1)}`;
    const response = await fetch(`${base}/write`, { method: 'POST', headers: { [WORKER_SECRET_HEADER]: wrong } });
    expect(response.status).toBe(401);
    expect(writes).toBe(before);
  });
  for (const origin of ['https://foreign.example', 'http://127.0.0.1:1', 'null']) {
    it(`refuses foreign Origin ${origin} even with the secret`, async () => {
      const before = writes;
      const response = await fetch(`${base}/write`, { method: 'POST', headers: { ...authHeaders(), Origin: origin } });
      expect(response.status).toBe(403);
      expect(writes).toBe(before);
    });
  }
  it('accepts the exact viewer origin with the secret', async () => {
    const before = writes;
    expect((await fetch(`${base}/write`, { method: 'POST', headers: { ...authHeaders(), Origin: base } })).status).toBe(200);
    expect(writes).toBe(before + 1);
  });
  it('allows the secret header in a configured viewer preflight', async () => {
    const before = writes;
    const response = await fetch(`${base}/write`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://viewer.example:8443',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,x-memindex-secret',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://viewer.example:8443');
    expect(response.headers.get('Access-Control-Allow-Methods')?.split(',')).toContain('POST');
    expect(response.headers.get('Access-Control-Allow-Headers')?.toLowerCase().split(',')).toContain('x-memindex-secret');
    expect(writes).toBe(before);
  });
  for (const host of ['viewer.example:8443', '127.0.0.1']) {
    it(`accepts the configured HTTPS viewer over an HTTP proxy with Host ${host}`, async () => {
      const before = writes;
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const request = httpRequest(`${base}/write`, {
          method: 'POST', headers: { ...authHeaders(), Host: host, Origin: 'https://viewer.example:8443' },
        }, response => {
          response.resume();
          response.on('end', () => resolve(response.statusCode));
          response.on('error', reject);
        });
        request.on('error', reject);
        request.end();
      });
      expect(status).toBe(200);
      expect(writes).toBe(before + 1);
    });
  }
  for (const origin of ['http://viewer.example:8443', 'https://viewer.example', 'https://attacker.example']) {
    it(`refuses an unconfigured proxy origin ${origin} despite forwarded headers`, async () => {
      const before = writes;
      const response = await fetch(`${base}/write`, {
        method: 'POST', headers: { ...authHeaders(), Origin: origin,
          'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': new URL(origin).host },
      });
      expect(response.status).toBe(403);
      expect(writes).toBe(before);
    });
  }
  it('refuses an untrusted Host even with the secret', async () => {
    const before = writes;
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(`${base}/write`, {
        method: 'POST', headers: { ...authHeaders(), Host: 'attacker.example' }, timeout: 5000,
      }, response => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
        response.on('error', reject);
      });
      request.on('timeout', () => request.destroy(new Error('Host rejection request timed out')));
      request.on('error', reject);
      request.end();
    });
    expect(status).toBe(403);
    expect(writes).toBe(before);
  });
  it('refuses unauthenticated malformed JSON before parsing it', async () => {
    const before = writes;
    const response = await fetch(`${base}/write`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid',
    });
    expect(response.status).toBe(401);
    expect(writes).toBe(before);
  });
  it('protects routes registered before the JSON parser', async () => {
    const before = earlyWrites;
    expect([401, 403]).toContain((await fetch(`${base}/early`, { method: 'POST' })).status);
    expect(earlyWrites).toBe(before);
    expect((await fetch(`${base}/early`, { method: 'POST', headers: authHeaders() })).status).toBe(200);
    expect(earlyWrites).toBe(before + 1);
  });
  it('protects admin routes and lets authenticated requests reach their handler', async () => {
    const before = restarts;
    expect((await fetch(`${base}/api/admin/restart`, { method: 'POST' })).status).toBe(401);
    expect(restarts).toBe(before);
    expect((await fetch(`${base}/api/admin/promote`, { method: 'POST' })).status).toBe(401);
    const response = await fetch(`${base}/api/admin/promote`, { method: 'POST', headers: authHeaders() });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'not_standby' });
    expect(restarts).toBe(before);
  });
  it('keeps the hook and CLI workerHttpRequest path working', async () => {
    const before = writes;
    const response = await workerHttpRequest('/write', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'hook' }),
    });
    expect(response.status).toBe(200);
    expect(writes).toBe(before + 1);
  });
  it('keeps the native harness client path working', async () => {
    const before = writes;
    const response = await createHarnessWorkerClient().post('/write', { from: 'harness' });
    expect(response.status).toBe(200);
    expect(writes).toBe(before + 1);
  });
  it('denies by default: a route nobody listed as open needs the secret too', async () => {
    expect((await fetch(`${base}/read`)).status).toBe(401);
    expect((await fetch(`${base}/read`, { headers: authHeaders() })).status).toBe(200);
  });
});

describe('local worker read boundary', () => {
  it('refuses a read of memory without the secret', async () => {
    for (const route of ['/api/search', '/stream']) {
      const response = await fetch(`${base}${route}`);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain('private');
    }
  });
  it('allows the same read with the secret', async () => {
    for (const route of ['/api/search', '/stream']) {
      const response = await fetch(`${base}${route}`, { headers: authHeaders() });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ memories: ['private'] });
    }
  });
  it('refuses a read with a wrong secret', async () => {
    expect((await fetch(`${base}/api/search`, { headers: { [WORKER_SECRET_HEADER]: 'a'.repeat(64) } })).status).toBe(401);
  });
  it('keeps /api/health and /api/readiness open', async () => {
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    expect((await fetch(`${base}/api/readiness`)).status).toBe(200);
  });
  it('sends the secret on a read through the shared worker client, and not on a health probe', async () => {
    const response = await workerHttpRequest('/api/search');
    expect(response.status).toBe(200);
    expect((await workerHttpRequest('/api/health')).status).toBe(200);
  });
});

describe('per-install worker secret', () => {
  it('sends the secret on a read too', () => {
    const dir = fixture();
    getOrCreateWorkerSecret(dir);
    const init = withWorkerAuth({ method: 'GET', headers: { Accept: 'application/json' } }, dir);
    expect(new Headers(init.headers).get(WORKER_SECRET_HEADER)).toBe(readWorkerSecret(dir));
    expect(new Headers(init.headers).get('Accept')).toBe('application/json');
  });
  it('never creates a secret for a read', () => {
    const dir = fixture();
    const init: RequestInit = { method: 'GET' };
    expect(withWorkerAuth(init, dir)).toBe(init);
    expect(existsSync(path.join(dir, 'worker-secret'))).toBe(false);
  });
  it('lets a read go out without the header when the secret file is unusable, so a health check never mistakes it for a dead worker', () => {
    const dir = fixture();
    writeFileSync(path.join(dir, 'worker-secret'), 'invalid', { mode: 0o600 });
    const init: RequestInit = { method: 'GET' };
    expect(withWorkerAuth(init, dir)).toBe(init);
  });
  it('provisions the first write client secret before the worker starts', () => {
    const dir = fixture();
    const init = withWorkerAuth({ method: 'POST' }, dir);
    expect(new Headers(init.headers).get(WORKER_SECRET_HEADER)).toBe(readWorkerSecret(dir));
    expect(getOrCreateWorkerSecret(dir)).toBe(readWorkerSecret(dir));
    expect(init.redirect).toBe('error');
  });
  it('fails closed for a malformed existing write client secret', () => {
    const dir = fixture();
    writeFileSync(path.join(dir, 'worker-secret'), 'invalid', { mode: 0o600 });
    expect(() => withWorkerAuth({ method: 'POST' }, dir)).toThrow(/Invalid worker secret/);
  });
  it('puts a launcher secret only in the viewer URL fragment, and only for a worker that proved itself', () => {
    const dir = fixture();
    const secret = getOrCreateWorkerSecret(dir);
    const link = 'http://localhost:38777/restart?tab=settings#existing=keep';
    expect(authenticatedViewerUrl(link, dir)).toBe(link);
    recordVerifiedWorker('http://127.0.0.1:38777', dir);
    const url = new URL(authenticatedViewerUrl(link, dir));
    forgetVerifiedWorker();
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/restart');
    expect(url.search).toBe('?tab=settings');
    expect(new URLSearchParams(url.hash.slice(1)).get('worker-secret')).toBe(secret);
    expect(new URLSearchParams(url.hash.slice(1)).get('existing')).toBe('keep');
    url.hash = '';
    expect(url.toString()).not.toContain(secret);
  });
  it('creates a random owner-only secret and keeps it across starts', () => {
    const firstDir = fixture();
    const first = getOrCreateWorkerSecret(firstDir);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(path.join(firstDir, 'worker-secret'), 'utf8')).toBe(first);
    expect(getOrCreateWorkerSecret(firstDir)).toBe(first);
    expect(readWorkerSecret(firstDir)).toBe(first);
    expect(getOrCreateWorkerSecret(fixture())).not.toBe(first);
    if (process.platform !== 'win32') {
      expect(statSync(path.join(firstDir, 'worker-secret')).mode & 0o777).toBe(0o600);
    }
  });
  it('refuses a malformed existing secret without replacing it', () => {
    const dir = fixture();
    const target = path.join(dir, 'worker-secret');
    writeFileSync(target, 'invalid', { mode: 0o600 });
    expect(() => getOrCreateWorkerSecret(dir)).toThrow();
    expect(readFileSync(target, 'utf8')).toBe('invalid');
  });
  it.skipIf(process.platform === 'win32')('refuses a secret readable by other users', () => {
    const dir = fixture();
    getOrCreateWorkerSecret(dir);
    chmodSync(path.join(dir, 'worker-secret'), 0o644);
    expect(() => readWorkerSecret(dir)).toThrow(/owner-only/);
    expect(() => getOrCreateWorkerSecret(dir)).toThrow(/owner-only/);
  });
  it.skipIf(process.platform === 'win32')('refuses a symlink instead of following or replacing it', () => {
    const dir = fixture();
    const target = path.join(dir, 'elsewhere');
    writeFileSync(target, 'a'.repeat(64), { mode: 0o600 });
    symlinkSync(target, path.join(dir, 'worker-secret'));
    expect(() => readWorkerSecret(dir)).toThrow();
    expect(() => getOrCreateWorkerSecret(dir)).toThrow();
    expect(readFileSync(target, 'utf8')).toBe('a'.repeat(64));
  });
});
