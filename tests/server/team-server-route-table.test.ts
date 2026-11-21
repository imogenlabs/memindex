import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { getMigrations } from 'better-auth/db/migration';
import { apiKey } from '@better-auth/api-key';
import { organization } from 'better-auth/plugins';
import type { Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { ServerViewerRoutes } from '../../src/server/runtime/ServerViewerRoutes.js';
import { ServerService } from '../../src/server/runtime/ServerService.js';
import { DisabledServerGenerationWorkerManager, DisabledServerQueueManager } from '../../src/server/runtime/types.js';
import { ServerV1Routes } from '../../src/server/routes/v1/ServerV1Routes.js';
import { BetterAuthRoutes } from '../../src/server/auth/BetterAuthRoutes.js';
import { createServerApiKey } from '../../src/server/auth/sqlite-api-key-service.js';
import { AgentEventsRepository, MemoryItemsRepository, ProjectsRepository, ServerSessionsRepository } from '../../src/storage/sqlite/index.js';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories } from '../../src/storage/postgres/index.js';
import { createIsolatedSchema, dropSchema, newApiKey, poolForSchema } from '../sdk/pg-isolation.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;
const PROJECT_REFUSAL = { error: 'Forbidden', message: 'API key is scoped to a different project' };
const ROLE_REFUSAL = { error: 'Forbidden', message: 'Your role does not allow this action' };
interface Victim {
  projectId: string; teamId: string; sessionId: string; eventId: string;
  memoryId: string; jobId: string; canary: string; contentSessionId: string;
}
interface Probe { path: string; body?: unknown; headers?: Record<string, string>; stream?: boolean }
interface Expected { status: number; body?: unknown; kind?: 'scoped' | 'public' | 'mcp' | 'transport'; missing?: boolean }
interface BoundaryCase {
  build: (victim: Victim) => Probe;
  sqlite?: Expected;
  postgres?: Expected;
}
const forbidden: Expected = { status: 403, body: PROJECT_REFUSAL };
const roleDenied: Expected = { status: 403, body: ROLE_REFUSAL };
const scoped: Expected = { status: 200, kind: 'scoped' };
const publicResponse: Expected = { status: 200, kind: 'public' };
const absent = (message: string): Expected => ({ status: 404, body: { error: 'NotFound', message }, missing: true });
const event = (v: Victim) => ({ projectId: v.projectId, sourceType: 'api', eventType: 'note', occurredAtEpoch: 1, payload: { note: 'attempted write' } });

const CASES: Record<string, BoundaryCase> = {
  'GET /stream': { build: () => ({ path: '/stream', stream: true }), postgres: scoped },
  'GET /api/projects': { build: () => ({ path: '/api/projects' }), postgres: scoped },
  'GET /api/observations': { build: () => ({ path: '/api/observations' }), postgres: scoped },
  'GET /api/summaries': { build: () => ({ path: '/api/summaries' }), postgres: scoped },
  'GET /api/sessions': { build: () => ({ path: '/api/sessions' }), postgres: scoped },
  'GET /api/processing-status': { build: () => ({ path: '/api/processing-status' }), postgres: scoped },
  'GET /api/prompts': { build: () => ({ path: '/api/prompts' }), postgres: { status: 200, body: { items: [], hasMore: false } } },
  'GET /api/settings': { build: () => ({ path: '/api/settings' }), postgres: { status: 200, body: {} } },
  'GET /api/backup/status': { build: () => ({ path: '/api/backup/status' }), postgres: { status: 200, body: { configured: false } } },
  'GET /api/logs': { build: () => ({ path: '/api/logs' }), postgres: absent('Server logs are shared across teams and can only be read on the host') },
  'POST /api/logs/clear': { build: () => ({ path: '/api/logs/clear', body: {} }), postgres: absent('Server logs are shared across teams and can only be read on the host') },
  'GET /healthz': { build: () => ({ path: '/healthz' }), sqlite: publicResponse, postgres: publicResponse },
  'GET /v1/info': { build: () => ({ path: '/v1/info' }), sqlite: publicResponse, postgres: publicResponse },
  'GET /': { build: () => ({ path: '/' }), postgres: ServerViewerRoutes.hasViewerHtml() ? publicResponse : { status: 503, kind: 'public', body: { error: 'ViewerUnavailable', message: 'Viewer UI not found at any expected location' } } },
  'ALL /api/auth/*splat': { build: () => ({ path: '/api/auth/get-session' }), sqlite: { status: 200, body: null } },
  'GET /v1/projects': { build: () => ({ path: '/v1/projects' }), sqlite: scoped },
  'POST /v1/projects': { build: () => ({ path: '/v1/projects', body: { name: 'attempted project' } }), sqlite: { status: 403, body: { error: 'Forbidden', message: 'Project-scoped API keys cannot create projects' } } },
  'GET /v1/projects/:id': { build: v => ({ path: `/v1/projects/${v.projectId}` }), sqlite: forbidden },
  'POST /v1/sessions/start': { build: v => ({ path: '/v1/sessions/start', body: { projectId: v.projectId } }), sqlite: forbidden, postgres: forbidden },
  'GET /v1/sessions/:id': { build: v => ({ path: `/v1/sessions/${v.sessionId}` }), sqlite: absent('Session not found'), postgres: absent('Session not found') },
  'POST /v1/sessions/:id/end': { build: v => ({ path: `/v1/sessions/${v.sessionId}/end`, body: {} }), sqlite: absent('Session not found'), postgres: absent('Session not found') },
  'POST /v1/events': { build: v => ({ path: '/v1/events', body: event(v) }), sqlite: forbidden, postgres: forbidden },
  'POST /v1/events/batch': { build: v => ({ path: '/v1/events/batch', body: [event(v)] }), sqlite: forbidden, postgres: forbidden },
  'GET /v1/events/:id': { build: v => ({ path: `/v1/events/${v.eventId}` }), sqlite: absent('Event not found'), postgres: absent('Event not found') },
  'GET /v1/events/:id/observations': { build: v => ({ path: `/v1/events/${v.eventId}/observations` }), postgres: absent('Event not found') },
  'POST /v1/memories': { build: v => ({ path: '/v1/memories', body: { projectId: v.projectId, kind: 'manual', type: 'note', text: 'attempted write', content: 'attempted write' } }), sqlite: forbidden, postgres: forbidden },
  'GET /v1/memories/:id': { build: v => ({ path: `/v1/memories/${v.memoryId}` }), sqlite: absent('Memory not found') },
  'PATCH /v1/memories/:id': { build: v => ({ path: `/v1/memories/${v.memoryId}`, body: { text: 'attempted change' } }), sqlite: absent('Memory not found') },
  'DELETE /v1/memories/:id': { build: v => ({ path: `/v1/memories/${v.memoryId}` }), postgres: { status: 404, body: { error: 'not_found' }, missing: true } },
  'POST /v1/search': { build: v => ({ path: '/v1/search', body: { projectId: v.projectId, query: v.canary } }), sqlite: forbidden, postgres: forbidden },
  'POST /v1/context': { build: v => ({ path: '/v1/context', body: { projectId: v.projectId } }), sqlite: forbidden, postgres: forbidden },
  'GET /v1/audit': { build: v => ({ path: `/v1/audit?projectId=${v.projectId}` }), sqlite: forbidden },
  'GET /v1/export': { build: v => ({ path: `/v1/export?projectId=${v.projectId}` }), postgres: forbidden },
  'GET /v1/usage': { build: () => ({ path: '/v1/usage' }), postgres: scoped },
  'GET /v1/connect': { build: () => ({ path: '/v1/connect' }), postgres: scoped },
  'POST /v1/keys': { build: () => ({ path: '/v1/keys', body: {} }), postgres: roleDenied },
  'GET /v1/keys': { build: () => ({ path: '/v1/keys' }), postgres: roleDenied },
  'DELETE /v1/keys/:id': { build: () => ({ path: `/v1/keys/${randomUUID()}` }), postgres: roleDenied },
  'GET /v1/members': { build: () => ({ path: '/v1/members' }), postgres: roleDenied },
  'POST /v1/members/invites': { build: () => ({ path: '/v1/members/invites', body: { email: 'invite@example.com' } }), postgres: roleDenied },
  'PATCH /v1/members/:userId': { build: () => ({ path: '/v1/members/other-user', body: { role: 'viewer' } }), postgres: roleDenied },
  'DELETE /v1/members/:userId': { build: () => ({ path: '/v1/members/other-user' }), postgres: roleDenied },
  'POST /v1/invites/accept': { build: () => ({ path: '/v1/invites/accept', body: { token: 'not-a-real-invite' } }), postgres: { status: 404, body: { error: 'NotFound', message: 'This invite is not valid. It may have expired or already been used.' } } },
  'GET /v1/teams/:teamId/jobs': { build: v => ({ path: `/v1/teams/${v.teamId}/jobs` }), postgres: scoped },
  'GET /v1/projects/:projectId/jobs': { build: v => ({ path: `/v1/projects/${v.projectId}/jobs` }), postgres: absent('Project not found') },
  'GET /v1/jobs': { build: () => ({ path: '/v1/jobs' }), postgres: scoped },
  'GET /v1/jobs/:id': { build: v => ({ path: `/v1/jobs/${v.jobId}` }), postgres: absent('Generation job not found') },
  'POST /v1/jobs/:id/retry': { build: v => ({ path: `/v1/jobs/${v.jobId}/retry`, body: {} }), postgres: absent('Generation job not found') },
  'POST /v1/jobs/:id/cancel': { build: v => ({ path: `/v1/jobs/${v.jobId}/cancel`, body: {} }), postgres: absent('Generation job not found') },
  'POST /v1/observations/:id/reindex': { build: v => ({ path: `/v1/observations/${v.memoryId}/reindex`, body: {} }), postgres: absent('Observation not found') },
  'DELETE /v1/projects/:projectId/memory': { build: v => ({ path: `/v1/projects/${v.projectId}/memory` }), postgres: roleDenied },
  'GET /v1/mcp': { build: () => ({ path: '/v1/mcp', headers: { Accept: 'text/event-stream' }, stream: true }), postgres: { status: 200, kind: 'transport' } },
  'POST /v1/mcp': { build: v => ({ path: '/v1/mcp', headers: { Accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recent', arguments: { projectId: v.projectId } } } }), postgres: { status: 200, kind: 'mcp' } },
  'POST /api/sessions/observations': { build: v => ({ path: '/api/sessions/observations', body: { contentSessionId: v.contentSessionId, tool_name: 'Read', tool_input: {} } }), postgres: scoped },
  'POST /api/sessions/summarize': { build: v => ({ path: '/api/sessions/summarize', body: { contentSessionId: v.contentSessionId } }), postgres: scoped },
};

function registered(app: express.Express): string[] {
  return app.router.stack.flatMap((layer: { route?: { path: string; methods: Record<string, boolean> } }) =>
    layer.route ? (layer.route.path === '/api/auth/*splat' ? ['ALL /api/auth/*splat'] : Object.keys(layer.route.methods).map(method => `${method.toUpperCase()} ${layer.route!.path}`)) : []);
}

function serverRegistrations(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return serverRegistrations(file);
    if (!file.endsWith('.ts')) return [];
    return [...readFileSync(file, 'utf8').matchAll(/\b(?:app|router)\.(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`]*)\2/g)]
      .map(match => `${match[1].toUpperCase()} ${match[3]}`);
  });
}

async function request(base: string, method: string, probe: Probe, key?: string) {
  const response = await fetch(`${base}${probe.path}`, {
    method: method === 'ALL' ? 'GET' : method,
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(probe.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...probe.headers },
    body: probe.body === undefined ? undefined : JSON.stringify(probe.body),
    signal: AbortSignal.timeout(10_000),
  });
  if (probe.stream && response.ok) {
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    if (probe.path === '/stream') {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      try {
        while (!text.split('\n\n').slice(0, -1).some(frame => frame.startsWith('data: ')
          && JSON.parse(frame.slice(6)).type === 'processing_status')) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += decoder.decode(chunk.value, { stream: true });
        }
      } finally { await reader.cancel(); }
      const events = text.split('\n\n').filter(frame => frame.startsWith('data: ')).map(frame => JSON.parse(frame.slice(6)));
      expect(events.map(event => event.type)).toEqual(['initial_load', 'processing_status']);
      return { status: response.status, text: JSON.stringify(events.map(({ timestamp: _timestamp, ...event }) => event)) };
    }
    await response.body?.cancel();
    return { status: response.status, text: '' };
  }
  return { status: response.status, text: await response.text() };
}
function assertBoundary(actual: { status: number; text: string }, expected: Expected, v: Victim, probe: Probe) {
  expect(actual.status).toBe(expected.status);
  const sent = JSON.stringify([probe.path, probe.body]);
  for (const marker of [v.projectId, v.sessionId, v.eventId, v.memoryId, v.jobId, v.canary, v.contentSessionId]) {
    if (marker && !sent.includes(marker)) expect(actual.text).not.toContain(marker);
  }
  if ('body' in expected) expect(JSON.parse(actual.text)).toEqual(expected.body);
  if (expected.kind === 'mcp') {
    const payload = actual.text.startsWith('event:')
      ? JSON.parse(actual.text.split('\n').find(line => line.startsWith('data: '))!.slice(6))
      : JSON.parse(actual.text);
    expect(payload.result).toEqual({ content: [{ type: 'text', text: 'API key is scoped to a different project' }], isError: true });
  }
}
const ghost = (v: Victim): Victim => ({ ...v, projectId: randomUUID(), eventId: randomUUID(), sessionId: randomUUID(), memoryId: randomUUID(), jobId: randomUUID() });

describe('server route boundary table', () => {
  it('covers every unique server route registration, including public and backend-specific routes', () => {
    expect(Object.keys(CASES).sort()).toEqual([...new Set(serverRegistrations(join(import.meta.dir, '../../src/server')))].sort());
  });

  describe('SQLite project A key against project B', () => {
    let db: Database;
    let server: HttpServer;
    let base: string;
    let key: string;
    let victim: Victim;
    let before: string;
    let inventory: string[];
    let ownProjectId: string;
    const snapshot = () => JSON.stringify(['projects', 'server_sessions', 'agent_events', 'memory_items']
      .map(table => db.query(`SELECT * FROM ${table} ORDER BY id`).all()));

    beforeAll(async () => {
      db = new Database(':memory:');
      db.run('PRAGMA foreign_keys = ON');
      await (await getMigrations({ database: db, plugins: [apiKey(), organization({ teams: { enabled: true } })] })).runMigrations();
      const projectA = new ProjectsRepository(db).create({ name: 'project A' });
      ownProjectId = projectA.id;
      const projectB = new ProjectsRepository(db).create({ name: 'project B' });
      const canary = `private-${randomUUID()}`;
      const session = new ServerSessionsRepository(db).create({ projectId: projectB.id, title: canary });
      const storedEvent = new AgentEventsRepository(db).create({ ...event({ projectId: projectB.id } as Victim), payload: { note: canary } });
      const memory = new MemoryItemsRepository(db).create({ projectId: projectB.id, kind: 'manual', type: 'note', text: canary });
      victim = { projectId: projectB.id, teamId: '', sessionId: session.id, eventId: storedEvent.id, memoryId: memory.id, jobId: '', canary, contentSessionId: '' };
      key = createServerApiKey(db, { name: 'A member', projectId: projectA.id }).rawKey;
      const app = express();
      new BetterAuthRoutes(() => db).setupRoutes(app);
      app.use(express.json());
      new ServerV1Routes({ getDatabase: () => db, authMode: 'api-key', allowLocalDevBypass: false }).setupRoutes(app);
      inventory = registered(app);
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>(resolve => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No ephemeral port');
      base = `http://127.0.0.1:${address.port}`;
      before = snapshot();
    });
    afterAll(async () => { if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); db?.close(); });

    it('has a runnable table entry for every mounted SQLite route', () => {
      expect(inventory.sort()).toEqual(Object.entries(CASES).filter(([, c]) => c.sqlite).map(([route]) => route).sort());
    });
    for (const [route, c] of Object.entries(CASES)) {
      if (!c.sqlite) continue;
      if (c.sqlite.kind !== 'public' && route !== 'ALL /api/auth/*splat') {
        it(`${route}: requires an API key`, async () => {
          const actual = await request(base, route.split(' ')[0], c.build(victim));
          expect(actual.status).toBe(401);
          expect(JSON.parse(actual.text)).toEqual({
            error: 'Unauthorized',
            message: 'Missing API key (Authorization: Bearer <key> or X-Api-Key: <key>)',
          });
          expect(snapshot()).toBe(before);
        });
      }
      it(`${route}: ${c.sqlite.kind ?? 'exact refusal'}`, async () => {
        const method = route.split(' ')[0];
        const actual = await request(base, method, c.build(victim), key);
        assertBoundary(actual, c.sqlite!, victim, c.build(victim));
        // A refusal for project B must read exactly like one for a project that does not exist.
        if (c.sqlite!.status >= 400) {
          expect(await request(base, method, c.build(ghost(victim)), key)).toEqual(actual);
        }
        if (route === 'GET /v1/projects') expect(JSON.parse(actual.text).projects.map((p: { id: string }) => p.id)).toEqual([ownProjectId]);
        if (c.sqlite!.kind === 'public') {
          expect(await request(base, method, c.build(victim))).toEqual(await request(base, method, c.build(victim), key));
        }
        expect(snapshot()).toBe(before);
      });
    }
  });

  describe('Postgres member with project A key against same-team project B', () => {
    if (!DATABASE_URL) {
      it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
      return;
    }
    let schema: string;
    let pool: pg.Pool;
    let ownJobId: string;
    let service: ServerService;
    let base: string;
    let key: string;
    let victim: Victim;
    let before: string;
    async function snapshot() {
      const rows = [];
      for (const table of ['server_sessions', 'agent_events', 'observations', 'observation_generation_jobs', 'audit_log']) {
        rows.push((await pool.query(`SELECT * FROM ${table} WHERE project_id = $1 ORDER BY id`, [victim.projectId])).rows);
      }
      return JSON.stringify(rows);
    }
    beforeAll(async () => {
      schema = await createIsolatedSchema(DATABASE_URL!, 'routes');
      pool = poolForSchema(DATABASE_URL!, schema);
      await bootstrapServerPostgresSchema(pool);
      const repos = createPostgresStorageRepositories(pool);
      const team = await repos.teams.create({ name: 'team' });
      await repos.teams.addMember({ teamId: team.id, userId: 'member-a', role: 'member' });
      const projectA = await repos.projects.create({ teamId: team.id, name: 'A' });
      const projectB = await repos.projects.create({ teamId: team.id, name: 'B' });
      const credential = newApiKey();
      await repos.auth.createApiKey({ keyHash: credential.hash, teamId: team.id, projectId: projectA.id, actorId: 'member-a', scopes: ['memories:read', 'memories:write'] });
      key = credential.raw;
      service = new ServerService({ graph: { runtime: 'server-beta', postgres: { pool: poolForSchema(DATABASE_URL!, schema) as never, bootstrap: { initialized: true, schemaVersion: 1, appliedAt: new Date().toISOString() } }, authMode: 'api-key', queueManager: new DisabledServerQueueManager('route test'), generationWorkerManager: new DisabledServerGenerationWorkerManager('route test') }, host: '127.0.0.1', port: 0, persistRuntimeState: false });
      await service.start();
      base = `http://127.0.0.1:${service.getRuntimeState().port}`;
      const canary = `private-${randomUUID()}`;
      const contentSessionId = `external-${randomUUID()}`;
      const session = await repos.sessions.create({ teamId: team.id, projectId: projectB.id, externalSessionId: contentSessionId, platformSource: 'claude-code', metadata: { note: canary } });
      const { IngestEventsService } = await import('../../src/server/services/IngestEventsService.js');
      const result = await new IngestEventsService({ pool, resolveEventQueue: () => null }).ingestOne({ teamId: team.id, projectId: projectB.id, serverSessionId: session.id, sourceAdapter: 'api', eventType: 'note', occurredAt: new Date(), payload: { note: canary } });
      const ownEvent = await new IngestEventsService({ pool, resolveEventQueue: () => null }).ingestOne({ teamId: team.id, projectId: projectA.id, sourceAdapter: 'api', eventType: 'note', occurredAt: new Date(), payload: { note: 'A own job' } });
      ownJobId = ownEvent.outbox!.id;
      const ownSession = await repos.sessions.create({
        teamId: team.id, projectId: projectA.id, contentSessionId: 'own-viewer-session',
      });
      for (const kind of ['observation', 'summary']) {
        await repos.observations.create({
          teamId: team.id, projectId: projectA.id, serverSessionId: ownSession.id,
          content: 'own-viewer-content', kind,
        });
      }
      const memory = await repos.observations.create({ teamId: team.id, projectId: projectB.id, content: canary, kind: 'observation', serverSessionId: session.id });
      await repos.observations.create({ teamId: team.id, projectId: projectB.id, content: canary, kind: 'summary', serverSessionId: session.id });
      victim = { projectId: projectB.id, teamId: team.id, sessionId: session.id, eventId: result.event.id, jobId: result.outbox!.id, memoryId: memory.id, canary, contentSessionId };
      await repos.observationSources.addSource({ observationId: memory.id, projectId: projectB.id, teamId: team.id, sourceType: 'agent_event', sourceId: result.event.id });
      before = await snapshot();
    }, 60_000);
    afterAll(async () => { await service?.stop(); await pool?.end(); if (schema) await dropSchema(DATABASE_URL!, schema); });

    it('has a table entry for every mounted server route', () => {
      const extraInfrastructure = new Set(['GET /api/health', 'GET /api/readiness', 'GET /api/ready', 'GET /api/version', 'GET /api/instructions', 'GET <static files>', 'POST /api/admin/restart', 'POST /api/admin/shutdown', 'POST /api/admin/promote', 'GET /api/admin/doctor']);
      const routes = service.listRoutes().map(r => `${r.method} ${r.path}`).filter(route => !extraInfrastructure.has(route));
      expect([...new Set(routes)].sort()).toEqual(Object.entries(CASES).filter(([, c]) => c.postgres).map(([route]) => route).sort());
    });
    for (const [route, c] of Object.entries(CASES)) {
      if (!c.postgres) continue;
      if (route === 'GET /stream' || route.startsWith('GET /api/') || route === 'POST /api/logs/clear') {
        it(`${route}: requires a credential before returning viewer data`, async () => {
          const actual = await request(base, route.split(' ')[0], c.build(victim));
          expect(actual.status).toBe(401);
          expect(await snapshot()).toBe(before);
        });
      }
      it(`${route}: ${c.postgres.kind ?? 'exact refusal'}`, async () => {
        const method = route.split(' ')[0];
        const actual = await request(base, method, c.build(victim), key);
        assertBoundary(actual, c.postgres!, victim, c.build(victim));
        if (route === 'GET /v1/jobs' || route === 'GET /v1/teams/:teamId/jobs') expect(actual.text).toContain(ownJobId);
        if (route === 'GET /api/observations' || route === 'GET /api/summaries') expect(actual.text).toContain('own-viewer-content');
        if (route === 'GET /api/sessions') expect(actual.text).toContain('own-viewer-session');
        if (route === 'GET /api/projects') expect(JSON.parse(actual.text).projects).toEqual(['A']);
        if (route === 'GET /api/processing-status') expect(JSON.parse(actual.text)).toEqual({ isProcessing: true, queueDepth: 1 });
        if (route === 'GET /stream') {
          const events = JSON.parse(actual.text);
          expect(events[0].projects).toEqual(['A']);
          expect(events[1]).toEqual({ type: 'processing_status', isProcessing: true, queueDepth: 1 });
        }
        if (c.postgres!.status >= 400) {
          expect(await request(base, method, c.build(ghost(victim)), key)).toEqual(actual);
        }
        expect(await snapshot()).toBe(before);
      });
    }
  });
});
