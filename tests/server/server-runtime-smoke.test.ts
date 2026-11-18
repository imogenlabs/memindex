import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import { ServerV1Routes } from '../../src/server/routes/v1/ServerV1Routes.js';
import { ServerViewerRoutes } from '../../src/server/runtime/ServerViewerRoutes.js';
import { createServerApiKey, DEFAULT_LOCAL_API_KEY_SCOPES } from '../../src/server/auth/sqlite-api-key-service.js';
import { loadServerMode } from '../../src/server/runtime/create-server-service.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { logger } from '../../src/utils/logger.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];

describe('server runtime in-process smoke (#2550)', () => {
  let db: Database;
  let server: Server;
  let port: number;

  beforeEach(async () => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
    db = new Database(':memory:');
    db.run('PRAGMA foreign_keys = ON');

    const options: ServerOptions = {
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: mock(() => Promise.resolve()),
      onRestart: mock(() => Promise.resolve()),
      workerPath: '/test/worker-service.cjs',
      getAiStatus: () => ({ provider: 'claude', authMethod: 'cli', lastInteraction: null }),
    };
    server = new Server(options);
    server.registerRoutes(new ServerV1Routes({
      getDatabase: () => db,
      authMode: 'api-key',
      runtime: 'server-beta',
    }));
    server.registerRoutes(new ServerViewerRoutes());
    server.finalizeRoutes();
    await server.listen(0, '127.0.0.1');
    const address = server.getHttpServer()?.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected server to bind to an ephemeral TCP port');
    }
    port = address.port;
  });

  afterEach(async () => {
    try {
      await server.close();
    } catch (error: any) {
      if (error?.code !== 'ERR_SERVER_NOT_RUNNING') throw error;
    }
    db.close();
    loggerSpies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  it('loads a mode at boot (the #2443 guard succeeds)', () => {
    expect(() => loadServerMode()).not.toThrow();
    expect(ModeManager.getInstance().getActiveMode()).toBeDefined();
  });

  it('reports the server runtime on /v1/info', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/info`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.runtime).toBe('server-beta');
    expect(body.authMode).toBeUndefined();
    expect(Object.keys(body).sort()).toEqual(['name', 'runtime', 'version']);
  });

  it('rejects an unauthenticated request (auth contract enforced)', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/projects`);
    expect(res.status).toBe(401);
  });

  it('creates an API key and an authed request succeeds with it', async () => {
    const created = createServerApiKey(db, { name: 'smoke-key' });
    expect(created.record.scopes).toEqual([...DEFAULT_LOCAL_API_KEY_SCOPES]);

    const writeRes = await fetch(`http://127.0.0.1:${port}/v1/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${created.rawKey}` },
      body: JSON.stringify({ name: 'Smoke Project' }),
    });
    expect(writeRes.status).toBe(201);
    const { project } = await writeRes.json();

    const readRes = await fetch(`http://127.0.0.1:${port}/v1/projects`, {
      headers: { Authorization: `Bearer ${created.rawKey}` },
    });
    expect(readRes.status).toBe(200);
    const { projects } = await readRes.json();
    expect(projects.map((p: any) => p.id)).toContain(project.id);
  });

  it('serves the viewer at / (the #2552 static handler is mounted)', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    if (ServerViewerRoutes.hasViewerHtml()) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
    } else {
      expect(res.status).toBe(503);
    }
    expect(res.status).not.toBe(404);
  });
});
