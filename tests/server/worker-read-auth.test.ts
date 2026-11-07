import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Application, Request, Response } from 'express';
import { logger } from '../../src/utils/logger.js';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import { getOrCreateWorkerSecret, withWorkerAuth } from '../../src/shared/worker-auth.js';
import { listenOnEphemeralPort } from '../helpers/ephemeral-port.js';

const TV_TOKEN = 'tv-token-for-the-read-auth-test';
const REMOTE = { 'x-forwarded-for': '203.0.113.5' };

const stubRoutes = {
  setupRoutes(app: Application): void {
    const ok = (_req: Request, res: Response) => { res.json({ stub: true }); };
    app.get('/api/search', ok);
    app.get('/api/context/inject', (_req: Request, res: Response) => { res.type('text/plain').send('stub-context-body'); });
    app.get('/api/observations', ok);
    app.get('/api/observation/:id', ok);
    app.get('/api/settings', ok);
    app.get('/api/auth/session', ok);
    app.get('/v1/info', ok);
    app.get('/stream', ok);
    app.get('/', ok);
    app.get('/tv', ok);
    app.get('/restart', ok);
    app.post('/api/settings', ok);
  },
};

let dataDir: string;
let secret: string;
let server: Server;
let port = 0;
let tvServer: Server;
let tvPort = 0;
let spies: ReturnType<typeof spyOn>[] = [];

function options(overrides: Partial<ServerOptions> = {}): ServerOptions {
  return {
    localWorkerDataDir: dataDir,
    getInitializationComplete: () => true,
    getMcpReady: () => true,
    onShutdown: () => Promise.resolve(),
    onRestart: () => Promise.resolve(),
    workerPath: '/test/worker-service.cjs',
    getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    ...overrides,
  };
}

beforeAll(async () => {
  spies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
  ];
  dataDir = mkdtempSync(join(tmpdir(), 'worker-read-auth-'));
  secret = getOrCreateWorkerSecret(dataDir);
  server = new Server(options());
  port = await listenOnEphemeralPort(server);
  server.registerRoutes(stubRoutes);
  tvServer = new Server(options({ remoteReadOnly: { getToken: () => TV_TOKEN } }));
  tvPort = await listenOnEphemeralPort(tvServer);
  tvServer.registerRoutes(stubRoutes);
});

afterAll(async () => {
  for (const running of [server, tvServer]) {
    try { await running?.close(); } catch { }
  }
  rmSync(dataDir, { recursive: true, force: true });
  spies.forEach(spy => spy.mockRestore());
});

const url = (path: string) => `http://127.0.0.1:${port}${path}`;
const authed = () => ({ 'X-Memindex-Secret': secret });

describe('reading memory from the worker needs the install secret', () => {
  it('refuses a read with no secret and allows it with the secret', async () => {
    const refused = await fetch(url('/api/search'));
    expect(refused.status).toBe(401);
    const body = await refused.json() as { error: string; message: string };
    expect(body.error).toBe('Unauthorized');
    expect(body.message).toContain('needs the install secret');
    expect(body.message).toContain('npx memindex update');
    const allowed = await fetch(url('/api/search'), { headers: authed() });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ stub: true });
  });

  it('refuses a wrong or empty secret', async () => {
    expect((await fetch(url('/api/search'), { headers: { 'X-Memindex-Secret': 'a'.repeat(64) } })).status).toBe(401);
    expect((await fetch(url('/api/search'), { headers: { 'X-Memindex-Secret': '' } })).status).toBe(401);
  });

  it('keeps /api/health and /api/readiness open', async () => {
    expect((await fetch(url('/api/health'))).status).toBe(200);
    expect((await fetch(url('/api/readiness'))).status).toBe(200);
  });

  it('cannot be dodged with another spelling of the path', async () => {
    for (const path of ['/API/search', '/Api/Search', '/api/search/', '/somewhere-new', '/api', '/api/observation/7', '/api/auth/session', '/v1/info', '/stream']) {
      const res = await fetch(url(path));
      expect({ path, status: res.status }).toEqual({ path, status: 401 });
    }
    expect((await fetch(url('/api/observation/7'), { headers: authed() })).status).toBe(200);
  });

  it('refuses HEAD reads too', async () => {
    expect((await fetch(url('/api/search'), { method: 'HEAD' })).status).toBe(401);
  });

  it('denies by default: a path nobody listed needs the secret, a static file does not', async () => {
    expect((await fetch(url('/not-listed'))).status).toBe(401);
    expect((await fetch(url('/not-listed'), { headers: authed() })).status).toBe(404);
    expect((await fetch(url('/viewer-bundle.js'))).status).not.toBe(401);
    expect((await fetch(url('/api/data.js'))).status).toBe(401);
  });

  it('tells a caller without the secret only that the worker is up', async () => {
    const plain = await (await fetch(url('/api/health'))).json() as Record<string, unknown>;
    expect(plain.status).toBe('ok');
    for (const field of ['workerPath', 'dependencies', 'ai', 'rateLimits', 'platform', 'managed', 'hasIpc']) {
      expect(plain).not.toHaveProperty(field);
    }
    const full = await (await fetch(url('/api/health'), { headers: authed() })).json() as Record<string, unknown>;
    for (const field of ['workerPath', 'dependencies', 'ai', 'rateLimits', 'platform']) expect(full).toHaveProperty(field);
  });

  it('leaves the viewer pages open, because they hold no memory', async () => {
    for (const path of ['/', '/tv', '/restart']) expect((await fetch(url(path))).status).toBe(200);
  });

  it('still lets a browser preflight through without the secret', async () => {
    const res = await fetch(url('/api/search'), { method: 'OPTIONS' });
    expect(res.status).toBe(204);
  });

  it('still refuses a write without the secret and allows it with the secret', async () => {
    expect((await fetch(url('/api/settings'), { method: 'POST' })).status).toBe(401);
    expect((await fetch(url('/api/settings'), { method: 'POST', headers: authed() })).status).toBe(200);
  });

  it('refuses every GET route the server registers, except the three probes and the pages', async () => {
    const open = new Set(['/api/health', '/api/readiness', '/api/ready', '/', '/tv', '/restart', '<static files>']);
    const routes = server.listRoutes().filter(route => route.method === 'GET' && !open.has(route.path));
    expect(routes.length).toBeGreaterThan(8);
    for (const route of routes) {
      const path = route.path.replace(/:[A-Za-z]+/g, '1');
      const res = await fetch(url(path));
      expect({ path, status: res.status }).toEqual({ path, status: 401 });
    }
  });
});

describe('a session from before 1.4.0 reads without the install secret', () => {
  const olderClientLines = () => spies[1].mock.calls.filter(call => String(call[1]).includes('without the install secret. MemIndex plugins before 1.4.0'));

  it('answers its session-start request with plain words it shows, telling it to update', async () => {
    const res = await fetch(url('/api/context/inject?projects=demo'));
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    expect(() => JSON.parse(text)).toThrow();
    expect(text).toContain('npx memindex update');
    expect(text).not.toContain('stub-context-body');

    const allowed = await fetch(url('/api/context/inject?projects=demo'), { headers: authed() });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe('stub-context-body');
  });

  it('logs the refused older session once per worker, not once per request', async () => {
    const own = new Server(options());
    const ownPort = await listenOnEphemeralPort(own);
    own.registerRoutes(stubRoutes);
    try {
      const before = olderClientLines().length;
      for (const path of ['/api/context/inject?projects=demo', '/api/search', '/api/observations']) {
        expect((await fetch(`http://127.0.0.1:${ownPort}${path}`)).status).toBe(401);
      }
      expect(olderClientLines().length - before).toBe(1);
      expect((await fetch(`http://127.0.0.1:${ownPort}/api/search`, { headers: authed() })).status).toBe(200);
      expect(olderClientLines().length - before).toBe(1);
    } finally {
      await own.close();
    }
  });
});

describe('a remote Observation TV keeps its own token', () => {
  const tvUrl = (path: string) => `http://127.0.0.1:${tvPort}${path}`;

  it('reads the stream and the observations with the TV token and no secret', async () => {
    for (const path of ['/stream', '/api/observations']) {
      const res = await fetch(tvUrl(`${path}?token=${TV_TOKEN}`), { headers: REMOTE });
      expect({ path, status: res.status }).toEqual({ path, status: 200 });
    }
  });

  it('refuses a remote client with the wrong token, and refuses any other route', async () => {
    expect((await fetch(tvUrl('/stream?token=nope'), { headers: REMOTE })).status).toBe(401);
    expect((await fetch(tvUrl(`/api/search?token=${TV_TOKEN}`), { headers: REMOTE })).status).toBe(401);
  });

  it('does not let a program on this machine read with the TV token instead of the secret', async () => {
    expect((await fetch(tvUrl(`/api/observations?token=${TV_TOKEN}`))).status).toBe(401);
  });
});

describe('the shared client sends the secret on reads', () => {
  it('adds the header to a GET, and leaves a failure to read the secret as a plain request', () => {
    const init = withWorkerAuth({ method: 'GET' }, dataDir);
    expect(new Headers(init.headers).get('X-Memindex-Secret')).toBe(secret);
    expect(withWorkerAuth({}, dataDir).redirect).toBe('error');
    const unreadable = join(dataDir, 'not-a-directory');
    writeFileSync(unreadable, 'x');
    expect(withWorkerAuth({ method: 'GET' }, unreadable)).toEqual({ method: 'GET' });
    expect(() => withWorkerAuth({ method: 'POST' }, unreadable)).toThrow();
  });
});
