import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { Server } from '../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import { runServerApiKeyCli } from '../../src/server/runtime/ServerService.js';
import { bootstrapServerApiKey } from '../../src/services/hooks/server-bootstrap.js';
import * as postgres from '../../src/storage/postgres/index.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../src/storage/postgres/index.js';
import { DisabledServerQueueManager } from '../../src/server/runtime/types.js';
import { logger } from '../../src/utils/logger.js';
import { createIsolatedSchema, newApiKey, poolForSchema } from '../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;
const q = (n: string) => `"${n.replaceAll('"', '""')}"`;

describe('POST /v1/keys + GET /v1/connect', () => {
  if (!testDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let storage: PostgresStorageRepositories;
  let server: Server;
  let port: number;
  let writeKey: string;
  let readKey: string;
  let teamId: string;
  let projectId: string;
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    spies = ['info', 'warn', 'error', 'debug'].map((m) => spyOn(logger, m as 'info').mockImplementation(() => {}));
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_keys');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);
    const team = await storage.teams.create({ name: 'team' });
    const project = await storage.projects.create({ teamId: team.id, name: 'p' });
    teamId = team.id;
    projectId = project.id;

    const w = newApiKey(); writeKey = w.raw;
    await storage.teams.ensureMember({ teamId: team.id, userId: 't', role: 'owner' });
    await storage.auth.createApiKey({ keyHash: w.hash, teamId: team.id, projectId: project.id, actorId: 't', scopes: ['memories:read', 'memories:write'] });
    const r = newApiKey(); readKey = r.raw;
    await storage.teams.ensureMember({ teamId: team.id, userId: 't', role: 'owner' });
    await storage.auth.createApiKey({ keyHash: r.hash, teamId: team.id, projectId: project.id, actorId: 't', scopes: ['memories:read'] });

    server = new Server({
      getInitializationComplete: () => true, getMcpReady: () => true,
      onShutdown: mock(() => Promise.resolve()), onRestart: mock(() => Promise.resolve()),
      workerPath: '/test/worker.cjs', runtime: 'server-beta',
      getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    });
    server.registerRoutes(new ServerV1PostgresRoutes({
      pool: pool as never, queueManager: new DisabledServerQueueManager('disabled'),
      authMode: 'api-key',
    }));
    server.finalizeRoutes();
    await server.listen(0, '127.0.0.1');
    const addr = server.getHttpServer()?.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    port = addr.port;
  });

  afterEach(async () => {
    try { await server.close(); } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code !== 'ERR_SERVER_NOT_RUNNING') throw e;
    }
    await client.query(`DROP SCHEMA IF EXISTS ${q(schemaName)} CASCADE`);
    client.release();
    await pool.end();
    spies.forEach((s) => s.mockRestore());
    mock.restore();
  });

  const url = (p: string) => `http://127.0.0.1:${port}${p}`;

  it('mints a read-only key whose connect command targets /v1/mcp', async () => {
    const r = await fetch(url('/v1/keys'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${writeKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiresInDays: 30 }),
    });
    expect(r.status).toBe(201);
    const body = await r.json() as { apiKey: string; scopes: string[]; connectCommand: string; expiresAt: string };
    expect(body.apiKey).toMatch(/^mi_[a-f0-9]{48}$/);
    expect(body.scopes).toEqual(['memories:read']);
    expect(body.connectCommand).toContain('/v1/mcp');
    expect(body.connectCommand).toContain(body.apiKey);
    expect(body.expiresAt).toBeTruthy();
    const stored = (await client.query('SELECT key_hash, key_prefix FROM api_keys ORDER BY created_at DESC LIMIT 1')).rows[0];
    expect(stored.key_hash).toStartWith('scrypt$');
    expect(stored.key_prefix).toBe(body.apiKey.slice(0, 10));

  });

  it('the minted key actually authenticates against the API', async () => {
    const minted = await (await fetch(url('/v1/keys'), {
      method: 'POST', headers: { Authorization: `Bearer ${writeKey}`, 'Content-Type': 'application/json' }, body: '{}',
    })).json() as { apiKey: string };
    const usage = await fetch(url('/v1/usage'), { headers: { Authorization: `Bearer ${minted.apiKey}` } });
    expect(usage.status).toBe(200);
  });

  it('bootstraps an mi_ key that authenticates against the API', async () => {
    const result = await bootstrapServerApiKey({ pool, closePool: false });
    expect(result.rawKey).toMatch(/^mi_[A-Za-z0-9_-]{43}$/);
    const stored = (await client.query('SELECT key_hash FROM api_keys WHERE id = $1', [result.apiKeyId])).rows[0];
    expect(stored.key_hash).toStartWith('scrypt$');

    const usage = await fetch(url('/v1/usage'), { headers: { Authorization: `Bearer ${result.rawKey}` } });
    expect(usage.status).toBe(200);
  });

  it('the server CLI mints an mi_ key that authenticates against the API', async () => {
    const runtime = process.env.MEMINDEX_RUNTIME;
    const databaseUrl = process.env.MEMINDEX_SERVER_DATABASE_URL;
    process.env.MEMINDEX_RUNTIME = 'server';
    process.env.MEMINDEX_SERVER_DATABASE_URL = testDatabaseUrl;
    const poolSpy = spyOn(postgres, 'getSharedPostgresPool').mockReturnValue(pool);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    try {
      await runServerApiKeyCli(['create']);
      const result = JSON.parse(output.mock.calls[0][0]) as { key: string };
      expect(result.key).toMatch(/^mi_[a-f0-9]{48}$/);
      const stored = (await client.query('SELECT key_hash FROM api_keys ORDER BY created_at DESC LIMIT 1')).rows[0];
      expect(stored.key_hash).toStartWith('scrypt$');

      const usage = await fetch(url('/v1/usage'), { headers: { Authorization: `Bearer ${result.key}` } });
      expect(usage.status).toBe(200);
    } finally {
      poolSpy.mockRestore();
      output.mockRestore();
      if (runtime === undefined) delete process.env.MEMINDEX_RUNTIME;
      else process.env.MEMINDEX_RUNTIME = runtime;
      if (databaseUrl === undefined) delete process.env.MEMINDEX_SERVER_DATABASE_URL;
      else process.env.MEMINDEX_SERVER_DATABASE_URL = databaseUrl;
    }
  });

  it.each(['mi_', ''])('keeps an existing %s key usable after issuing a new key', async (prefix) => {
    const owner = await client.query<{ team_id: string; project_id: string; actor_id: string }>(
      'SELECT team_id, project_id, actor_id FROM api_keys WHERE key_hash = $1',
      [createHash('sha256').update(writeKey).digest('hex')],
    );
    const rawKey = `${prefix}${'0123456789abcdef'.repeat(3)}`;
    await storage.auth.createApiKey({
      keyHash: createHash('sha256').update(rawKey).digest('hex'),
      teamId: owner.rows[0].team_id,
      projectId: owner.rows[0].project_id,
      actorId: owner.rows[0].actor_id,
      scopes: ['memories:read'],
    });
    const minted = await fetch(url('/v1/keys'), {
      method: 'POST', headers: { Authorization: `Bearer ${writeKey}`, 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(minted.status).toBe(201);
    const usage = await fetch(url('/v1/usage'), { headers: { Authorization: `Bearer ${rawKey}` } });
    expect(usage.status).toBe(200);
  });

  it('a read-only key cannot mint keys (write scope required)', async () => {
    const r = await fetch(url('/v1/keys'), {
      method: 'POST', headers: { Authorization: `Bearer ${readKey}`, 'Content-Type': 'application/json' }, body: '{}',
    });
    expect([401, 403]).toContain(r.status);
  });

  it('a write-only capture key cannot mint access to existing memories', async () => {
    const captureKey = newApiKey();
    await storage.teams.ensureMember({ teamId, userId: 'capture', role: 'owner' });
    await storage.auth.createApiKey({
      keyHash: captureKey.hash, teamId, projectId, actorId: 'capture', scopes: ['memories:write'],
    });
    const memory = await storage.observations.create({
      teamId, projectId, kind: 'manual', content: 'Existing private project memory',
    });
    const readRequest = () => ({
      method: 'POST',
      headers: { Authorization: `Bearer ${captureKey.raw}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, query: memory.content }),
    });
    const deniedRead = await fetch(url('/v1/search'), readRequest());
    expect(deniedRead.status).toBe(403);
    await deniedRead.text();

    const countBefore = await client.query('SELECT COUNT(*)::int AS count FROM api_keys');
    const issued = await fetch(url('/v1/keys'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${captureKey.raw}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const result = await issued.json() as { apiKey?: string };
    expect(issued.status).toBe(403);
    expect(result.apiKey).toBeUndefined();
    expect((await client.query('SELECT COUNT(*)::int AS count FROM api_keys')).rows)
      .toEqual(countBefore.rows);
  });

  it('a wildcard key can mint a read-only key in its existing project scope', async () => {
    const adminKey = newApiKey();
    await storage.teams.ensureMember({ teamId, userId: 'admin', role: 'admin' });
    await storage.auth.createApiKey({
      keyHash: adminKey.hash, teamId, projectId, actorId: 'admin', scopes: ['*'],
    });
    const response = await fetch(url('/v1/keys'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminKey.raw}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(201);
    const minted = await response.json() as { id: string; scopes: string[] };
    expect(minted.scopes).toEqual(['memories:read']);
    const row = (await client.query<{ project_id: string; team_id: string }>('SELECT project_id, team_id FROM api_keys WHERE id = $1', [minted.id])).rows[0];
    expect(row?.project_id).toBe(projectId);
    expect(row?.team_id).toBe(teamId);
  });

  it('GET /v1/connect returns the command with a placeholder key', async () => {
    const r = await fetch(url('/v1/connect'), { headers: { Authorization: `Bearer ${readKey}` } });
    expect(r.status).toBe(200);
    const body = await r.json() as { connectCommand: string; mcpUrl: string };
    expect(body.mcpUrl).toContain('/v1/mcp');
    expect(body.connectCommand).toContain('<YOUR_API_KEY>');
  });
  it('refuses a Host header it cannot advertise', async () => {
    // With MEMINDEX_PUBLIC_URL set the Host header is never used, so clear it for this case.
    const savedPublicUrl = process.env.MEMINDEX_PUBLIC_URL;
    delete process.env.MEMINDEX_PUBLIC_URL;
    try {
      const before = (await client.query('SELECT COUNT(*)::int AS count FROM api_keys')).rows;
      for (const [method, path, key] of [['GET', '/v1/connect', readKey], ['POST', '/v1/keys', writeKey]]) {
        const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = http.request({
            host: '127.0.0.1',
            port,
            path, method,
            headers: { Authorization: `Bearer ${key}`, Host: 'evil.example with-space', 'Content-Type': 'application/json' },
          }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          });
          req.on('error', reject);
          req.end(method === 'POST' ? '{}' : undefined);
        });
        expect(response.status).toBe(400);
        expect((JSON.parse(response.body) as { error: string }).error).toBe('InvalidHost');
      }
      expect((await client.query('SELECT COUNT(*)::int AS count FROM api_keys')).rows).toEqual(before);
    } finally {
      if (savedPublicUrl === undefined) delete process.env.MEMINDEX_PUBLIC_URL;
      else process.env.MEMINDEX_PUBLIC_URL = savedPublicUrl;
    }
  });
});
