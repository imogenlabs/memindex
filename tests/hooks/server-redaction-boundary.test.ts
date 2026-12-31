import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ServerClient } from '../../src/services/hooks/server-client.js';
import { PostgresObservationRepository } from '../../src/storage/postgres/observations.js';
import { ServerV1PostgresRoutes } from '../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import { DisabledServerQueueManager } from '../../src/server/runtime/types.js';
import type { PostgresPool } from '../../src/storage/postgres/pool.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';

const KEY = `sk-${'FixtureKey123'.repeat(3)}`;
const PASSWORD = 'fixturePassword123';
const keys = ['MEMINDEX_REDACT_ENABLED', 'MEMINDEX_REDACT_GENERIC_ENABLED', 'MEMINDEX_REDACT_DISABLED_BUILTINS', 'MEMINDEX_REDACT_CUSTOM_PATTERNS'] as const;
let original: Array<string | undefined>;

beforeEach(() => {
  original = keys.map(key => process.env[key]);
  process.env.MEMINDEX_REDACT_ENABLED = 'true';
  process.env.MEMINDEX_REDACT_GENERIC_ENABLED = 'true';
  process.env.MEMINDEX_REDACT_DISABLED_BUILTINS = '';
  _resetRedactionConfigCache();
});
afterEach(() => {
  keys.forEach((key, index) => {
    if (original[index] === undefined) delete process.env[key];
    else process.env[key] = original[index];
  });
  _resetRedactionConfigCache();
});

const metadata = () => ({ prompt: `Please inspect ${KEY}`, nested: { password: PASSWORD, note: '  keep whitespace\n' }, private: '<private>hidden</private>' });
const redacted = () => ({ prompt: "Please inspect <redacted type='openai_key'/>", nested: { password: "<redacted type='generic_password'/>", note: '  keep whitespace\n' }, private: '' });

describe('hook capture redaction boundaries', () => {
  it('redacts start metadata and event content before the real HTTP request leaves the hook', async () => {
    const requests: any[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const body = await request.json();
      requests.push(body);
      if (new URL(request.url).pathname === '/v1/sessions/start') return Response.json({ session: { id: 'owned-session' } });
      return Response.json({ event: { id: 'owned-event' } });
    } });
    try {
      const client = new ServerClient({ serverBaseUrl: `http://127.0.0.1:${server.port}`, apiKey: 'memindex_fixture' });
      const input = metadata();
      const start = await client.startSession({ projectId: 'owned-project', contentSessionId: 'owned-session', metadata: input });
      const event = await client.recordEvent({ projectId: 'owned-project', serverSessionId: start.session.id, sourceType: 'hook', eventType: 'tool_use', occurredAtEpoch: Date.now(), payload: input });
      expect(requests.map(body => body.metadata ?? body.payload)).toEqual([redacted(), redacted()]);
      expect(start.session.id).toBe('owned-session');
      expect(event.event.id).toBe('owned-event');
      expect(input).toEqual(metadata());
    } finally { await server.stop(true); }
  });

  it('keeps disabled redaction and disabled builtins while always removing private tags', () => {
    const client = new ServerClient({ serverBaseUrl: 'http://127.0.0.1:1', apiKey: 'memindex_fixture' });
    process.env.MEMINDEX_REDACT_ENABLED = 'false';
    _resetRedactionConfigCache();
    expect(client.buildStartSessionPayload({ projectId: 'p', metadata: metadata() }).metadata).toEqual({ ...metadata(), private: '' });
    expect(client.buildAddObservationPayload({
      projectId: 'p', content: `k <private>h</private> ${KEY}`, metadata: metadata(),
    })).toMatchObject({ content: `k  ${KEY}`, metadata: { ...metadata(), private: '' } });
    process.env.MEMINDEX_REDACT_ENABLED = 'true';
    process.env.MEMINDEX_REDACT_DISABLED_BUILTINS = 'openai_key';
    _resetRedactionConfigCache();
    expect(client.buildStartSessionPayload({ projectId: 'p', metadata: metadata() }).metadata).toEqual({ ...redacted(), prompt: metadata().prompt });
    expect(client.buildAddObservationPayload({ projectId: 'p', content: `k ${KEY}`, metadata: metadata() }))
      .toMatchObject({ content: `k ${KEY}`, metadata: { ...redacted(), prompt: metadata().prompt } });
  });

  it('sanitizes Postgres observation writes and POST /v1/memories, rejecting private-only', async () => {
    const queries: Array<{ sql: string; values: unknown[] }> = [];
    const now = new Date();
    const pool = { async query(sql: string, v: unknown[] = []) {
      queries.push({ sql, values: v });
      if (sql.includes('SELECT id FROM projects')) return { rows: [{ id: 'p' }] };
      if (!sql.includes('INSERT INTO observations')) return { rows: [] };
      return { rows: [{ id: v[0], project_id: v[1], team_id: v[2], server_session_id: v[3], kind: v[4],
        content: v[5], generation_key: v[6], metadata: JSON.parse(String(v[7])), embedding: null,
        created_by_job_id: null, created_at: now, updated_at: now }] };
    } } as unknown as PostgresPool;
    const raw = `keep <private>hidden</private> ${KEY}`;
    const safe = "keep  <redacted type='openai_key'/>";
    await new PostgresObservationRepository(pool)
      .create({ projectId: 'p', teamId: 't', content: raw, metadata: metadata() });
    const ins = queries.find(q => q.sql.includes('INSERT INTO observations'));
    expect([ins?.values[5], JSON.parse(String(ins?.values[7]))]).toEqual([safe, redacted()]);
    queries.length = 0;
    let post!: (req: any, res: any, next: (err?: unknown) => void) => void;
    const app = { use() {}, get() {}, delete() {}, patch() {},
      post(p: string, ...cbs: any[]) { if (p === '/v1/memories') post = cbs.at(-1); } };
    new ServerV1PostgresRoutes({ pool, queueManager: new DisabledServerQueueManager('unit') })
      .setupRoutes(app as any);
    const authContext = { teamId: 't', projectId: 'p', scopes: ['memories:write', 'memories:read'] };
    const call = (body: Record<string, unknown>) => new Promise<{ s: number; b: any }>((ok, fail) => {
      let s = 200;
      const res: any = { status: (c: number) => ((s = c), res), json: (b: unknown) => ok({ s, b }) };
      post({ body, authContext }, res, fail);
    });
    expect(await call({ projectId: 'p', content: '<private>only</private>', generationKey: 'gk-1' }))
      .toMatchObject({ s: 400, b: { error: 'ValidationError' } });
    expect(queries.length).toBe(0);
    const { s, b } = await call({ projectId: 'p', platformSource: 'Cursor IDE', content: raw,
      metadata: { ...metadata(), platformSource: 'stale' } });
    const meta = { ...redacted(), platformSource: 'cursor' };
    expect([s, b.memory.content, b.memory.metadata]).toEqual([201, safe, meta]);
  });

  it('applies custom redaction once before transport for tagged fields', () => {
    process.env.MEMINDEX_REDACT_CUSTOM_PATTERNS = JSON.stringify([{ name: 'token', regex: 'token' }]);
    _resetRedactionConfigCache();
    const client = new ServerClient({ serverBaseUrl: 'http://127.0.0.1:1', apiKey: 'memindex_fixture' });
    const input = { note: 'Public <private>hidden</private> token' };
    const expected = { note: "Public  <redacted type='token'/>" };
    expect(client.buildStartSessionPayload({ projectId: 'p', metadata: input }).metadata).toEqual(expected);
    expect(client.buildEventPayload({ projectId: 'p', sourceType: 'hook', eventType: 'tool_use',
      occurredAtEpoch: Date.now(), payload: input }).payload).toEqual(expected);
  });
});
