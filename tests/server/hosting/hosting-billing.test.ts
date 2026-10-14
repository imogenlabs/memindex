// SPDX-License-Identifier: Apache-2.0
//
// AMEM-14: paid hosting end to end against the real server and real Postgres.
// A signed LemonSqueezy test-mode purchase makes a team and a key and emails
// it; a cancellation stops the key and starts a 30-day clock; the sweep (with a
// fake clock) and the customer's "delete now" remove the data.
//
// Postgres-gated like the other server tests: set MEMINDEX_TEST_POSTGRES_URL.

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { ServerService } from '../../../src/server/runtime/ServerService.js';
import { DisabledServerGenerationWorkerManager, DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { PostgresHostingStore } from '../../../src/server/hosting/postgres-store.js';
import { HostingSweeper } from '../../../src/server/hosting/sweep.js';
import { RecordingMailer } from '../../../src/server/hosting/mailer.js';
import { logger } from '../../../src/utils/logger.js';
import { createIsolatedSchema, dropSchema, newApiKey, poolForSchema } from '../../sdk/pg-isolation.js';
import {
  encode, generateSecret, hostingEnv, orderCreated, orderRefunded, sign, subscriptionEvent,
} from './fixtures.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;
const DAY = 86_400_000;

describe('managed hosting purchase (AMEM-14)', () => {
  if (!DATABASE_URL) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let schemaName: string;
  let dbPool: pg.Pool;
  let servicePool: pg.Pool;
  let repos: PostgresStorageRepositories;
  let service: ServerService;
  let base: string;
  let secret: string;
  let now = new Date('2026-10-14T12:00:00Z');
  const mailer = new RecordingMailer();
  const spies: ReturnType<typeof spyOn>[] = [];
  let orderSeq = 5000;

  const graph = (pool: pg.Pool) => ({
    runtime: 'server-beta' as const,
    postgres: { pool: pool as never, bootstrap: { initialized: true, schemaVersion: 1, appliedAt: new Date().toISOString() } },
    authMode: 'api-key' as const,
    queueManager: new DisabledServerQueueManager('hosting test'),
    generationWorkerManager: new DisabledServerGenerationWorkerManager('hosting test'),
  });

  async function startService(env: NodeJS.ProcessEnv, pool: pg.Pool): Promise<ServerService> {
    const s = new ServerService({
      graph: graph(pool), port: 0, host: '127.0.0.1', persistRuntimeState: false,
      hosting: { env, mailer, now: () => now },
    });
    await s.start();
    return s;
  }

  async function webhook(payload: unknown, opts: { signature?: string | null } = {}) {
    const body = encode(payload);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const signature = opts.signature === undefined ? sign(secret, body) : opts.signature;
    if (signature) headers['X-Signature'] = signature;
    const res = await fetch(`${base}/v1/webhooks/lemonsqueezy`, { method: 'POST', headers, body });
    return { status: res.status, json: await res.json() as Record<string, unknown> };
  }

  async function call(method: string, path: string, key: string | null, body?: unknown) {
    const headers: Record<string, string> = {};
    if (key) headers.Authorization = `Bearer ${key}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }

  /** Buys hosting and returns the key from the email plus the ids. */
  async function buy(orderId = String(++orderSeq)) {
    const before = mailer.sent.length;
    const res = await webhook(orderCreated({ orderId, email: `${orderId}@example.test` }));
    expect(res.status).toBe(200);
    expect(mailer.sent.length).toBe(before + 1);
    const text = mailer.sent[mailer.sent.length - 1]!.text;
    const key = text.match(/cmem_[0-9a-f]{48}/)![0];
    const acct = (await dbPool.query('SELECT * FROM hosting_accounts WHERE order_id = $1', [orderId])).rows[0];
    const project = (await dbPool.query('SELECT id FROM projects WHERE team_id = $1', [acct.team_id])).rows[0];
    return { orderId, key, teamId: acct.team_id as string, projectId: project.id as string, text };
  }

  const count = async (sql: string, args: unknown[] = []) =>
    Number((await dbPool.query(sql, args)).rows[0].n);

  beforeAll(async () => {
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      spies.push(spyOn(logger, level).mockImplementation(() => {}));
    }
    schemaName = await createIsolatedSchema(DATABASE_URL!, 'amem14');
    dbPool = poolForSchema(DATABASE_URL!, schemaName);
    servicePool = poolForSchema(DATABASE_URL!, schemaName);
    await bootstrapServerPostgresSchema(dbPool);
    repos = createPostgresStorageRepositories(dbPool);
    secret = generateSecret();
    service = await startService(hostingEnv(secret), servicePool);
    base = `http://127.0.0.1:${service.getRuntimeState().port}`;
  }, 60_000);

  afterAll(async () => {
    await service?.stop();
    await dbPool?.end();
    await dropSchema(DATABASE_URL!, schemaName);
    spies.forEach(s => s.mockRestore());
  });

  it('AC1: a signed test-mode purchase makes a team, a default project and a working key, and emails it', async () => {
    const bought = await buy();
    expect(mailer.sent.at(-1)!.to).toBe(`${bought.orderId}@example.test`);
    expect(bought.text).toContain('claude mcp add --transport http memindex https://memory.example.test/v1/mcp');
    expect(bought.text).toContain(`"confirm": "${bought.teamId}"`);
    expect(bought.text).toContain(bought.projectId); // the search tools ask for it

    const project = (await dbPool.query('SELECT name FROM projects WHERE team_id = $1', [bought.teamId])).rows;
    expect(project.map(p => p.name)).toEqual(['default']);

    // only the hash is stored
    const keys = (await dbPool.query('SELECT key_hash, scopes, project_id FROM api_keys WHERE team_id = $1', [bought.teamId])).rows;
    expect(keys).toHaveLength(1);
    expect(keys[0].key_hash).toBe(createHash('sha256').update(bought.key).digest('hex'));
    expect(keys[0].scopes).toEqual(['memories:read', 'memories:write']);
    expect(keys[0].project_id).toBeNull();
    const everything = JSON.stringify((await dbPool.query('SELECT * FROM api_keys')).rows)
      + JSON.stringify((await dbPool.query('SELECT * FROM hosting_accounts')).rows);
    expect(everything).not.toContain(bought.key);

    // the key works on the real API, and saves and reads memory
    expect((await call('GET', '/v1/usage', bought.key)).status).toBe(200);
    const saved = await call('POST', '/v1/memories', bought.key, { projectId: bought.projectId, content: 'hosted memory' });
    expect(saved.status).toBe(201);
    const acct = (await dbPool.query('SELECT status, test_mode, email_outcome FROM hosting_accounts WHERE team_id = $1', [bought.teamId])).rows[0];
    expect(acct).toEqual({ status: 'active', test_mode: true, email_outcome: 'sent' });
  });

  it('a duplicate delivery changes nothing: one team, one key, one email', async () => {
    const orderId = String(++orderSeq);
    const payload = orderCreated({ orderId });
    const body = encode(payload);
    const sig = sign(secret, body);
    const emailsBefore = mailer.sent.length;
    const send = () => fetch(`${base}/v1/webhooks/lemonsqueezy`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': sig }, body,
    }).then(async r => ({ status: r.status, json: await r.json() as { outcome: string } }));
    const results = await Promise.all([send(), send(), send()]);
    expect(results.every(r => r.status === 200)).toBe(true);
    expect(results.map(r => r.json.outcome).sort()).toEqual(['created', 'duplicate', 'duplicate']);
    expect(mailer.sent.length).toBe(emailsBefore + 1);
    expect(await count('SELECT count(*) AS n FROM hosting_accounts WHERE order_id = $1', [orderId])).toBe(1);
    const teamId = (await dbPool.query('SELECT team_id FROM hosting_accounts WHERE order_id = $1', [orderId])).rows[0].team_id;
    expect(await count('SELECT count(*) AS n FROM api_keys WHERE team_id = $1', [teamId])).toBe(1);
    // and a later redelivery, after the first finished
    expect((await send()).json.outcome).toBe('duplicate');
    expect(mailer.sent.length).toBe(emailsBefore + 1);
  });

  it('a bad signature makes nothing', async () => {
    const teams = await count('SELECT count(*) AS n FROM teams');
    const emails = mailer.sent.length;
    const body = encode(orderCreated({ orderId: String(++orderSeq) }));
    expect((await webhook(JSON.parse(body), { signature: sign(generateSecret(), body) })).status).toBe(401);
    expect((await webhook(JSON.parse(body), { signature: null })).status).toBe(401);
    expect(await count('SELECT count(*) AS n FROM teams')).toBe(teams);
    expect(mailer.sent.length).toBe(emails);
  });

  it('mail that cannot be sent creates nothing, and the retry succeeds once mail works', async () => {
    const orderId = String(++orderSeq);
    const teams = await count('SELECT count(*) AS n FROM teams');
    mailer.setResult({ sent: false, outcome: 'unconfigured', reason: 'MEMINDEX_RESEND_API_KEY is not set' });
    expect((await webhook(orderCreated({ orderId }))).status).toBe(503);
    expect(await count('SELECT count(*) AS n FROM teams')).toBe(teams);
    expect(await count('SELECT count(*) AS n FROM hosting_accounts WHERE order_id = $1', [orderId])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM hosting_deliveries WHERE delivery_id = $1', [`order_created:${orderId}`])).toBe(0);
    mailer.setResult({ sent: true });
    const retry = await webhook(orderCreated({ orderId }));
    expect(retry.json).toEqual({ outcome: 'created' });
    expect(await count('SELECT count(*) AS n FROM teams')).toBe(teams + 1);
  });

  it('AC2: a cancel keeps the key until the period ends; the expiry stops the key at once and keeps the data', async () => {
    const t = await buy();
    await repos.observations.create({ projectId: t.projectId, teamId: t.teamId, kind: 'manual', content: 'keep me 30 days' });
    await webhook(subscriptionEvent({ event: 'subscription_created', subscriptionId: `s${t.orderId}`, orderId: t.orderId }));

    const cancelled = await webhook(subscriptionEvent({
      event: 'subscription_cancelled', subscriptionId: `s${t.orderId}`, orderId: t.orderId,
      status: 'cancelled', endsAt: new Date(now.getTime() + 20 * DAY).toISOString(),
    }));
    expect(cancelled.json).toEqual({ outcome: 'applied', accountStatus: 'cancelling' });
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(200); // paid until the period ends

    const expired = await webhook(subscriptionEvent({
      event: 'subscription_expired', subscriptionId: `s${t.orderId}`, orderId: t.orderId,
      status: 'expired', updatedAt: '2026-11-03T12:00:00Z',
    }));
    expect(expired.json).toEqual({ outcome: 'applied', accountStatus: 'ended' });
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(403); // the very next request
    expect((await call('POST', '/v1/memories', t.key, { projectId: t.projectId, content: 'x' })).status).toBe(403);

    const acct = (await dbPool.query('SELECT status, ended_at, delete_after FROM hosting_accounts WHERE team_id = $1', [t.teamId])).rows[0];
    expect(acct.status).toBe('ended');
    expect(new Date(acct.delete_after).getTime() - new Date(acct.ended_at).getTime()).toBe(30 * DAY);
    expect(await count('SELECT count(*) AS n FROM observations WHERE team_id = $1', [t.teamId])).toBe(1); // data kept
    expect(await count('SELECT count(*) AS n FROM api_keys WHERE team_id = $1 AND revoked_at IS NULL', [t.teamId])).toBe(0);
  });

  it('a cancel and a resume that both arrive after the old end date leave a paying customer running', async () => {
    const t = await buy();
    const sub = `s${t.orderId}`;
    const cancelled = await webhook(subscriptionEvent({
      event: 'subscription_cancelled', subscriptionId: sub, orderId: t.orderId,
      updatedAt: '2026-10-14T12:10:00Z', endsAt: new Date(now.getTime() - DAY).toISOString(),
    }));
    expect(cancelled.json).toEqual({ outcome: 'applied', accountStatus: 'cancelling' });
    const resumed = await webhook(subscriptionEvent({ event: 'subscription_resumed', subscriptionId: sub, orderId: t.orderId, updatedAt: '2026-10-14T12:20:00Z' }));
    expect(resumed.json).toEqual({ outcome: 'applied', accountStatus: 'active' });
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(200);
    expect((await dbPool.query('SELECT delete_after FROM hosting_accounts WHERE team_id = $1', [t.teamId])).rows[0].delete_after).toBeNull();
  });

  it('a key created after the service ended arrives revoked; one created at the same moment cannot escape the ending', async () => {
    const after = await buy();
    await webhook(subscriptionEvent({ event: 'subscription_expired', subscriptionId: `s${after.orderId}`, orderId: after.orderId }));
    const late = newApiKey();
    await repos.auth.createApiKey({ keyHash: late.hash, teamId: after.teamId, actorId: 't', scopes: ['memories:read', 'memories:write'] });
    expect((await call('GET', '/v1/usage', late.raw)).status).toBe(403);

    // The race: a key insert is open (not yet committed) while the expiry arrives.
    // The expiry must wait for it, and then revoke it too.
    const racing = await buy();
    const racer = newApiKey();
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO api_keys (id, key_hash, team_id, actor_id, scopes) VALUES ($1, $2, $3, 't', '["memories:read"]'::jsonb)`,
        [`race-${racing.orderId}`, racer.hash, racing.teamId],
      );
      const expiry = webhook(subscriptionEvent({ event: 'subscription_expired', subscriptionId: `s${racing.orderId}`, orderId: racing.orderId }));
      await new Promise(resolve => setTimeout(resolve, 300));
      await client.query('COMMIT');
      expect((await expiry).json).toEqual({ outcome: 'applied', accountStatus: 'ended' });
    } finally {
      client.release();
    }
    expect(await count('SELECT count(*) AS n FROM api_keys WHERE team_id = $1 AND revoked_at IS NULL', [racing.teamId])).toBe(0);
    expect((await call('GET', '/v1/usage', racer.raw)).status).toBe(403);
  });

  it('a resumed subscription keeps the key; a full refund ends it; a partial refund does not', async () => {
    const t = await buy();
    const sub = `s${t.orderId}`;
    await webhook(subscriptionEvent({ event: 'subscription_cancelled', subscriptionId: sub, orderId: t.orderId, endsAt: new Date(now.getTime() + 9 * DAY).toISOString() }));
    const resumed = await webhook(subscriptionEvent({ event: 'subscription_resumed', subscriptionId: sub, orderId: t.orderId, updatedAt: '2026-10-14T13:00:00Z' }));
    expect(resumed.json).toEqual({ outcome: 'applied', accountStatus: 'active' });
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(200);

    await webhook(orderRefunded(t.orderId, 'partial_refund'));
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(200);
    await webhook(orderRefunded(t.orderId, 'refunded'));
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(403);
  });

  it('a late, older cancellation cannot end a subscription that was resumed after it', async () => {
    const t = await buy();
    const sub = `s${t.orderId}`;
    // the resume (newer) is delivered first, then the older cancellation whose end date is already past
    const resumed = await webhook(subscriptionEvent({ event: 'subscription_resumed', subscriptionId: sub, orderId: t.orderId, updatedAt: '2026-10-14T12:30:00Z' }));
    expect(resumed.json).toMatchObject({ outcome: 'applied' });
    const late = await webhook(subscriptionEvent({
      event: 'subscription_cancelled', subscriptionId: sub, orderId: t.orderId,
      updatedAt: '2026-10-14T12:10:00Z', endsAt: '2026-10-14T11:59:45Z',
    }));
    expect(late.json).toEqual({ outcome: 'stale' });
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(200);
    expect((await dbPool.query('SELECT status FROM hosting_accounts WHERE team_id = $1', [t.teamId])).rows[0].status).toBe('active');
  });

  it('after the service ends, the old key can still delete the kept data, and does nothing else', async () => {
    const t = await buy();
    await repos.observations.create({ projectId: t.projectId, teamId: t.teamId, kind: 'manual', content: 'kept for 30 days' });
    await webhook(subscriptionEvent({ event: 'subscription_expired', subscriptionId: `s${t.orderId}`, orderId: t.orderId, updatedAt: '2026-10-30T00:00:00Z' }));
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(403);
    expect((await call('POST', '/v1/memories', t.key, { projectId: t.projectId, content: 'x' })).status).toBe(403);
    expect((await call('POST', '/v1/account/delete', t.key, { confirm: 'wrong' })).status).toBe(403);
    expect(await count('SELECT count(*) AS n FROM observations WHERE team_id = $1', [t.teamId])).toBe(1);
    expect((await call('POST', '/v1/account/delete', t.key, { confirm: t.teamId })).status).toBe(200);
    expect(await count('SELECT count(*) AS n FROM observations WHERE team_id = $1', [t.teamId])).toBe(0);
  });

  it('a key the customer revoked on purpose is not brought back by the delete route', async () => {
    const t = await buy();
    await dbPool.query('UPDATE api_keys SET revoked_at = now() WHERE team_id = $1', [t.teamId]);
    expect((await call('POST', '/v1/account/delete', t.key, { confirm: t.teamId })).status).toBe(403);
    expect(await count('SELECT count(*) AS n FROM teams WHERE id = $1', [t.teamId])).toBe(1);
  });

  it('a full refund ends the service even when the subscription\'s newer cancellation arrived first', async () => {
    const t = await buy();
    const sub = `s${t.orderId}`;
    await webhook(subscriptionEvent({
      event: 'subscription_cancelled', subscriptionId: sub, orderId: t.orderId,
      updatedAt: '2026-10-16T00:00:00Z', endsAt: new Date(now.getTime() + 9 * DAY).toISOString(),
    }));
    const refund = await webhook(orderRefunded(t.orderId, 'refunded')); // updated_at 2026-10-15, older than the cancel
    expect(refund.json).toEqual({ outcome: 'applied', accountStatus: 'ended' });
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(403);
  });

  it('a lifecycle event for an order that never arrived is not accepted (so it is retried)', async () => {
    const res = await webhook(subscriptionEvent({ event: 'subscription_expired', subscriptionId: 's-none', orderId: '99999999' }));
    expect(res.status).toBe(503);
    expect(await count(`SELECT count(*) AS n FROM hosting_deliveries WHERE event_name = 'subscription_expired' AND delivery_id LIKE '%s-none%'`)).toBe(0);
  });

  it('AC2: after 30 days the sweep deletes the team\'s data, and nothing of anyone else\'s', async () => {
    const gone = await buy();
    const other = await buy();
    for (const t of [gone, other]) {
      await repos.observations.create({ projectId: t.projectId, teamId: t.teamId, kind: 'manual', content: `data of ${t.orderId}` });
      await repos.agentEvents.create({ projectId: t.projectId, teamId: t.teamId, sourceAdapter: 'api', eventType: 'tool_use', payload: { n: 1 }, occurredAt: new Date() });
      await repos.usage.record({ teamId: t.teamId, projectId: t.projectId, kind: 'request', quantity: 1 });
    }
    await webhook(subscriptionEvent({ event: 'subscription_expired', subscriptionId: `s${gone.orderId}`, orderId: gone.orderId }));
    await webhook(subscriptionEvent({ event: 'subscription_expired', subscriptionId: `s${other.orderId}`, orderId: other.orderId }));
    const endedAt = now;

    const sweeper = new HostingSweeper(new PostgresHostingStore(dbPool as never));
    // day 29: both still kept
    expect(await sweeper.sweepOnce(new Date(endedAt.getTime() + 29 * DAY))).toEqual([]);
    expect(await count('SELECT count(*) AS n FROM observations WHERE team_id = $1', [gone.teamId])).toBe(1);

    // a customer who comes back and is still paying is not swept: only ended accounts are
    const live = await buy();
    await repos.observations.create({ projectId: live.projectId, teamId: live.teamId, kind: 'manual', content: 'paying customer' });

    // day 31: every account ended today is due (earlier tests ended some too), the live one stays
    const swept = await sweeper.sweepOnce(new Date(endedAt.getTime() + 31 * DAY));
    expect(swept).toContain(gone.teamId);
    expect(swept).toContain(other.teamId);
    expect(swept).not.toContain(live.teamId);
    expect(await count('SELECT count(*) AS n FROM teams WHERE id = ANY($1)', [[gone.teamId, other.teamId]])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM observations WHERE team_id = $1', [live.teamId])).toBe(1);
    expect((await call('GET', '/v1/usage', live.key)).status).toBe(200);

    // the record that it happened stays, without the buyer's address
    const rec = (await dbPool.query('SELECT status, email, team_id, deleted_at FROM hosting_accounts WHERE order_id = $1', [gone.orderId])).rows[0];
    expect(rec.status).toBe('deleted');
    expect(rec.email).toBeNull();
    expect(rec.team_id).toBeNull();
    expect(new Date(rec.deleted_at).getTime()).toBe(endedAt.getTime() + 31 * DAY);
    // running it again finds nothing
    expect(await sweeper.sweepOnce(new Date(endedAt.getTime() + 40 * DAY))).toEqual([]);
  });

  it('deleting a team leaves no row of it in any table', async () => {
    const t = await buy();
    await repos.observations.create({ projectId: t.projectId, teamId: t.teamId, kind: 'manual', content: 'x' });
    await repos.usage.record({ teamId: t.teamId, projectId: t.projectId, kind: 'request', quantity: 1 });
    // an audit entry that names a project: the case that blocks a plain team delete
    // a session-summary job, which needs its session and breaks a plain cascade
    const session = await repos.sessions.create({ projectId: t.projectId, teamId: t.teamId, externalSessionId: 'ext-1', contentSessionId: 'content-1' });
    await repos.observationGenerationJobs.create({
      projectId: t.projectId, teamId: t.teamId, sourceType: 'session_summary', sourceId: session.id,
      serverSessionId: session.id, jobType: 'summary',
    });
    await repos.auth.createAuditLog({ teamId: t.teamId, projectId: t.projectId, actorId: 't', action: 'event.received', resourceType: 'agent_event' });
    const res = await call('POST', '/v1/account/delete', t.key, { confirm: t.teamId });
    expect(res.status).toBe(200);
    const tables = (await dbPool.query(
      `SELECT table_name FROM information_schema.columns
        WHERE table_schema = $1 AND column_name = 'team_id' AND table_name <> 'hosting_accounts'`, [schemaName],
    )).rows.map(r => r.table_name as string);
    expect(tables.length).toBeGreaterThan(5);
    for (const table of tables) {
      expect(await count(`SELECT count(*) AS n FROM "${table}" WHERE team_id = $1`, [t.teamId])).toBe(0);
    }
  });

  it('AC2: the customer can delete everything at once with their own team-wide key', async () => {
    const t = await buy();
    const bystander = await buy();
    await repos.observations.create({ projectId: t.projectId, teamId: t.teamId, kind: 'manual', content: 'mine' });
    await repos.observations.create({ projectId: bystander.projectId, teamId: bystander.teamId, kind: 'manual', content: 'not mine' });

    // refused: no confirmation, a wrong id, someone else's id, a read-only key, a project key
    expect((await call('POST', '/v1/account/delete', t.key, {})).status).toBe(403);
    expect((await call('POST', '/v1/account/delete', t.key, { confirm: 'nope' })).status).toBe(403);
    expect((await call('POST', '/v1/account/delete', t.key, { confirm: bystander.teamId })).status).toBe(403);
    expect((await call('POST', '/v1/account/delete', null, { confirm: t.teamId })).status).toBe(401);
    const readOnly = newApiKey();
    await repos.auth.createApiKey({ keyHash: readOnly.hash, teamId: t.teamId, actorId: 't', scopes: ['memories:read'] });
    expect((await call('POST', '/v1/account/delete', readOnly.raw, { confirm: t.teamId })).status).toBe(403);
    const projectKey = newApiKey();
    await repos.auth.createApiKey({ keyHash: projectKey.hash, teamId: t.teamId, projectId: t.projectId, actorId: 't', scopes: ['memories:read', 'memories:write'] });
    expect((await call('POST', '/v1/account/delete', projectKey.raw, { confirm: t.teamId })).status).toBe(403);
    expect(await count('SELECT count(*) AS n FROM observations WHERE team_id = $1', [t.teamId])).toBe(1);
    // a stranger's key against this team, and this team's key against the stranger's, both refused
    expect((await call('POST', '/v1/account/delete', bystander.key, { confirm: t.teamId })).status).toBe(403);
    expect(await count('SELECT count(*) AS n FROM teams WHERE id = $1', [t.teamId])).toBe(1);

    const done = await call('POST', '/v1/account/delete', t.key, { confirm: t.teamId });
    expect(done.status).toBe(200);
    expect(JSON.parse(done.text)).toEqual({ deleted: true });
    expect(await count('SELECT count(*) AS n FROM teams WHERE id = $1', [t.teamId])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM observations WHERE team_id = $1', [t.teamId])).toBe(0);
    expect((await call('GET', '/v1/usage', t.key)).status).toBe(403);
    expect((await dbPool.query('SELECT status, email FROM hosting_accounts WHERE order_id = $1', [t.orderId])).rows[0])
      .toEqual({ status: 'deleted', email: null });
    // the bystander is untouched
    expect(await count('SELECT count(*) AS n FROM observations WHERE team_id = $1', [bystander.teamId])).toBe(1);
    expect((await call('GET', '/v1/usage', bystander.key)).status).toBe(200);
  });

  it('AC3: with the switch off the webhook is a 404 and makes nothing; a bad switch stops the server starting', async () => {
    const offPool = poolForSchema(DATABASE_URL!, schemaName);
    const off = await startService({}, offPool);
    try {
      const offBase = `http://127.0.0.1:${off.getRuntimeState().port}`;
      const body = encode(orderCreated({ orderId: String(++orderSeq) }));
      const teams = await count('SELECT count(*) AS n FROM teams');
      const res = await fetch(`${offBase}/v1/webhooks/lemonsqueezy`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': sign(secret, body) }, body,
      });
      expect(res.status).toBe(404);
      expect(await count('SELECT count(*) AS n FROM teams')).toBe(teams);
    } finally {
      await off.stop();
    }

    const livePool = poolForSchema(DATABASE_URL!, schemaName);
    const refused = new ServerService({
      graph: graph(livePool), port: 0, host: '127.0.0.1', persistRuntimeState: false,
      hosting: { env: hostingEnv(secret, { MEMINDEX_HOSTING_BILLING: 'live' }), mailer, now: () => now },
    });
    await expect(refused.start()).rejects.toThrow(/LIVE_CONFIRMED/);
    await livePool.end();
  });
});
