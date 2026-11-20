import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import { ServerV1Routes } from '../../src/server/routes/v1/ServerV1Routes.js';
import { createServerApiKey } from '../../src/server/auth/sqlite-api-key-service.js';
import { logger } from '../../src/utils/logger.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];

describe('SQLite context content fallback', () => {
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
      getAiStatus: () => ({
        provider: 'claude',
        authMethod: 'cli',
        lastInteraction: null,
      }),
    };
    server = new Server(options);
    server.registerRoutes(new ServerV1Routes({
      getDatabase: () => db,
      authMode: 'local-dev',
      allowLocalDevBypass: true,
    }));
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
      if (error?.code !== 'ERR_SERVER_NOT_RUNNING') {
        throw error;
      }
    }
    db.close();
    loggerSpies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  for (const [fields, expected] of [
    [{ title: 'Useful title', narrative: '  ', text: '' }, 'Useful title'],
    [{ text: 'Useful plain text', narrative: '  ' }, 'Useful plain text'],
    [{ subtitle: 'Useful subtitle', narrative: '' }, 'Useful subtitle'],
    [{ facts: [' ', 'First useful fact', 'Second useful fact'], narrative: '' }, 'First useful fact\nSecond useful fact'],
    [{ concepts: [' ', 'configuration', 'deployment'], narrative: '' }, 'configuration, deployment'],
    [{ narrative: 'Full narrative', text: 'Fallback text', title: 'Fallback title' }, 'Full narrative'],
  ] as const) {
    it(`renders usable SQLite memory content: ${expected}`, async () => {
      const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const projectResponse = await post('/v1/projects', { name: 'Context fallback' });
      expect(projectResponse.status).toBe(201);
      const { project } = await projectResponse.json();
      const memoryResponse = await post('/v1/memories', {
        projectId: project.id, kind: 'observation', type: 'discovery', ...fields,
      });
      expect(memoryResponse.status).toBe(201);
      const { memory } = await memoryResponse.json();
      const response = await post('/v1/context', { projectId: project.id, limit: 10 });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.context).toBe(expected);
      expect(body.memories).toHaveLength(1);
      expect(body.memories[0].id).toBe(memory.id);
    });
  }
});
