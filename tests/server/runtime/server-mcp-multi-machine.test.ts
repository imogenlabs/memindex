// SPDX-License-Identifier: Apache-2.0
//
// AMEM-10: shared memory across machines, read through any MCP client.
//
// Two "machines" are two API keys on one team. Each writes through
// POST /v1/memories and each reads the other's work through a real MCP client
// (the SDK's streamable-HTTP client, the same transport Claude Code uses).
// Also proves a revoked key stops working at once, including on an MCP
// connection that is already open. Adds no routes.
//
// Postgres-gated: requires MEMINDEX_TEST_POSTGRES_URL.

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import { randomUUID } from 'crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '../../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
import { logger } from '../../../src/utils/logger.js';
import { createIsolatedSchema, newApiKey, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('AMEM-10 shared memory across machines (MCP over HTTP)', () => {
  if (!testDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let server: Server;
  let base: string;
  let teamId: string;
  let projectId: string;
  let otherTeamKey: string;
  let storage: PostgresStorageRepositories;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
    ];
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_mcp_shared');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'shared' });
    const project = await storage.projects.create({ teamId: team.id, name: 'p' });
    teamId = team.id;
    projectId = project.id;

    const stranger = await storage.teams.create({ name: 'stranger' });
    const strangerProject = await storage.projects.create({ teamId: stranger.id, name: 'p' });
    const strangerKey = newApiKey();
    otherTeamKey = strangerKey.raw;
    await storage.teams.ensureMember({ teamId: stranger.id, userId: 'test', role: 'owner' });
    await storage.auth.createApiKey({
      keyHash: strangerKey.hash, teamId: stranger.id, projectId: strangerProject.id,
      actorId: 'test', scopes: ['memories:read', 'memories:write'],
    });

    server = new Server({
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: mock(() => Promise.resolve()),
      onRestart: mock(() => Promise.resolve()),
      workerPath: '/test/worker.cjs',
      runtime: 'server-beta',
      getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    });
    server.registerRoutes(new ServerV1PostgresRoutes({
      pool: pool as never,
      queueManager: new DisabledServerQueueManager('disabled in tests'),
      authMode: 'api-key',
    }));
    server.finalizeRoutes();
    await server.listen(0, '127.0.0.1');
    const address = server.getHttpServer()?.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    try { await server.close(); } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ERR_SERVER_NOT_RUNNING') throw error;
    }
    await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
    client.release();
    await pool.end();
    loggerSpies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  // One "machine": its own key, its own write path, its own MCP connection.
  async function addMachine(): Promise<{ id: string; key: string }> {
    const { raw, hash } = newApiKey();
    await storage.teams.ensureMember({ teamId: teamId, userId: 'machine', role: 'owner' });
    const created = await storage.auth.createApiKey({
      keyHash: hash, teamId, projectId, actorId: 'machine', scopes: ['memories:read', 'memories:write'],
    });
    return { id: created.id, key: raw };
  }

  async function remember(key: string, content: string): Promise<void> {
    const res = await fetch(`${base}/v1/memories`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, content }),
      signal: AbortSignal.timeout(10_000),
    });
    expect(res.status).toBe(201);
  }

  async function connectMcp(key: string): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(
      new URL(`${base}/v1/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${key}` } } },
    );
    const mcp = new Client({ name: 'amem-10-test', version: '0' }, { capabilities: {} });
    await mcp.connect(transport);
    return mcp;
  }

  async function searchContents(mcp: Client, query: string): Promise<string[]> {
    const res = await mcp.callTool({ name: 'search', arguments: { projectId, query } });
    const text = (res.content as Array<{ text?: string }>)[0]?.text ?? '';
    if (res.isError) throw new Error(text);
    return (JSON.parse(text).observations as Array<{ content: string }>).map(o => o.content);
  }

  // Polls the way a person would: ask again until the answer shows up or the
  // minute is gone. Returns how long it took.
  async function waitToSee(mcp: Client, query: string, needle: string, withinMs: number): Promise<number> {
    const started = Date.now();
    for (;;) {
      const found = (await searchContents(mcp, query)).some(c => c.includes(needle));
      if (found) return Date.now() - started;
      if (Date.now() - started > withinMs) throw new Error(`"${needle}" not visible within ${withinMs} ms`);
      await new Promise(r => setTimeout(r, 250));
    }
  }

  it('AC1: an MCP client given only a key lists the tools and searches what another machine wrote', async () => {
    const laptop = await addMachine();
    const desktop = await addMachine();
    await remember(laptop.key, 'Moved the nightly backup to 02:00 because the NAS scrub runs at 03:00.');

    const mcp = await connectMcp(desktop.key);
    const { tools } = await mcp.listTools();
    expect(tools.map(t => t.name)).toContain('search');
    const hits = await searchContents(mcp, 'nightly backup');
    expect(hits.some(c => c.includes('NAS scrub'))).toBe(true);
    await mcp.close();
  });

  it('AC2: two machines each see the other\'s memory within 60 seconds', async () => {
    const laptop = await addMachine();
    const desktop = await addMachine();
    const laptopMcp = await connectMcp(laptop.key);
    const desktopMcp = await connectMcp(desktop.key);

    await remember(laptop.key, 'zebrafinch note written on the laptop');
    await remember(desktop.key, 'quokka note written on the desktop');

    const desktopSawLaptop = await waitToSee(desktopMcp, 'zebrafinch', 'laptop', 60_000);
    const laptopSawDesktop = await waitToSee(laptopMcp, 'quokka', 'desktop', 60_000);
    expect(desktopSawLaptop).toBeLessThan(60_000);
    expect(laptopSawDesktop).toBeLessThan(60_000);

    // A third party on another team never sees either note.
    const strangerMcp = await connectMcp(otherTeamKey);
    const res = await strangerMcp.callTool({ name: 'search', arguments: { projectId, query: 'zebrafinch' } });
    const text = (res.content as Array<{ text?: string }>)[0]?.text ?? '';
    expect(res.isError === true || JSON.parse(text).observations.length === 0).toBe(true);

    await laptopMcp.close();
    await desktopMcp.close();
    await strangerMcp.close();
  }, 150_000);

  it('AC3: a revoked key is refused on the next request, even on a connection already open', async () => {
    const laptop = await addMachine();
    const desktop = await addMachine();
    await remember(laptop.key, 'giraffe memory before revoke');

    const open = await connectMcp(laptop.key);
    const stillGood = await connectMcp(desktop.key);
    expect((await searchContents(open, 'giraffe')).length).toBe(1);

    // The same statement `memindex server api-key revoke <id>` runs.
    const revoked = await pool.query(
      'UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL',
      [laptop.id],
    );
    expect(revoked.rowCount).toBe(1);

    await expect(searchContents(open, 'giraffe')).rejects.toThrow();
    await expect(open.listTools()).rejects.toThrow();
    await expect(connectMcp(laptop.key)).rejects.toThrow();
    const write = await fetch(`${base}/v1/memories`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${laptop.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, content: 'should be refused' }),
      signal: AbortSignal.timeout(10_000),
    });
    expect([401, 403]).toContain(write.status);

    // Only that key died. The other machine carries on.
    expect((await searchContents(stillGood, 'giraffe')).length).toBe(1);
    await stillGood.close();
  });
});
