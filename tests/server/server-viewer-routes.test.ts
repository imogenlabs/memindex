import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { logger } from '../../src/utils/logger.js';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import { listenOnEphemeralPort } from '../helpers/ephemeral-port.js';
import type { PostgresPool } from '../../src/storage/postgres/pool.js';
import { ServerViewerRoutes } from '../../src/server/runtime/ServerViewerRoutes.js';

function baseOptions(): ServerOptions {
  return {
    getInitializationComplete: () => true,
    getMcpReady: () => true,
    onShutdown: () => Promise.resolve(),
    onRestart: () => Promise.resolve(),
    workerPath: '',
    getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
  };
}

describe('ServerViewerRoutes on the server runtime (#2552)', () => {
  let server: Server | null = null;
  let spies: ReturnType<typeof spyOn>[] = [];

  afterEach(async () => {
    spies.forEach(s => s.mockRestore());
    spies = [];
    if (server?.getHttpServer()) {
      try { await server.close(); } catch { }
    }
    server = null;
  });

  it('serves the viewer root and does not shadow a co-mounted API route', async () => {
    spies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
    ];
    server = new Server(baseOptions());

    server.registerRoutes({
      setupRoutes(app) {
        app.get('/v1/info', (_req, res) => {
          res.json({ name: 'memindex-server', runtime: 'server-beta' });
        });
      },
    });
    server.registerRoutes(new ServerViewerRoutes());
    server.finalizeRoutes();

    const port = await listenOnEphemeralPort(server);

    const apiRes = await fetch(`http://127.0.0.1:${port}/v1/info`);
    expect(apiRes.status).toBe(200);
    const apiBody = await apiRes.json();
    expect(apiBody.runtime).toBe('server-beta');

    const rootRes = await fetch(`http://127.0.0.1:${port}/`);
    if (ServerViewerRoutes.hasViewerHtml()) {
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get('content-type')).toContain('text/html');
    } else {
      expect(rootRes.status).toBe(503);
      const body = await rootRes.json();
      expect(body.error).toBe('ViewerUnavailable');
    }
  });

  it('limits viewer data requests per key when a limit is set, without counting them as usage', async () => {
    spies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
    ];
    const previous = process.env.MEMINDEX_RATE_LIMIT_PER_MIN;
    process.env.MEMINDEX_RATE_LIMIT_PER_MIN = '2';
    const previousMetering = process.env.MEMINDEX_USAGE_METERING;
    process.env.MEMINDEX_USAGE_METERING = '1';
    const hits = new Map<string, number>();
    const statements: string[] = [];
    const pool = {
      async query(sql: string, params: unknown[] = []) {
        statements.push(sql);
        if (sql.includes('rate_limit_counters')) {
          const count = (hits.get(String(params[0])) ?? 0) + 1;
          hits.set(String(params[0]), count);
          return { rows: [{ count: String(count) }] };
        }
        if (sql.includes('INNER JOIN team_members')) {
          return { rows: [{ id: `key-${params[0]}`, key_hash: params[0], team_id: 'team-1', project_id: null, actor_id: 'user-1', scopes: ['memories:read'], revoked_at: null, expires_at: null, role: 'member' }] };
        }
        return { rows: [] };
      },
    } as unknown as PostgresPool;
    try {
      server = new Server(baseOptions());
      server.registerRoutes(new ServerViewerRoutes({ pool, authMode: 'api-key' }));
      server.finalizeRoutes();
      const port = await listenOnEphemeralPort(server);
      const get = (path: string, key: string) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${key}` } });

      expect((await get('/api/settings', 'first')).status).toBe(200);
      expect((await get('/api/prompts', 'first')).status).toBe(200);
      const limited = await get('/api/backup/status', 'first');
      expect(limited.status).toBe(429);
      expect(limited.headers.get('retry-after')).not.toBeNull();
      expect((await get('/api/settings', 'second')).status).toBe(200);
      expect(statements.some(sql => sql.includes('usage_events'))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.MEMINDEX_RATE_LIMIT_PER_MIN;
      else process.env.MEMINDEX_RATE_LIMIT_PER_MIN = previous;
      if (previousMetering === undefined) delete process.env.MEMINDEX_USAGE_METERING;
      else process.env.MEMINDEX_USAGE_METERING = previousMetering;
    }
  });
});
