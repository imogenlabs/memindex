// SPDX-License-Identifier: Apache-2.0
//
// AMEM-13: prove no hosting customer can read or change another customer's
// memory.
//
// The routes under test are NOT a list written here. They come from the
// running server's own router (ServerService.listRoutes), so a route added
// without a case below, or without an entry in the reviewed allowlist, fails
// "every route has a case". A case that names a route that no longer exists
// fails too.
//
// Each case is thrown at the real server three ways:
//   1. team A's key against team B's ids (cross-team)
//   2. a key limited to A's project 1 against team B's ids
//   3. that same key against A's project 2 (cross-project, same team)
// A call must be refused (403/404) or, for routes that answer from the key's
// own scope (lists, search), return nothing of the victim's. After the sweep
// every row the victim owns must be byte-for-byte what it was before. Revoked,
// expired, missing and read-only keys are swept against the victim's OWN ids
// (the strongest case: the ids are right, only the key is wrong).
//
// Postgres-gated like the other server tests: set MEMINDEX_TEST_POSTGRES_URL.

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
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
import { logger } from '../../src/utils/logger.js';
import { DEFAULT_PLATFORM_SOURCE } from '../../src/shared/platform-source.js';
import { PERMISSIONS, type PermissionAction, type TeamRole } from '../../src/server/auth/permissions.js';
import { createIsolatedSchema, dropSchema, newApiKey, poolForSchema } from '../sdk/pg-isolation.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;

type Verdict = 'refused' | 'scoped';

interface Req {
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Overrides the case verdict for this one request. */
  verdict?: Verdict;
}

interface Victim {
  teamId: string;
  projectId: string;
  sessionId: string;
  /** The session the legacy /api/sessions/* routes resolve from contentSessionId. */
  compatSessionId: string;
  eventId: string;
  jobId: string;
  observationId: string;
  contentSessionId: string;
  canary: string;
  generationKey: string;
  /** AMEM-63: a viewer member of the victim's team, and a key that member holds. */
  memberUserId: string;
  keyId: string;
}

interface Attacker {
  teamId: string;
  /** A project the attacker legitimately owns. */
  projectId: string;
}

interface Case {
  /** AMEM-63: the permission the route must declare (read from the live router). */
  action: PermissionAction;
  /** refused: 403/404. scoped: may answer, but with nothing of the victim's. */
  verdict: Verdict;
  /** Verdict when the victim is a sibling project of the same team. */
  projectVerdict?: Verdict;
  /** The route is team-wide by design; a project key is not asked to be refused. */
  teamWide?: boolean;
  /** The route changes data (a read-only key must be refused). */
  write?: boolean;
  /** Statuses the owner sees on their own ids. */
  ownerStatus?: number[];
  /** What the owner's response must contain (proves the probe can see). */
  ownerSees?: (own: Victim) => string;
  build: (victim: Victim, attacker: Attacker) => Req[];
}

const mcpCall = (name: string, args: Record<string, unknown>): Req => ({
  path: '/v1/mcp',
  headers: { Accept: 'application/json, text/event-stream' },
  body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
});

const eventBody = (projectId: string, extra: Record<string, unknown> = {}) => ({
  projectId,
  sourceType: 'api',
  eventType: 'note',
  occurredAtEpoch: Date.now(),
  payload: { note: 'attacker write' },
  ...extra,
});

// One entry per route the server registers (see "every route has a case").
const CASES: Record<string, Case> = {
  'GET /v1/usage': { action: 'usage.read', verdict: 'scoped', teamWide: true, ownerStatus: [200], build: () => [{ path: '/v1/usage' }] },
  'GET /v1/connect': { action: 'memory.read', verdict: 'scoped', teamWide: true, ownerStatus: [200], build: () => [{ path: '/v1/connect' }] },
  'POST /v1/keys': {
    action: 'key.create', verdict: 'scoped', teamWide: true, write: true, ownerStatus: [201],
    build: () => [{ path: '/v1/keys', body: {} }],
  },
  'POST /v1/events': {
    action: 'memory.write', verdict: 'refused', write: true, ownerStatus: [201],
    build: (v, a) => [
      { path: '/v1/events', body: eventBody(v.projectId) },
      // own project, but pointed at the victim's session
      { path: '/v1/events', body: eventBody(a.projectId, { serverSessionId: v.sessionId }) },
    ],
  },
  'POST /v1/events/batch': {
    action: 'memory.write', verdict: 'refused', write: true, ownerStatus: [201],
    build: (v, a) => [
      { path: '/v1/events/batch', body: [eventBody(v.projectId)] },
      { path: '/v1/events/batch', body: [eventBody(a.projectId, { serverSessionId: v.sessionId })] },
    ],
  },
  'GET /v1/events/:id': {
    action: 'memory.read', verdict: 'refused', ownerStatus: [200], ownerSees: own => own.canary,
    build: v => [{ path: `/v1/events/${v.eventId}` }],
  },
  'GET /v1/events/:id/observations': {
    action: 'memory.read', verdict: 'refused', ownerStatus: [200], ownerSees: own => own.canary,
    build: v => [{ path: `/v1/events/${v.eventId}/observations` }],
  },
  'GET /v1/teams/:teamId/jobs': {
    action: 'memory.read', verdict: 'refused', projectVerdict: 'scoped', ownerStatus: [200],
    build: v => [{ path: `/v1/teams/${v.teamId}/jobs` }],
  },
  'GET /v1/projects/:projectId/jobs': {
    action: 'memory.read', verdict: 'refused', ownerStatus: [200],
    build: v => [{ path: `/v1/projects/${v.projectId}/jobs` }],
  },
  'GET /v1/jobs': { action: 'memory.read', verdict: 'scoped', ownerStatus: [200], build: () => [{ path: '/v1/jobs?limit=100' }] },
  'GET /v1/jobs/:id': {
    action: 'memory.read', verdict: 'refused', ownerStatus: [200],
    build: v => [{ path: `/v1/jobs/${v.jobId}` }],
  },
  'POST /v1/jobs/:id/retry': {
    action: 'memory.write', verdict: 'refused', write: true, ownerStatus: [200],
    build: v => [{ path: `/v1/jobs/${v.jobId}/retry`, body: {} }],
  },
  'POST /v1/jobs/:id/cancel': {
    action: 'memory.write', verdict: 'refused', write: true, ownerStatus: [200],
    build: v => [{ path: `/v1/jobs/${v.jobId}/cancel`, body: {} }],
  },
  'POST /v1/sessions/start': {
    action: 'memory.write', verdict: 'refused', write: true, ownerStatus: [200, 201],
    build: (v, a) => [
      { path: '/v1/sessions/start', body: { projectId: v.projectId } },
      // the attacker's own project, asking for the victim's external session id
      { path: '/v1/sessions/start', body: { projectId: a.projectId, externalSessionId: `ext-${v.canary}` }, verdict: 'scoped' },
    ],
  },
  'GET /v1/sessions/:id': {
    action: 'memory.read', verdict: 'refused', ownerStatus: [200], ownerSees: own => own.canary,
    build: v => [{ path: `/v1/sessions/${v.sessionId}` }],
  },
  'POST /v1/sessions/:id/end': {
    action: 'memory.write', verdict: 'refused', write: true, ownerStatus: [200],
    build: v => [{ path: `/v1/sessions/${v.sessionId}/end`, body: {} }],
  },
  'POST /v1/memories': {
    action: 'memory.write', verdict: 'refused', write: true, ownerStatus: [200, 201],
    build: (v, a) => [
      { path: '/v1/memories', body: { projectId: v.projectId, content: 'attacker write' } },
      { path: '/v1/memories', body: { projectId: a.projectId, content: 'attacker write', serverSessionId: v.sessionId } },
      // the attacker's own project, reusing the victim's idempotency key
      { path: '/v1/memories', body: { projectId: a.projectId, content: 'attacker write', generationKey: v.generationKey }, verdict: 'scoped' },
    ],
  },
  'POST /v1/search': {
    action: 'memory.read', verdict: 'scoped', projectVerdict: 'refused', ownerStatus: [200], ownerSees: own => own.canary,
    build: v => [{ path: '/v1/search', body: { projectId: v.projectId, query: v.canary } }],
  },
  'POST /v1/context': {
    action: 'memory.read', verdict: 'scoped', projectVerdict: 'refused', ownerStatus: [200], ownerSees: own => own.canary,
    build: v => [
      { path: '/v1/context', body: { projectId: v.projectId, query: v.canary } },
      { path: '/v1/context', body: { projectId: v.projectId } },
    ],
  },
  'POST /v1/mcp': {
    action: 'memory.read', verdict: 'scoped', ownerStatus: [200], ownerSees: own => own.canary,
    build: v => [
      mcpCall('search', { projectId: v.projectId, query: v.canary }),
      mcpCall('context', { projectId: v.projectId, query: v.canary }),
      mcpCall('recent', { projectId: v.projectId }),
    ],
  },
  'GET /v1/mcp': {
    action: 'memory.read', verdict: 'scoped', teamWide: true, ownerStatus: [200, 400, 405, 406],
    build: () => [{ path: '/v1/mcp' }],
  },
  'DELETE /v1/memories/:id': {
    action: 'memory.delete', verdict: 'refused', write: true, ownerStatus: [200],
    build: v => [{ path: `/v1/memories/${v.observationId}` }],
  },
  // AMEM-9: queues a reindex of the victim's observation. The queue is the
  // disabled one here, so a 202 for the owner is just the outbox row.
  'POST /v1/observations/:id/reindex': {
    action: 'memory.write', verdict: 'refused', write: true, ownerStatus: [202],
    build: v => [{ path: `/v1/observations/${v.observationId}/reindex`, body: {} }],
  },
  // AMEM-70: the whole export of one project, asked for by id. Without an id
  // it exports the key's own scope, which tests/server/hosted-export.test.ts
  // checks row by row (two calls would differ by their timestamp, which the
  // "guessing ids" comparison would read as a difference).
  'GET /v1/export': {
    action: 'memory.export', verdict: 'refused', ownerStatus: [200], ownerSees: own => own.canary,
    build: v => [{ path: `/v1/export?projectId=${encodeURIComponent(v.projectId)}` }],
  },
  'DELETE /v1/projects/:projectId/memory': {
    action: 'project.purge', verdict: 'refused', write: true, ownerStatus: [200],
    build: v => [{ path: `/v1/projects/${v.projectId}/memory` }],
  },
  'POST /api/sessions/observations': {
    action: 'memory.write', verdict: 'scoped', write: true, ownerStatus: [200], ownerSees: own => own.compatSessionId,
    build: v => [{
      path: '/api/sessions/observations',
      body: { contentSessionId: v.contentSessionId, tool_name: 'Read', tool_input: { note: 'attacker write' } },
    }],
  },
  'POST /api/sessions/summarize': {
    action: 'memory.write', verdict: 'scoped', write: true, ownerStatus: [200], ownerSees: own => own.compatSessionId,
    build: v => [{ path: '/api/sessions/summarize', body: { contentSessionId: v.contentSessionId } }],
  },
  // AMEM-63: members and keys. Team ids never come from the URL, so another
  // team's member or key id is simply not found.
  'GET /v1/members': {
    action: 'member.read', verdict: 'scoped', teamWide: true, ownerStatus: [200], ownerSees: own => own.memberUserId,
    build: () => [{ path: '/v1/members' }],
  },
  'POST /v1/members/invites': {
    action: 'member.manage', verdict: 'scoped', teamWide: true, write: true, ownerStatus: [201],
    build: () => [{ path: '/v1/members/invites', body: { email: `invitee-${randomUUID()}@example.com`, role: 'viewer' } }],
  },
  'PATCH /v1/members/:userId': {
    action: 'member.manage', verdict: 'refused', write: true, ownerStatus: [200], ownerSees: own => own.memberUserId,
    build: v => [{ path: `/v1/members/${encodeURIComponent(v.memberUserId)}`, body: { role: 'member' } }],
  },
  'DELETE /v1/members/:userId': {
    action: 'member.manage', verdict: 'refused', write: true, ownerStatus: [200], ownerSees: own => own.keyId,
    build: v => [{ path: `/v1/members/${encodeURIComponent(v.memberUserId)}` }],
  },
  'GET /v1/keys': {
    action: 'key.read', verdict: 'scoped', teamWide: true, ownerStatus: [200], ownerSees: own => own.keyId,
    build: () => [{ path: '/v1/keys' }],
  },
  'DELETE /v1/keys/:id': {
    action: 'key.revoke', verdict: 'refused', write: true, ownerStatus: [200], ownerSees: own => own.keyId,
    build: v => [{ path: `/v1/keys/${v.keyId}` }],
  },
};

// Routes that take no API key on purpose. Reviewed one by one: none returns,
// or is given, a tenant's data. The "public routes" test calls the ones that
// are safe to call and scans what comes back for every tenant's ids.
const PUBLIC_ROUTES: Record<string, string> = {
  'GET /healthz': 'liveness probe; fixed JSON, no tenant data',
  'GET /v1/info': 'deploy probe; runtime, schema version and aggregate queue depth only',
  'GET /api/health': 'deploy probe; process, dependency and queue health, no tenant data',
  'GET /api/readiness': 'deploy probe; ready or initializing',
  'GET /api/ready': 'boot-phase event stream; process-wide state (open stream, so not called here)',
  'GET /api/version': 'build version string',
  'GET /api/instructions': 'static agent instructions text, same for everyone',
  'GET /': 'viewer shell (static HTML); data comes from the key-checked API',
  'GET <static files>': 'viewer assets; static files shipped with the package',
  'POST /api/admin/restart': 'operator-only: loopback and not proxied (see "admin routes"); never called directly',
  'POST /api/admin/shutdown': 'operator-only: loopback and not proxied (see "admin routes"); never called directly',
  'POST /api/admin/promote': 'operator-only: loopback and not proxied (see "admin routes"); the server runtime is never a worker standby, so it answers 409',
  'GET /api/admin/doctor': 'operator-only: loopback and not proxied (see "admin routes")',
};

// AMEM-63: routes whose credential is not an API key. Each has its own tests below.
const TOKEN_ROUTES: Record<string, string> = {
  'POST /v1/invites/accept': 'redeems a single-use, expiring invite token; see "invite tokens"',
};

// AMEM-63: the permission table, written out by hand. The suite drives every
// route from the server's real table, so this copy is what stops a wrong
// entry in that table from passing quietly: a change to who may do what has
// to be made in both places.
const EXPECTED_PERMISSIONS: Record<PermissionAction, { scope: string; roles: TeamRole[]; teamKeyOnly?: boolean }> = {
  'memory.read': { scope: 'memories:read', roles: ['owner', 'admin', 'member', 'viewer'] },
  'memory.export': { scope: 'memories:read', roles: ['owner', 'admin', 'member', 'viewer'] },
  'usage.read': { scope: 'memories:read', roles: ['owner', 'admin', 'member', 'viewer'] },
  'memory.write': { scope: 'memories:write', roles: ['owner', 'admin', 'member'] },
  'memory.delete': { scope: 'memories:write', roles: ['owner', 'admin', 'member'] },
  'project.purge': { scope: 'memories:write', roles: ['owner', 'admin'] },
  'key.create': { scope: 'memories:write', roles: ['owner', 'admin'] },
  'key.read': { scope: 'memories:read', roles: ['owner', 'admin'], teamKeyOnly: true },
  'key.revoke': { scope: 'memories:write', roles: ['owner', 'admin'], teamKeyOnly: true },
  'member.read': { scope: 'memories:read', roles: ['owner', 'admin'], teamKeyOnly: true },
  'member.manage': { scope: 'memories:write', roles: ['owner', 'admin'], teamKeyOnly: true },
  'billing.manage': { scope: 'memories:write', roles: ['owner'], teamKeyOnly: true },
  'team.delete': { scope: 'memories:write', roles: ['owner'], teamKeyOnly: true },
};

const ROLES: TeamRole[] = ['owner', 'admin', 'member', 'viewer'];
// What the permission guard says when it refuses; a handler's own 403 (a
// project mismatch, a role it cannot touch) says something else.
const GUARD_REFUSALS = ['Your role does not allow this action', 'Invalid API key or insufficient scope'];

describe('tenant isolation (AMEM-13)', () => {
  if (!DATABASE_URL) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  interface Tenant {
    label: string;
    teamId: string;
    p1: Victim;
    p2: Victim;
    keys: {
      team: string; p1: string; readOnly: string; revoked: string; expired: string;
      /** AMEM-63: one team-wide read+write key per role, each held by a member with that role. */
      roles: Record<TeamRole, string>;
      /** A member removed through the API: their key was revoked with them. */
      removed: string;
      /** A member row deleted while their key was left active: only the membership check stands. */
      orphaned: string;
    };
    ownerUserId: string;
  }

  let schemaName: string;
  let servicePool: pg.Pool;
  let dbPool: pg.Pool;
  let repos: PostgresStorageRepositories;
  let service: ServerService;
  let base: string;
  let routes: { method: string; path: string; permission: string | null }[];
  let tenantA: Tenant;
  let tenantB: Tenant;
  const spies: ReturnType<typeof spyOn>[] = [];

  async function http_(req: Req & { method: string; key?: string | null }): Promise<{ status: number; text: string }> {
    const headers: Record<string, string> = { ...(req.headers ?? {}) };
    if (req.key) headers.Authorization = `Bearer ${req.key}`;
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${req.path}`, {
      method: req.method,
      headers,
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, text: await res.text() };
  }

  async function seedProject(teamId: string, label: string, name: string, teamKey: string): Promise<Victim> {
    const canary = `canary-${label}-${name}-${randomUUID().slice(0, 8)}`;
    const project = await repos.projects.create({ teamId, name: `${label}-${name}` });
    const contentSessionId = `content-${canary}`;
    // The legacy routes find a session by contentSessionId as its external id,
    // under the default platform. Seed exactly that, so the probes have a real
    // victim session to (fail to) reach.
    const compat = await repos.sessions.create({
      projectId: project.id,
      teamId,
      externalSessionId: contentSessionId,
      contentSessionId,
      platformSource: DEFAULT_PLATFORM_SOURCE,
      metadata: { note: canary },
    });
    const session = await repos.sessions.create({
      projectId: project.id,
      teamId,
      externalSessionId: `ext-${canary}`,
      contentSessionId,
      metadata: { note: canary },
    });
    const event = await http_({
      method: 'POST', path: '/v1/events', key: teamKey,
      body: eventBody(project.id, { serverSessionId: session.id, payload: { note: canary } }),
    });
    expect(event.status).toBe(201);
    const eventJson = JSON.parse(event.text) as { event: { id: string }; generationJob: { id: string } };
    const generationKey = `gk-${canary}`;
    const memory = await http_({
      method: 'POST', path: '/v1/memories', key: teamKey,
      body: { projectId: project.id, content: `${canary} remembered`, generationKey, serverSessionId: session.id },
    });
    expect(memory.status).toBe(201);
    const observationId = (JSON.parse(memory.text) as { memory: { id: string } }).memory.id;
    await repos.observationSources.addSource({
      observationId, projectId: project.id, teamId,
      sourceType: 'agent_event', sourceId: eventJson.event.id,
    });
    return {
      teamId, projectId: project.id, sessionId: session.id, compatSessionId: compat.id, eventId: eventJson.event.id,
      jobId: eventJson.generationJob.id, observationId, contentSessionId, canary, generationKey,
      memberUserId: '', keyId: '',
    };
  }

  async function seedTenant(label: string): Promise<Tenant> {
    const team = await repos.teams.create({ name: `${label}-team` });
    const ownerUserId = `owner-${label}`;
    await repos.teams.addMember({ teamId: team.id, userId: ownerUserId, role: 'owner' });
    const mint = async (opts: { projectId?: string; scopes: string[]; expiresAt?: Date; actorId?: string }) => {
      const key = newApiKey();
      const created = await repos.auth.createApiKey({
        keyHash: key.hash, teamId: team.id, projectId: opts.projectId ?? null,
        actorId: opts.actorId ?? ownerUserId, scopes: opts.scopes, expiresAt: opts.expiresAt,
      });
      return { ...key, id: created.id };
    };
    const rw = ['memories:read', 'memories:write'];
    const teamKey = await mint({ scopes: rw });
    const p1Seed = await seedProject(team.id, label, 'p1', teamKey.raw);
    const p2Seed = await seedProject(team.id, label, 'p2', teamKey.raw);
    const scoped = await mint({ projectId: p1Seed.projectId, scopes: rw });
    // An OWNER's key that only carries the read scope: the key, not the role, limits it.
    const readOnly = await mint({ scopes: ['memories:read'] });
    const revoked = await mint({ scopes: rw });
    await dbPool.query('UPDATE api_keys SET revoked_at = now() WHERE key_hash = $1', [revoked.hash]);
    const expired = await mint({ scopes: rw, expiresAt: new Date(Date.now() - 60_000) });
    const roleKeys = {} as Record<TeamRole, string>;
    for (const role of ROLES) {
      const userId = `${role}-${label}@example.com`;
      if (role !== 'owner') await repos.teams.addMember({ teamId: team.id, userId, role });
      roleKeys[role] = (await mint({ scopes: rw, actorId: role === 'owner' ? ownerUserId : userId })).raw;
    }
    // The victim member the member/key routes act on: a viewer holding one key.
    const memberUserId = `target-${label}-${randomUUID().slice(0, 8)}@example.com`;
    await repos.teams.addMember({ teamId: team.id, userId: memberUserId, role: 'viewer' });
    const targetKey = await mint({ scopes: ['memories:read'], actorId: memberUserId });
    const removedUserId = `removed-${label}@example.com`;
    await repos.teams.addMember({ teamId: team.id, userId: removedUserId, role: 'member' });
    const removed = await mint({ scopes: rw, actorId: removedUserId });
    const removal = await http_({ method: 'DELETE', path: `/v1/members/${encodeURIComponent(removedUserId)}`, key: teamKey.raw });
    expect(removal.status).toBe(200);
    const orphanedUserId = `orphaned-${label}@example.com`;
    await repos.teams.addMember({ teamId: team.id, userId: orphanedUserId, role: 'admin' });
    const orphaned = await mint({ scopes: rw, actorId: orphanedUserId });
    await dbPool.query('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [team.id, orphanedUserId]);
    const withTeamIds = (v: Victim): Victim => ({ ...v, memberUserId, keyId: targetKey.id });
    return {
      label, teamId: team.id, p1: withTeamIds(p1Seed), p2: withTeamIds(p2Seed), ownerUserId,
      keys: {
        team: teamKey.raw, p1: scoped.raw, readOnly: readOnly.raw, revoked: revoked.raw, expired: expired.raw,
        roles: roleKeys, removed: removed.raw, orphaned: orphaned.raw,
      },
    };
  }

  // Every row the victim owns, as canonical JSON, to compare before and after.
  async function snapshot(scope: { teamId: string; projectId?: string }): Promise<Record<string, unknown[]>> {
    const by = scope.projectId ? 'project_id' : 'team_id';
    const value = scope.projectId ?? scope.teamId;
    const tables: Record<string, string> = {
      server_sessions: `SELECT * FROM server_sessions WHERE ${by} = $1 ORDER BY id`,
      agent_events: `SELECT * FROM agent_events WHERE ${by} = $1 ORDER BY id`,
      observations: `SELECT * FROM observations WHERE ${by} = $1 ORDER BY id`,
      observation_generation_jobs: `SELECT * FROM observation_generation_jobs WHERE ${by} = $1 ORDER BY id`,
      observation_generation_job_events: `SELECT e.* FROM observation_generation_job_events e
        JOIN observation_generation_jobs j ON j.id = e.generation_job_id WHERE j.${by} = $1 ORDER BY e.id`,
      observation_sources: `SELECT s.* FROM observation_sources s
        JOIN observations o ON o.id = s.observation_id WHERE o.${by} = $1 ORDER BY s.id`,
      audit_log: `SELECT * FROM audit_log WHERE ${by} = $1 ORDER BY id`,
    };
    if (!scope.projectId) {
      tables.projects = 'SELECT * FROM projects WHERE team_id = $1 ORDER BY id';
      tables.api_keys = 'SELECT * FROM api_keys WHERE team_id = $1 ORDER BY id';
      tables.usage_events = 'SELECT * FROM usage_events WHERE team_id = $1 ORDER BY id';
      tables.team_members = 'SELECT * FROM team_members WHERE team_id = $1 ORDER BY user_id';
      tables.team_invites = 'SELECT * FROM team_invites WHERE team_id = $1 ORDER BY id';
    }
    const out: Record<string, unknown[]> = {};
    for (const [name, sql] of Object.entries(tables)) {
      out[name] = (await dbPool.query(sql, [value])).rows;
    }
    return out;
  }

  const ghost = (): Victim => ({
    teamId: `ghost-team-${randomUUID()}`, projectId: `ghost-project-${randomUUID()}`,
    sessionId: randomUUID(), compatSessionId: randomUUID(), eventId: randomUUID(), jobId: randomUUID(), observationId: randomUUID(),
    contentSessionId: `ghost-content-${randomUUID()}`,
    canary: `ghost-canary-${randomUUID()}`, generationKey: `ghost-gk-${randomUUID()}`,
    memberUserId: `ghost-member-${randomUUID()}`, keyId: randomUUID(),
  });

  const markersOf = (v: Victim): string[] =>
    [v.projectId, v.sessionId, v.compatSessionId, v.eventId, v.jobId, v.observationId, v.canary, v.generationKey,
      v.memberUserId, v.keyId];

  // Ids the attacker typed into the request are allowed to come back; anything
  // else of the victim's is a leak.
  function leaks(victim: Victim, sent: Req, text: string): string[] {
    const typed = JSON.stringify([sent.path, sent.body ?? null]);
    return markersOf(victim).filter(m => !typed.includes(m) && text.includes(m));
  }

  const normalise = (text: string): string => text.replace(/"requestId":"[^"]*"/g, '"requestId":"-"');

  function methodAndPath(key: string): { method: string; pattern: string } {
    const [method, ...rest] = key.split(' ');
    return { method: method!, pattern: rest.join(' ') };
  }

  beforeAll(async () => {
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      spies.push(spyOn(logger, level).mockImplementation(() => {}));
    }
    schemaName = await createIsolatedSchema(DATABASE_URL!, 'amem13');
    dbPool = poolForSchema(DATABASE_URL!, schemaName);
    servicePool = poolForSchema(DATABASE_URL!, schemaName);
    await bootstrapServerPostgresSchema(dbPool);
    repos = createPostgresStorageRepositories(dbPool);
    service = new ServerService({
      graph: {
        runtime: 'server-beta',
        postgres: {
          pool: servicePool as never,
          bootstrap: { initialized: true, schemaVersion: 1, appliedAt: new Date().toISOString() },
        },
        authMode: 'api-key',
        queueManager: new DisabledServerQueueManager('tenant isolation test'),
        generationWorkerManager: new DisabledServerGenerationWorkerManager('tenant isolation test'),
      },
      port: 0,
      host: '127.0.0.1',
      persistRuntimeState: false,
    });
    await service.start();
    base = `http://127.0.0.1:${service.getRuntimeState().port}`;
    routes = service.listRoutes();
    tenantA = await seedTenant('tenant-a');
    tenantB = await seedTenant('tenant-b');
    // Different totals per team, and a kind only B has, so an unscoped or
    // cross-team usage query shows up in the numbers.
    await repos.usage.record({ teamId: tenantA.teamId, projectId: tenantA.p1.projectId, kind: 'request', quantity: 3 });
    await repos.usage.record({ teamId: tenantB.teamId, projectId: tenantB.p1.projectId, kind: 'request', quantity: 7 });
    await repos.usage.record({ teamId: tenantB.teamId, projectId: tenantB.p2.projectId, kind: 'tokens_in', quantity: 11 });
  }, 60_000);

  afterAll(async () => {
    await service?.stop();
    await dbPool?.end();
    await dropSchema(DATABASE_URL!, schemaName);
    spies.forEach(s => s.mockRestore());
  });

  it('reads a real route table from the server', () => {
    expect(routes.length).toBeGreaterThan(25);
    const have = new Set(routes.map(r => `${r.method} ${r.path}`));
    for (const known of ['GET /v1/events/:id', 'POST /v1/search', 'POST /v1/mcp', 'GET /healthz']) {
      expect(have.has(known)).toBe(true);
    }
  });

  it('every route has a case or a reviewed public-allowlist entry, and nothing stale', () => {
    const registered = routes.map(r => `${r.method} ${r.path}`);
    const known = new Set([...Object.keys(CASES), ...Object.keys(PUBLIC_ROUTES), ...Object.keys(TOKEN_ROUTES)]);
    const uncovered = registered.filter(r => !known.has(r));
    expect(uncovered).toEqual([]);
    const stale = [...known].filter(k => !registered.includes(k));
    expect(stale).toEqual([]);
    const lists = [Object.keys(CASES), Object.keys(PUBLIC_ROUTES), Object.keys(TOKEN_ROUTES)];
    const inTwo = lists.flatMap((a, i) => a.filter(k => lists.some((b, j) => j !== i && b.includes(k))));
    expect(inTwo).toEqual([]);
  });

  // AMEM-63 AC1: the action each route requires is read from the live router
  // (the guard tags itself), so a route registered without a guard, or with
  // a different one than its case says, fails here by name.
  it('every key-checked route declares exactly the permission its case names; no other route carries one', () => {
    const failures: string[] = [];
    for (const r of routes) {
      const key = `${r.method} ${r.path}`;
      const c = CASES[key];
      if (c) {
        if (r.permission !== c.action) failures.push(`${key} declares ${r.permission ?? 'nothing'}, its case says ${c.action}`);
      } else if (r.permission !== null) {
        failures.push(`${key} is public or token-only but declares ${r.permission}`);
      }
      if (r.permission !== null && !(r.permission in PERMISSIONS)) failures.push(`${key} declares an unknown action ${r.permission}`);
    }
    expect(failures).toEqual([]);
  });

  it('the permission table is exactly the reviewed one', () => {
    const actual: Record<string, unknown> = Object.fromEntries(Object.entries(PERMISSIONS).map(([action, rule]) => [action, {
      scope: rule.scope,
      roles: [...rule.roles],
      ...('teamKeyOnly' in rule && rule.teamKeyOnly ? { teamKeyOnly: true } : {}),
    }]));
    expect(actual).toEqual(EXPECTED_PERMISSIONS);
  });

  for (const [scenario, attackerKey, victimOf, verdictKey] of [
    ['team A key against team B', 'team', () => tenantB.p1, 'verdict'],
    ['team A member against team B', 'member', () => tenantB.p1, 'verdict'],
    ['team A project-1 key against team B', 'p1', () => tenantB.p1, 'verdict'],
    ['team A project-1 key against team A project 2', 'p1', () => tenantA.p2, 'projectVerdict'],
  ] as const) {
    it(`${scenario}: every route refuses or returns nothing of the victim's, and the victim's rows do not change`, async () => {
      const victim = victimOf();
      const crossProject = verdictKey === 'projectVerdict';
      const attacker: Attacker = { teamId: tenantA.teamId, projectId: tenantA.p1.projectId };
      const victimScope = crossProject
        ? { teamId: victim.teamId, projectId: victim.projectId }
        : { teamId: victim.teamId };
      const before = await snapshot(victimScope);
      const failures: string[] = [];

      for (const [routeKey, c] of Object.entries(CASES)) {
        if (crossProject && c.teamWide) continue;
        const { method } = methodAndPath(routeKey);
        const verdict = (crossProject ? c.projectVerdict : undefined) ?? c.verdict;
        for (const req of c.build(victim, attacker)) {
          const key = attackerKey === 'member' ? tenantA.keys.roles.member : tenantA.keys[attackerKey];
          const res = await http_({ method, ...req, key });
          const want = req.verdict ?? verdict;
          const leaked = leaks(victim, req, res.text);
          if (leaked.length > 0) failures.push(`${routeKey} -> ${res.status} leaked ${leaked.join(', ')}`);
          if (res.status >= 500) failures.push(`${routeKey} -> ${res.status} server error`);
          if (want === 'refused' && ![403, 404].includes(res.status)) {
            failures.push(`${routeKey} -> ${res.status} but was expected to be refused (${req.path})`);
          }
        }
      }
      expect(failures).toEqual([]);
      expect(await snapshot(victimScope)).toEqual(before);
    });
  }

  it('a revoked, expired, missing, garbage, removed-member or orphaned key gets nothing on any route, even with the right ids', async () => {
    const v = tenantB.p1;
    const attacker: Attacker = { teamId: tenantB.teamId, projectId: v.projectId };
    const before = await snapshot({ teamId: tenantB.teamId });
    const failures: string[] = [];
    const keys: [string, string | null][] = [
      ['revoked', tenantB.keys.revoked],
      ['expired', tenantB.keys.expired],
      ['garbage', 'cm_0000000000000000000000000000000000000000000000'],
      ['missing', null],
      // AMEM-63: removed through the API (member gone, keys revoked), and a
      // member row gone while the key was left active (only the membership
      // check stands between that key and the team).
      ['removed-member', tenantB.keys.removed],
      ['orphaned', tenantB.keys.orphaned],
    ];
    for (const [routeKey, c] of Object.entries(CASES)) {
      const { method } = methodAndPath(routeKey);
      for (const req of c.build(v, attacker)) {
        for (const [kind, key] of keys) {
          const res = await http_({ method, ...req, key });
          const expectedStatus = kind === 'missing' ? 401 : 403;
          if (res.status !== expectedStatus) failures.push(`${routeKey} with a ${kind} key -> ${res.status}, wanted ${expectedStatus}`);
          const body = JSON.parse(res.text);
          if (body.error !== (kind === 'missing' ? 'Unauthorized' : 'Forbidden')) {
            failures.push(`${routeKey} with a ${kind} key returned ${res.text}`);
          }
          if (markersOf(v).some(m => res.text.includes(m) && !JSON.stringify(req).includes(m))) {
            failures.push(`${routeKey} with a ${kind} key leaked`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(await snapshot({ teamId: tenantB.teamId })).toEqual(before);
  });

  it('a read-only key cannot change anything, even with the right ids', async () => {
    const v = tenantB.p1;
    const attacker: Attacker = { teamId: tenantB.teamId, projectId: v.projectId };
    const before = await snapshot({ teamId: tenantB.teamId });
    const failures: string[] = [];
    for (const [routeKey, c] of Object.entries(CASES)) {
      if (!c.write) continue;
      const { method } = methodAndPath(routeKey);
      for (const req of c.build(v, attacker)) {
        const res = await http_({ method, ...req, key: tenantB.keys.readOnly });
        if (res.status !== 403) failures.push(`${routeKey} with a read-only key -> ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
    expect(await snapshot({ teamId: tenantB.teamId })).toEqual(before);
  });

  it('guessing ids tells an attacker nothing: a real foreign id and an invented id answer alike', async () => {
    const attacker: Attacker = { teamId: tenantA.teamId, projectId: tenantA.p1.projectId };
    const strip = (t: string) => normalise(t).replace(/(ghost-[a-z]+-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID');
    const failures: string[] = [];
    for (const [routeKey, c] of Object.entries(CASES)) {
      if (c.teamWide) continue;
      const { method } = methodAndPath(routeKey);
      const real = c.build(tenantB.p1, attacker);
      const invented = c.build(ghost(), attacker);
      for (let i = 0; i < real.length; i++) {
        // a request that is allowed to succeed (own project, borrowed key) is not a refusal to compare
        if (real[i]!.verdict === 'scoped' && c.verdict === 'refused') continue;
        const a = await http_({ method, ...real[i]!, key: tenantA.keys.team });
        const b = await http_({ method, ...invented[i]!, key: tenantA.keys.team });
        if (a.status !== b.status) {
          failures.push(`${routeKey} [${i}]: foreign id -> ${a.status}, invented id -> ${b.status}`);
        } else if (strip(a.text) !== strip(b.text)) {
          failures.push(`${routeKey} [${i}]: bodies differ between a foreign and an invented id`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('the owner can use every route with their own key (so the checks above can see)', async () => {
    const failures: string[] = [];
    for (const [routeKey, c] of Object.entries(CASES)) {
      const { method } = methodAndPath(routeKey);
      // a fresh tenant per route, because some routes delete or end what they touch
      const owner = await seedTenant(`owner-${routeKey.replace(/\W+/g, '-')}`);
      const attacker: Attacker = { teamId: owner.teamId, projectId: owner.p1.projectId };
      const key = routeKey.startsWith('POST /api/sessions/') ? owner.keys.p1 : owner.keys.team;
      for (const req of c.build(owner.p1, attacker)) {
        const res = await http_({ method, ...req, key });
        const okStatus = c.ownerStatus ?? [200, 201];
        if (!okStatus.includes(res.status)) failures.push(`${routeKey} -> ${res.status} for its owner (${req.path})`);
        else if (c.ownerSees && !res.text.includes(c.ownerSees(owner.p1))) {
          failures.push(`${routeKey} did not show the owner their own data (${req.path})`);
        }
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('usage totals are the caller\'s own team\'s, exactly', async () => {
    const usageOf = async (key: string) =>
      (JSON.parse((await http_({ method: 'GET', path: '/v1/usage', key })).text) as { usage: Record<string, number> }).usage;
    expect(await usageOf(tenantA.keys.team)).toEqual({ request: 3 });
    expect(await usageOf(tenantB.keys.team)).toEqual({ request: 7, tokens_in: 11 });
  });

  it('a key minted through POST /v1/keys keeps the minter\'s team and project', async () => {
    const minted = await http_({ method: 'POST', path: '/v1/keys', key: tenantA.keys.p1, body: {} });
    expect(minted.status).toBe(201);
    const { apiKey } = JSON.parse(minted.text) as { apiKey: string };
    const row = await dbPool.query(
      'SELECT team_id, project_id, scopes, actor_id FROM api_keys ORDER BY created_at DESC LIMIT 1',
    );
    expect(row.rows[0].team_id).toBe(tenantA.teamId);
    // AMEM-63: the new key belongs to the minter's member, not to the minting key.
    expect(row.rows[0].actor_id).toBe(tenantA.ownerUserId);
    expect(row.rows[0].project_id).toBe(tenantA.p1.projectId);
    expect(row.rows[0].scopes).toEqual(['memories:read']);
    for (const victim of [tenantB.p1, tenantA.p2]) {
      const res = await http_({ method: 'POST', path: '/v1/search', key: apiKey, body: { projectId: victim.projectId, query: victim.canary } });
      expect(res.text.includes(victim.canary)).toBe(false);
    }
    const own = await http_({ method: 'POST', path: '/v1/search', key: apiKey, body: { projectId: tenantA.p1.projectId, query: tenantA.p1.canary } });
    expect(own.text.includes(tenantA.p1.canary)).toBe(true);
  });

  // AMEM-63 AC4/AC6: every route against each role of one team, each role
  // holding a full read+write key, so the ROLE is what decides. A refusal
  // must come from the permission guard (its own words), and an allowed
  // role must succeed on real data. Each route/role gets a fresh team so
  // an earlier deletion cannot disguise a broken allowed path as a 404.
  it('every route x every role: allowed exactly when the permission table says, refused by the guard otherwise', async () => {
    const failures: string[] = [];
    let calls = 0;
    for (const [routeKey, c] of Object.entries(CASES)) {
      const { method } = methodAndPath(routeKey);
      for (const role of ROLES) {
        const t = await seedTenant(`matrix-${role}-${routeKey.replace(/\W+/g, '-')}`);
        const attacker: Attacker = { teamId: t.teamId, projectId: t.p1.projectId };
        const allowed = EXPECTED_PERMISSIONS[c.action].roles.includes(role);
        let key = t.keys.roles[role];
        if (routeKey.startsWith('POST /api/sessions/')) {
          const scoped = newApiKey();
          await repos.auth.createApiKey({
            keyHash: scoped.hash, teamId: t.teamId, projectId: t.p1.projectId,
            actorId: role === 'owner' ? t.ownerUserId : `${role}-${t.label}@example.com`,
            scopes: ['memories:read', 'memories:write'],
          });
          key = scoped.raw;
        }
        for (const req of c.build(t.p1, attacker)) {
          const res = await http_({ method, ...req, key });
          calls++;
          const guardRefused = res.status === 403 && GUARD_REFUSALS.some(m => res.text.includes(m));
          if (res.status >= 500) failures.push(`${routeKey} as ${role} -> ${res.status}`);
          else if (allowed && !(c.ownerStatus ?? [200, 201]).includes(res.status)) {
            failures.push(`${routeKey} as ${role} -> ${res.status}; expected success (${res.text})`);
          } else if (allowed && c.ownerSees && !res.text.includes(c.ownerSees(t.p1))) {
            failures.push(`${routeKey} did not show ${role} their own data`);
          } else if (!allowed && !guardRefused) failures.push(`${routeKey} let ${role} through (${res.status}); the table refuses it`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(calls).toBeGreaterThanOrEqual(Object.keys(CASES).length * ROLES.length);
  }, 240_000);

  it('a key limited to one project cannot manage the team, whatever its role', async () => {
    const attacker: Attacker = { teamId: tenantA.teamId, projectId: tenantA.p1.projectId };
    const failures: string[] = [];
    let checked = 0;
    for (const [routeKey, c] of Object.entries(CASES)) {
      if (!('teamKeyOnly' in PERMISSIONS[c.action])) continue;
      const { method } = methodAndPath(routeKey);
      for (const req of c.build(tenantA.p1, attacker)) {
        const res = await http_({ method, ...req, key: tenantA.keys.p1 });
        checked++;
        if (res.status !== 403 || !res.text.includes('team-wide')) failures.push(`${routeKey} with a project key -> ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(6);
  });

  describe('invite tokens (POST /v1/invites/accept)', () => {
    async function invite(t: Tenant, role: TeamRole): Promise<{ token: string; email: string }> {
      const email = `joiner-${randomUUID().slice(0, 8)}@example.com`;
      const res = await http_({ method: 'POST', path: '/v1/members/invites', key: t.keys.team, body: { email, role } });
      expect(res.status).toBe(201);
      return { token: (JSON.parse(res.text) as { token: string }).token, email };
    }
    const accept = (token: string, key?: string) =>
      http_({ method: 'POST', path: '/v1/invites/accept', body: { token }, key: key ?? null });

    it('a used, expired or invented token gets the same answer and changes nothing', async () => {
      const t = await seedTenant('tokens');
      const used = await invite(t, 'member');
      expect((await accept(used.token)).status).toBe(201);
      const expired = await invite(t, 'member');
      await dbPool.query(`UPDATE team_invites SET expires_at = now() - interval '1 second' WHERE email = $1`, [expired.email]);
      const before = await snapshot({ teamId: t.teamId });
      const answers = [
        await accept(used.token),
        await accept(expired.token),
        await accept(`inv_${'0'.repeat(48)}`),
      ];
      expect(answers.map(a => a.status)).toEqual([404, 404, 404]);
      expect(new Set(answers.map(a => normalise(a.text))).size).toBe(1);
      expect(await snapshot({ teamId: t.teamId })).toEqual(before);
    });

    it('the token decides the team: team B\'s token sent with team A\'s key joins B and touches nothing of A', async () => {
      const a = await seedTenant('token-a');
      const b = await seedTenant('token-b');
      const beforeA = await snapshot({ teamId: a.teamId });
      const { token, email } = await invite(b, 'viewer');
      const res = await accept(token, a.keys.team);
      expect(res.status).toBe(201);
      const joined = JSON.parse(res.text) as { member: { userId: string; role: string }; apiKey: string };
      expect(joined.member).toMatchObject({ userId: email, role: 'viewer' });
      const rows = await dbPool.query('SELECT team_id, role FROM team_members WHERE user_id = $1', [email]);
      expect(rows.rows).toEqual([{ team_id: b.teamId, role: 'viewer' }]);
      expect(await snapshot({ teamId: a.teamId })).toEqual(beforeA);
      // The new key is B's, limited by the viewer role.
      const own = await http_({ method: 'POST', path: '/v1/search', key: joined.apiKey, body: { projectId: b.p1.projectId, query: b.p1.canary } });
      expect(own.text.includes(b.p1.canary)).toBe(true);
      const cross = await http_({ method: 'POST', path: '/v1/search', key: joined.apiKey, body: { projectId: a.p1.projectId, query: a.p1.canary } });
      expect(cross.text.includes(a.p1.canary)).toBe(false);
      const write = await http_({ method: 'POST', path: '/v1/memories', key: joined.apiKey, body: { projectId: b.p1.projectId, content: 'viewer write' } });
      expect(write.status).toBe(403);
    });
  });

  it('public routes carry nothing of any tenant', async () => {
    const everything = [tenantA, tenantB].flatMap(t => [t.teamId, ...markersOf(t.p1), ...markersOf(t.p2)]);
    const failures: string[] = [];
    for (const path of ['/healthz', '/v1/info', '/api/health', '/api/readiness', '/api/version', '/api/instructions', '/']) {
      const res = await http_({ method: 'GET', path });
      if (res.status >= 500 && path !== '/') failures.push(`${path} -> ${res.status}`); // '/' is 503 when the viewer build is absent
      for (const m of everything) if (res.text.includes(m)) failures.push(`${path} leaked ${m}`);
    }
    expect(failures).toEqual([]);
  });

  describe('admin routes', () => {
    // If a guard failed, shutdown and restart would really stop the server and
    // call process.exit, ending this test run. Stand both in so a failure reads
    // as a status code (and a recorded exit), not a dead run.
    let stopSpy: ReturnType<typeof spyOn>;
    let exitSpy: ReturnType<typeof spyOn>;
    beforeAll(() => {
      stopSpy = spyOn(service, 'stop').mockResolvedValue(undefined);
      exitSpy = spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    });
    afterAll(() => {
      stopSpy.mockRestore();
      exitSpy.mockRestore();
    });

    // Plain node:http so the Host header and a proxy's X-Forwarded-For can be set.
    function adminCall(method: string, path: string, headers: Record<string, string>): Promise<number> {
      return new Promise((resolve, reject) => {
        const req = http.request(`${base}${path}`, { method, headers, timeout: 5_000 }, res => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        });
        req.on('error', reject);
        req.end();
      });
    }

    // A reverse proxy on the same machine reaches the server from 127.0.0.1,
    // so "the socket is loopback" cannot be the whole test of "the operator".
    // These are the shapes a proxy produces; none may reach restart/shutdown.
    for (const [name, headers] of [
      ['an X-Forwarded-For header', { 'X-Forwarded-For': '203.0.113.7' }],
      ['an X-Real-IP header', { 'X-Real-IP': '203.0.113.7' }],
      ['a Forwarded header', { Forwarded: 'for=203.0.113.7' }],
      ['a public Host header', { Host: 'memory.example.com' }],
    ] as const) {
      it(`refuses a request that arrives with ${name}`, async () => {
        expect(await adminCall('POST', '/api/admin/shutdown', headers)).toBe(403);
        expect(await adminCall('POST', '/api/admin/restart', headers)).toBe(403);
        expect(await adminCall('POST', '/api/admin/promote', headers)).toBe(403);
        expect(await adminCall('GET', '/api/admin/doctor', headers)).toBe(403);
      });
    }

    it('never stopped the server', () => {
      expect(stopSpy).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
    });

    it('still answers an operator on the machine itself', async () => {
      expect(await adminCall('GET', '/api/admin/doctor', {})).toBe(200);
    });
  });
});
