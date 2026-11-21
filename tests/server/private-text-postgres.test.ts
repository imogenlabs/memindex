import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import { Server } from '../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../src/storage/postgres/index.js';
import { DisabledServerQueueManager } from '../../src/server/runtime/types.js';
import { logger } from '../../src/utils/logger.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';
import { newApiKey, createIsolatedSchema, poolForSchema, dropSchema } from '../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('private text never reaches Postgres', () => {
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
  let apiKey: string;
  let teamId: string;
  let projectId: string;
  let spies: ReturnType<typeof spyOn>[] = [];
  let oldRedaction: string | undefined;

  beforeEach(async () => {
    oldRedaction = process.env.MEMINDEX_REDACT_ENABLED;
    process.env.MEMINDEX_REDACT_ENABLED = 'true';
    _resetRedactionConfigCache();
    spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
      spyOn(logger, level).mockImplementation(() => {}),
    );
    schemaName = await createIsolatedSchema(testDatabaseUrl!, 'cm_private_text');
    pool = poolForSchema(testDatabaseUrl!, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'team' });
    teamId = team.id;
    const project = await storage.projects.create({ teamId, name: 'P' });
    projectId = project.id;

    const key = newApiKey();
    apiKey = key.raw;
    await storage.teams.ensureMember({ teamId: teamId, userId: 't', role: 'owner' });
    await storage.auth.createApiKey({
      keyHash: key.hash, teamId, projectId: null, actorId: 't', scopes: ['memories:read', 'memories:write'],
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
      queueManager: new DisabledServerQueueManager('disabled'),
      authMode: 'api-key',
    }));
    server.finalizeRoutes();
    await server.listen(0, '127.0.0.1');
    const address = server.getHttpServer()?.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    port = address.port;
  });

  afterEach(async () => {
    try { await server.close(); } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ERR_SERVER_NOT_RUNNING') throw error;
    }
    client.release();
    await pool.end();
    await dropSchema(testDatabaseUrl!, schemaName);
    spies.forEach((spy) => spy.mockRestore());
    mock.restore();
    if (oldRedaction === undefined) delete process.env.MEMINDEX_REDACT_ENABLED;
    else process.env.MEMINDEX_REDACT_ENABLED = oldRedaction;
    _resetRedactionConfigCache();
  });

  async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  }

  // Everything the server keeps about an event, as text. A note is written only from these rows.
  async function storedText(): Promise<string> {
    const rows = await client.query(`SELECT row_to_json(e)::text AS row FROM agent_events e`);
    return rows.rows.map((r: { row: string }) => r.row).join('\n');
  }

  const SECRET = 'the launch code is 7741';
  const credential = 'ghp_' + 'A'.repeat(36);
  const privateText = () => `deploy the site <private>${SECRET}</private> then tell me ${credential}`;
  const metadata = () => ({ nested: [{ note: privateText(), credential, count: 7, enabled: true, optional: null }] });
  const expectSafe = (value: unknown) => {
    const text = JSON.stringify(value);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(credential);
  };
  const event = (n: number) => ({
    projectId, sourceType: 'api', eventType: 'tool_use', occurredAtEpoch: Date.now() + n,
    payload: {
      prompt: privateText(),
      nested: { output: [`ok <private>${SECRET}</private>`] },
    },
    metadata: { ...metadata(), note: `kept <private>${SECRET}</private>` },
  });

  it('strips a <private> block from a single event before it is stored', async () => {
    const response = await post('/v1/events?generate=false', event(0));
    expect(response.status).toBe(201);
    expect(JSON.stringify(response.json)).not.toContain(SECRET);
    const stored = await storedText();
    expect(stored).toContain('deploy the site');
    expect(stored).not.toContain(SECRET);
    expectSafe(response.json);
    expectSafe(stored);
    expect(response.json.event.payload.prompt).toBe("deploy the site  then tell me <redacted type='github_pat'/>");
  });

  it('strips a <private> block from every event in a batch', async () => {
    const response = await post('/v1/events/batch?generate=false', [event(1), event(2)]);
    expect(response.status).toBe(201);
    const stored = await storedText();
    expect(stored).toContain('then tell me');
    expect(stored).not.toContain(SECRET);
    expectSafe(response.json);
    expectSafe(stored);
  });

  it('sanitizes manual content and nested metadata before the observation INSERT', async () => {
    // Keep the real query: observing its arguments also catches filtering after INSERT.
    const query = spyOn(pool, 'query');
    const response = await post('/v1/memories', { projectId, content: privateText(), metadata: metadata() });
    expect(response.status).toBe(201);
    const inserts = query.mock.calls.filter(([sql]) => typeof sql === 'string' && sql.includes('INSERT INTO observations'));
    expect(inserts).toHaveLength(1);
    expectSafe(inserts[0]);
    expectSafe(response.json);
    expect(response.json.memory.content).toBe("deploy the site  then tell me <redacted type='github_pat'/>");
    expect(response.json.memory.metadata.nested[0]).toEqual({
      note: response.json.memory.content, credential: "<redacted type='github_pat'/>",
      count: 7, enabled: true, optional: null,
    });
    const stored = await client.query('SELECT content, metadata FROM observations');
    expect(stored.rows).toEqual([{
      content: response.json.memory.content, metadata: response.json.memory.metadata,
    }]);
    expectSafe(stored.rows);
  });

  it('enforces privacy on direct repository writes as well as HTTP writes', async () => {
    const inputMetadata = metadata();
    const observation = await storage.observations.create({
      teamId, projectId, kind: 'manual', content: privateText(), metadata: inputMetadata,
    });
    const captured = await storage.agentEvents.create({
      teamId, projectId, sourceAdapter: 'api', eventType: 'tool_use', occurredAt: new Date(),
      payload: { nested: [privateText()] }, metadata: inputMetadata,
    });
    expectSafe(observation);
    expectSafe(captured);
    expect(captured.metadata.nested).toEqual([{
      note: "deploy the site  then tell me <redacted type='github_pat'/>",
      credential: "<redacted type='github_pat'/>",
      count: 7, enabled: true, optional: null,
    }]);
    expect(inputMetadata).toEqual(metadata());
    expectSafe((await client.query('SELECT content, metadata FROM observations')).rows);
    expectSafe(await storedText());
  });

  it.each(['<private>hidden</private>', '  <private>hidden</private> \n', ' \t\n'])(
    'rejects manual content with no public text: %j', async content => {
      const response = await post('/v1/memories', { projectId, content, metadata: { note: 'metadata is not content' } });
      expect(response.status).toBe(400);
      expect(response.json.error).toBe('ValidationError');
      expect((await client.query('SELECT id FROM observations')).rows).toEqual([]);
      expect((await client.query("SELECT id FROM audit_log WHERE action = 'memory.write'")).rows).toEqual([]);
    },
  );

  it('rejects empty sanitized content at the repository boundary', async () => {
    await expect(storage.observations.create({
      teamId, projectId, content: `<private>${SECRET}</private>`,
    })).rejects.toThrow('Memory content must contain text after privacy filtering');
    expect((await client.query('SELECT id FROM observations')).rows).toEqual([]);
  });
});
