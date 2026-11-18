import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import http from 'node:http';
import { ServerService } from '../../src/server/runtime/ServerService.js';
import {
  DisabledServerGenerationWorkerManager,
  DisabledServerQueueManager,
} from '../../src/server/runtime/types.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresStorageRepositories,
} from '../../src/storage/postgres/index.js';
import type { TeamRole } from '../../src/server/auth/permissions.js';
import { logger } from '../../src/utils/logger.js';
import { createIsolatedSchema, dropSchema, newApiKey, poolForSchema } from '../sdk/pg-isolation.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('team members', () => {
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
  const spies: ReturnType<typeof spyOn>[] = [];

  async function call(method: string, path: string, key: string | null, body?: unknown): Promise<{ status: number; json: any }> {
    const headers: Record<string, string> = {};
    if (key) headers.Authorization = `Bearer ${key}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  }

  interface Team { id: string; projectId: string; ownerKey: string; ownerId: string }

  async function newTeam(): Promise<Team> {
    const team = await repos.teams.create({ name: `t-${randomUUID().slice(0, 6)}` });
    const project = await repos.projects.create({ teamId: team.id, name: 'p' });
    const ownerId = `owner-${randomUUID().slice(0, 6)}@example.com`;
    await repos.teams.addMember({ teamId: team.id, userId: ownerId, role: 'owner' });
    const key = newApiKey();
    await repos.auth.createApiKey({ keyHash: key.hash, teamId: team.id, actorId: ownerId, scopes: ['memories:read', 'memories:write'] });
    return { id: team.id, projectId: project.id, ownerKey: key.raw, ownerId };
  }

  async function join(team: Team, role: TeamRole, inviterKey = team.ownerKey): Promise<{ userId: string; key: string; keyId: string }> {
    const email = `m-${randomUUID().slice(0, 8)}@example.com`;
    const invited = await call('POST', '/v1/members/invites', inviterKey, { email, role });
    expect(invited.status).toBe(201);
    const accepted = await call('POST', '/v1/invites/accept', null, { token: invited.json.token });
    expect(accepted.status).toBe(201);
    return { userId: email, key: accepted.json.apiKey, keyId: accepted.json.keyId };
  }

  const write = (team: Team, key: string) =>
    call('POST', '/v1/memories', key, { projectId: team.projectId, content: `note ${randomUUID()}` });
  const read = (team: Team, key: string) =>
    call('POST', '/v1/search', key, { projectId: team.projectId, query: 'note' });

  async function auditRows(teamId: string, action: string) {
    const r = await dbPool.query(
      'SELECT actor_id, api_key_id, resource_id, details FROM audit_log WHERE team_id = $1 AND action = $2 ORDER BY created_at',
      [teamId, action],
    );
    return r.rows as { actor_id: string | null; api_key_id: string | null; resource_id: string | null; details: any }[];
  }

  beforeAll(async () => {
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      spies.push(spyOn(logger, level).mockImplementation(() => {}));
    }
    schemaName = await createIsolatedSchema(DATABASE_URL!, 'team_members');
    dbPool = poolForSchema(DATABASE_URL!, schemaName);
    servicePool = poolForSchema(DATABASE_URL!, schemaName);
    await bootstrapServerPostgresSchema(dbPool);
    repos = createPostgresStorageRepositories(dbPool);
    service = new ServerService({
      graph: {
        runtime: 'server-beta',
        postgres: {
          pool: servicePool as never,
          bootstrap: { initialized: true, schemaVersion: 2, appliedAt: new Date().toISOString() },
        },
        authMode: 'api-key',
        queueManager: new DisabledServerQueueManager('team members test'),
        generationWorkerManager: new DisabledServerGenerationWorkerManager('team members test'),
      },
      port: 0,
      host: '127.0.0.1',
      persistRuntimeState: false,
    });
    await service.start();
    base = `http://127.0.0.1:${service.getRuntimeState().port}`;
  }, 60_000);

  afterAll(async () => {
    await service?.stop();
    await dbPool?.end();
    await dropSchema(DATABASE_URL!, schemaName);
    spies.forEach(s => s.mockRestore());
  });

  it('invite, accept, list: the new member works with exactly their role, and every step is audited with its actor', async () => {
    const team = await newTeam();
    const email = `joiner-${randomUUID().slice(0, 8)}@example.com`;
    const invited = await call('POST', '/v1/members/invites', team.ownerKey, { email: email.toUpperCase(), role: 'viewer', expiresInDays: 2 });
    expect(invited.status).toBe(201);
    expect(invited.json.invite).toMatchObject({ email, role: 'viewer' });
    expect(invited.json.token).toMatch(/^inv_/);
    const expiresIn = Date.parse(invited.json.invite.expiresAt) - Date.now();
    expect(expiresIn).toBeGreaterThan(47 * 3600_000);
    expect(expiresIn).toBeLessThanOrEqual(48 * 3600_000);
    const stored = await dbPool.query('SELECT token_hash FROM team_invites WHERE email = $1', [email]);
    expect(JSON.stringify(stored.rows)).not.toContain(invited.json.token);

    const accepted = await call('POST', '/v1/invites/accept', null, { token: invited.json.token });
    expect(accepted.status).toBe(201);
    expect(accepted.json.member).toMatchObject({ userId: email, role: 'viewer' });
    expect(accepted.json.apiKey).toMatch(/^mi_[a-f0-9]{48}$/);
    const storedKey = (await dbPool.query('SELECT key_hash, key_prefix FROM api_keys WHERE id = $1', [accepted.json.keyId])).rows[0];
    expect(storedKey.key_hash).toStartWith('scrypt$');
    expect(storedKey.key_prefix).toBe(accepted.json.apiKey.slice(0, 10));

    expect(accepted.json.connectCommand).toContain(accepted.json.apiKey);
    expect((await read(team, accepted.json.apiKey)).status).toBe(200);
    expect((await write(team, accepted.json.apiKey)).status).toBe(403);
    expect((await call('POST', '/v1/invites/accept', null, { token: invited.json.token })).status).toBe(404);

    const listed = await call('GET', '/v1/members', team.ownerKey);
    expect(listed.status).toBe(200);
    expect(listed.json.members.map((m: { userId: string; role: string }) => [m.userId, m.role]).sort())
      .toEqual([[email, 'viewer'], [team.ownerId, 'owner']].sort());

    const invitedAudit = await auditRows(team.id, 'member.invited');
    expect(invitedAudit).toHaveLength(1);
    expect(invitedAudit[0]).toMatchObject({ actor_id: team.ownerId, details: expect.objectContaining({ email, role: 'viewer' }) });
    expect(await auditRows(team.id, 'member.joined')).toEqual([
      expect.objectContaining({ actor_id: email, resource_id: email }),
    ]);
    expect(await auditRows(team.id, 'api_key.created')).toEqual([
      expect.objectContaining({ actor_id: email, resource_id: accepted.json.keyId }),
    ]);
  });

  it('an unusable Host cannot consume an invite or mint its key', async () => {
    const savedPublicUrl = process.env.MEMINDEX_PUBLIC_URL;
    delete process.env.MEMINDEX_PUBLIC_URL;
    try {
      const team = await newTeam();
      const email = `host-${randomUUID()}@example.com`;
      const invited = await call('POST', '/v1/members/invites', team.ownerKey, { email });
      expect(invited.status).toBe(201);
      const before = (await dbPool.query('SELECT COUNT(*)::int AS count FROM api_keys')).rows;
      const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(`${base}/v1/invites/accept`, {
          method: 'POST', headers: { Host: 'evil.example with-space', 'Content-Type': 'application/json' },
        }, res => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        });
        req.on('error', reject);
        req.end(JSON.stringify({ token: invited.json.token }));
      });
      expect(response.status).toBe(400);
      expect(JSON.parse(response.body).error).toBe('InvalidHost');
      expect((await dbPool.query('SELECT COUNT(*)::int AS count FROM api_keys')).rows).toEqual(before);
      expect((await call('POST', '/v1/invites/accept', null, { token: invited.json.token })).status).toBe(201);
    } finally {
      if (savedPublicUrl === undefined) delete process.env.MEMINDEX_PUBLIC_URL;
      else process.env.MEMINDEX_PUBLIC_URL = savedPublicUrl;
    }
  });

  it('inviting someone who is already a member is refused', async () => {
    const team = await newTeam();
    const res = await call('POST', '/v1/members/invites', team.ownerKey, { email: team.ownerId, role: 'member' });
    expect(res.status).toBe(409);
  });

  it('a role change applies on the next request, both ways, and is audited', async () => {
    const team = await newTeam();
    const m = await join(team, 'member');
    expect((await write(team, m.key)).status).toBe(201);
    const down = await call('PATCH', `/v1/members/${encodeURIComponent(m.userId)}`, team.ownerKey, { role: 'viewer' });
    expect(down.status).toBe(200);
    expect(down.json).toMatchObject({ member: { userId: m.userId, role: 'viewer' }, previousRole: 'member' });
    expect((await write(team, m.key)).status).toBe(403);
    expect((await read(team, m.key)).status).toBe(200);
    expect((await call('PATCH', `/v1/members/${encodeURIComponent(m.userId)}`, team.ownerKey, { role: 'member' })).status).toBe(200);
    expect((await write(team, m.key)).status).toBe(201);
    const audit = await auditRows(team.id, 'member.role_changed');
    expect(audit.map(a => [a.actor_id, a.resource_id, a.details.from, a.details.to])).toEqual([
      [team.ownerId, m.userId, 'member', 'viewer'],
      [team.ownerId, m.userId, 'viewer', 'member'],
    ]);
  });

  it('removing a member cuts them off at once and revokes every key they hold, with an audit row for each', async () => {
    const team = await newTeam();
    const admin = await join(team, 'admin');
    const m = await join(team, 'member');
    const extra = newApiKey();
    await repos.auth.createApiKey({ keyHash: extra.hash, teamId: team.id, actorId: m.userId, scopes: ['memories:read'] });
    expect((await read(team, m.key)).status).toBe(200);

    const removed = await call('DELETE', `/v1/members/${encodeURIComponent(m.userId)}`, admin.key);
    expect(removed.status).toBe(200);
    expect(removed.json.revokedKeyIds).toHaveLength(2);
    expect((await read(team, m.key)).status).toBe(403);
    expect((await read(team, extra.raw)).status).toBe(403);
    const live = await dbPool.query('SELECT count(*)::int AS n FROM api_keys WHERE actor_id = $1 AND revoked_at IS NULL', [m.userId]);
    expect(live.rows[0].n).toBe(0);
    expect(await auditRows(team.id, 'member.removed')).toEqual([
      expect.objectContaining({ actor_id: admin.userId, resource_id: m.userId }),
    ]);
    const revokedAudit = await auditRows(team.id, 'api_key.revoked');
    expect(revokedAudit.map(a => a.resource_id).sort()).toEqual([...removed.json.revokedKeyIds].sort());
    expect(revokedAudit.every(a => a.actor_id === admin.userId)).toBe(true);
    expect((await call('DELETE', `/v1/members/${encodeURIComponent(m.userId)}`, admin.key)).status).toBe(404);
  });

  it('removing a member also spends any invite still open for them', async () => {
    const team = await newTeam();
    const email = `twice-${randomUUID().slice(0, 8)}@example.com`;
    const first = await call('POST', '/v1/members/invites', team.ownerKey, { email, role: 'member' });
    const second = await call('POST', '/v1/members/invites', team.ownerKey, { email, role: 'member' });
    const third = await call('POST', '/v1/members/invites', team.ownerKey, { email, role: 'member' });
    expect([first.status, second.status, third.status]).toEqual([201, 201, 201]);
    expect((await call('POST', '/v1/invites/accept', null, { token: first.json.token })).status).toBe(201);
    expect((await call('POST', '/v1/invites/accept', null, { token: second.json.token })).status).toBe(404);
    expect((await call('POST', '/v1/members/invites', team.ownerKey, { email, role: 'member' })).status).toBe(409);
    await dbPool.query(
      `INSERT INTO team_invites (id, team_id, token_hash, email, role, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, 'member', 'test', now() + interval '1 day')`,
      [randomUUID(), team.id, newApiKey().hash, email],
    );
    const removed = await call('DELETE', `/v1/members/${encodeURIComponent(email)}`, team.ownerKey);
    expect(removed.status).toBe(200);
    const open = await dbPool.query(
      'SELECT count(*)::int AS n FROM team_invites WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL',
      [email],
    );
    expect(open.rows[0].n).toBe(0);
    expect((await call('POST', '/v1/invites/accept', null, { token: third.json.token })).status).toBe(404);
  });

  it('an invite stops working when its sender is removed or loses the right to invite', async () => {
    const team = await newTeam();
    const removedAdmin = await join(team, 'admin');
    const demotedAdmin = await join(team, 'admin');
    const send = async (key: string) =>
      (await call('POST', '/v1/members/invites', key, { email: `alt-${randomUUID().slice(0, 8)}@example.com`, role: 'admin' })).json.token as string;
    const fromRemoved = await send(removedAdmin.key);
    const fromDemoted = await send(demotedAdmin.key);
    const fromDemotedAgain = await send(demotedAdmin.key);
    expect((await call('DELETE', `/v1/members/${encodeURIComponent(removedAdmin.userId)}`, team.ownerKey)).status).toBe(200);
    expect((await call('PATCH', `/v1/members/${encodeURIComponent(demotedAdmin.userId)}`, team.ownerKey, { role: 'member' })).status).toBe(200);
    expect((await call('POST', '/v1/invites/accept', null, { token: fromRemoved })).status).toBe(404);
    expect((await call('POST', '/v1/invites/accept', null, { token: fromDemoted })).status).toBe(404);
    expect((await call('PATCH', `/v1/members/${encodeURIComponent(demotedAdmin.userId)}`, team.ownerKey, { role: 'admin' })).status).toBe(200);
    expect((await call('POST', '/v1/invites/accept', null, { token: fromDemotedAgain })).status).toBe(201);
    const admins = await dbPool.query(`SELECT count(*)::int AS n FROM team_members WHERE team_id = $1 AND role = 'admin'`, [team.id]);
    expect(admins.rows[0].n).toBe(2);
  });

  it('the last owner can be neither removed nor demoted; with two owners one may go', async () => {
    const team = await newTeam();
    const self = encodeURIComponent(team.ownerId);
    expect((await call('PATCH', `/v1/members/${self}`, team.ownerKey, { role: 'admin' })).status).toBe(409);
    expect((await call('DELETE', `/v1/members/${self}`, team.ownerKey)).status).toBe(409);
    const second = await join(team, 'owner');
    expect((await call('PATCH', `/v1/members/${self}`, second.key, { role: 'admin' })).status).toBe(200);
    expect((await call('DELETE', `/v1/members/${encodeURIComponent(second.userId)}`, second.key)).status).toBe(409);
    const owners = await dbPool.query(`SELECT user_id FROM team_members WHERE team_id = $1 AND role = 'owner'`, [team.id]);
    expect(owners.rows).toEqual([{ user_id: second.userId }]);
  });

  it('two owners demoting each other at the same moment cannot leave the team with none', async () => {
    const team = await newTeam();
    const second = await join(team, 'owner');
    const [a, b] = await Promise.all([
      call('PATCH', `/v1/members/${encodeURIComponent(second.userId)}`, team.ownerKey, { role: 'member' }),
      call('PATCH', `/v1/members/${encodeURIComponent(team.ownerId)}`, second.key, { role: 'member' }),
    ]);
    expect([a.status, b.status].filter(s => s === 200)).toHaveLength(1);
    const owners = await dbPool.query(`SELECT count(*)::int AS n FROM team_members WHERE team_id = $1 AND role = 'owner'`, [team.id]);
    expect(owners.rows[0].n).toBe(1);
  });

  it('an admin can only grant or touch roles up to admin', async () => {
    const team = await newTeam();
    const admin = await join(team, 'admin');
    const m = await join(team, 'member');
    const owner = encodeURIComponent(team.ownerId);
    expect((await call('POST', '/v1/members/invites', admin.key, { email: 'boss@example.com', role: 'owner' })).status).toBe(403);
    expect((await call('PATCH', `/v1/members/${encodeURIComponent(m.userId)}`, admin.key, { role: 'owner' })).status).toBe(403);
    expect((await call('PATCH', `/v1/members/${owner}`, admin.key, { role: 'viewer' })).status).toBe(403);
    expect((await call('DELETE', `/v1/members/${owner}`, admin.key)).status).toBe(403);
    const ownerKeyId = (await dbPool.query('SELECT id FROM api_keys WHERE actor_id = $1', [team.ownerId])).rows[0].id;
    expect((await call('DELETE', `/v1/keys/${ownerKeyId}`, admin.key)).status).toBe(403);
    expect((await read(team, team.ownerKey)).status).toBe(200);
    expect((await call('PATCH', `/v1/members/${encodeURIComponent(m.userId)}`, admin.key, { role: 'admin' })).status).toBe(200);
    expect((await call('POST', '/v1/members/invites', admin.key, { email: `ok-${randomUUID().slice(0, 6)}@example.com`, role: 'admin' })).status).toBe(201);
  });

  it('keys: an admin lists the team\'s keys without secrets and revokes one; revocation applies at once and is audited', async () => {
    const team = await newTeam();
    const admin = await join(team, 'admin');
    const m = await join(team, 'member');
    const minted = await call('POST', '/v1/keys', admin.key, {});
    expect(minted.status).toBe(201);
    const listed = await call('GET', '/v1/keys', admin.key);
    expect(listed.status).toBe(200);
    const ids = listed.json.keys.map((k: { id: string }) => k.id);
    expect(ids).toEqual(expect.arrayContaining([m.keyId, minted.json.id]));
    expect(JSON.stringify(listed.json)).not.toContain('key_hash');
    expect(JSON.stringify(listed.json)).not.toContain(minted.json.apiKey);
    expect(listed.json.keys.find((k: { id: string }) => k.id === minted.json.id).member).toBe(admin.userId);

    expect((await call('DELETE', `/v1/keys/${m.keyId}`, admin.key)).status).toBe(200);
    expect((await read(team, m.key)).status).toBe(403);
    expect((await call('GET', '/v1/members', admin.key)).json.members.map((x: { userId: string }) => x.userId)).toContain(m.userId);
    expect(await auditRows(team.id, 'api_key.revoked')).toEqual([
      expect.objectContaining({ actor_id: admin.userId, resource_id: m.keyId }),
    ]);
    expect((await auditRows(team.id, 'api_key.created')).map(a => [a.actor_id, a.resource_id])).toContainEqual([admin.userId, minted.json.id]);
  });

  describe('bad input', () => {
    const cases: { name: string; method?: string; path: (t: Team) => string; body: (t: Team) => unknown }[] = [
      { name: 'missing email', path: () => '/v1/members/invites', body: () => ({}) },
      ...['', 'not-an-email', `${'a'.repeat(255)}@example.com`].map(email => ({
        name: `invalid email (${email.length} characters)`, path: () => '/v1/members/invites', body: () => ({ email }),
      })),
      ...['superadmin', '', 1, null].map(role => ({
        name: `invalid invite role ${JSON.stringify(role)}`, path: () => '/v1/members/invites',
        body: () => ({ email: 'invalid@example.com', role }),
      })),
      ...[0, -1, 31, 1.5, '7'].map(expiresInDays => ({
        name: `invalid invite expiry ${JSON.stringify(expiresInDays)}`, path: () => '/v1/members/invites',
        body: () => ({ email: 'invalid@example.com', expiresInDays }),
      })),
      ...[{}, { role: 'superadmin' }, { role: null }, { role: 1 }].map(body => ({
        name: `invalid role change ${JSON.stringify(body)}`, method: 'PATCH',
        path: (t: Team) => `/v1/members/${encodeURIComponent(t.ownerId)}`, body: () => body,
      })),
      ...[{}, { token: '' }, { token: 7 }, { token: 'x'.repeat(201) }].map(body => ({
        name: `invalid accept token (${JSON.stringify(body).length} characters)`,
        path: () => '/v1/invites/accept', body: () => body,
      })),
      ...[0, -1, 366, 1.5, '7'].map(expiresInDays => ({
        name: `invalid key expiry ${JSON.stringify(expiresInDays)}`, path: () => '/v1/keys', body: () => ({ expiresInDays }),
      })),
      { name: 'oversized key label', path: () => '/v1/keys', body: () => ({ label: 'x'.repeat(121) }) },
      { name: 'missing session project', path: () => '/v1/sessions/start', body: () => ({}) },
      { name: 'empty memory', path: () => '/v1/memories', body: (t: Team) => ({ projectId: t.projectId, content: '' }) },
      { name: 'reserved generation key', path: () => '/v1/memories', body: (t: Team) => ({ projectId: t.projectId, content: 'note', generationKey: 'generation:forged' }) },
      { name: 'missing event fields', path: () => '/v1/events', body: (t: Team) => ({ projectId: t.projectId }) },
      { name: 'invalid event in batch', path: () => '/v1/events/batch', body: (t: Team) => [
        { projectId: t.projectId, sourceType: 'api', eventType: 'note', payload: {}, occurredAtEpoch: 1 },
        { projectId: t.projectId },
      ] },
      { name: 'negative search limit', path: () => '/v1/search', body: (t: Team) => ({ projectId: t.projectId, query: 'note', limit: -1 }) },
      { name: 'summary limit with a relevance query', path: () => '/v1/context', body: (t: Team) => ({ projectId: t.projectId, query: 'note', summaryLimit: 1 }) },
    ];

    async function snapshot(teamId: string) {
      const rows = [];
      for (const table of ['team_members', 'team_invites', 'server_sessions', 'agent_events', 'observations', 'observation_generation_jobs', 'audit_log', 'api_keys']) {
        rows.push((await dbPool.query(
          `SELECT to_jsonb(t) - 'last_used_at' AS row FROM ${table} t WHERE team_id = $1 ORDER BY (to_jsonb(t) - 'last_used_at')::text`, [teamId],
        )).rows);
      }
      return rows;
    }

    for (const c of cases) {
      it(`rejects ${c.name} without changing stored data`, async () => {
        const team = await newTeam();
        const before = await snapshot(team.id);
        const res = await call(c.method ?? 'POST', c.path(team), team.ownerKey, c.body(team));
        expect(res.status).toBe(400);
        expect(res.json.error).toBe('ValidationError');
        expect(res.json.issues.length).toBeGreaterThan(0);
        expect(await snapshot(team.id)).toEqual(before);
      });
    }
  });

  it('members and viewers cannot manage members or keys', async () => {
    const team = await newTeam();
    const m = await join(team, 'member');
    const v = await join(team, 'viewer');
    for (const who of [m, v]) {
      expect((await call('GET', '/v1/members', who.key)).status).toBe(403);
      expect((await call('POST', '/v1/members/invites', who.key, { email: 'x@example.com', role: 'viewer' })).status).toBe(403);
      expect((await call('DELETE', `/v1/members/${encodeURIComponent(team.ownerId)}`, who.key)).status).toBe(403);
      expect((await call('POST', '/v1/keys', who.key, {})).status).toBe(403);
      expect((await call('GET', '/v1/keys', who.key)).status).toBe(403);
    }
  });
});
