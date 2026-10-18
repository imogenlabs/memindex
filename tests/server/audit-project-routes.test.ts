// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import type { Server } from 'node:http';
import { ServerV1Routes } from '../../src/server/routes/v1/ServerV1Routes.js';
import { createServerApiKey } from '../../src/server/auth/sqlite-api-key-service.js';
import { AuthRepository, ProjectsRepository } from '../../src/storage/sqlite/index.js';

describe('GET /v1/audit and GET /v1/projects/:id', () => {
  let db: Database;
  let server: Server;
  let base: string;
  let projectA: ReturnType<ProjectsRepository['create']>;
  let projectB: typeof projectA;
  let keyA: string;
  let teamKey: string;
  let ownAudit: ReturnType<AuthRepository['createAuditLog']>;

  beforeEach(async () => {
    db = new Database(':memory:');
    const projects = new ProjectsRepository(db);
    projectA = projects.create({ name: 'Project A' });
    projectB = projects.create({ name: 'Project B', metadata: { private: 'B-only detail' } });
    keyA = createServerApiKey(db, { name: 'Member of A', projectId: projectA.id }).rawKey;
    teamKey = createServerApiKey(db, { name: 'Team administrator' }).rawKey;
    const auth = new AuthRepository(db);
    ownAudit = auth.createAuditLog({ projectId: projectA.id, actorType: 'user', actorId: 'member-a', action: 'own.action' });
    auth.createAuditLog({ projectId: projectB.id, actorType: 'user', actorId: 'member-b', action: 'B-only action' });
    const app = express();
    app.use(express.json());
    new ServerV1Routes({ getDatabase: () => db, authMode: 'api-key' }).setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    db?.close();
  });

  async function get(path: string, key: string | null = keyA) {
    const response = await fetch(base + path, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, body: await response.json() };
  }

  it('allows a member to read their project and records who read it', async () => {
    expect(await get(`/v1/projects/${projectA.id}`)).toEqual({ status: 200, body: { project: projectA } });
    expect(new AuthRepository(db).listAuditLogByProject(projectA.id)).toContainEqual(expect.objectContaining({
      action: 'project.read', actorType: 'api_key', targetId: projectA.id, projectId: projectA.id,
    }));
  });

  it('allows only the requested project audit rows', async () => {
    const result = await get(`/v1/audit?projectId=${projectA.id}`);
    expect(result.status).toBe(200);
    expect(result.body.audit).toContainEqual(ownAudit);
    expect(result.body.audit).toHaveLength(2); // The seed action and API-key creation.
    expect(result.body.audit.every((row: { projectId: string }) => row.projectId === projectA.id)).toBe(true);
  });

  it.each(['project', 'audit'] as const)('forbids another project’s %s with the identical scope error and no audit change', async kind => {
    const repo = new AuthRepository(db);
    const before = repo.listAuditLogByProject(projectB.id);
    const path = kind === 'project' ? `/v1/projects/${projectB.id}` : `/v1/audit?projectId=${projectB.id}`;
    expect(await get(path)).toEqual({
      status: 403,
      body: { error: 'Forbidden', message: 'API key is scoped to a different project' },
    });
    expect(repo.listAuditLogByProject(projectB.id)).toEqual(before);
  });

  it('returns NotFound for a missing project to an unrestricted key', async () => {
    expect(await get('/v1/projects/missing-project', teamKey)).toEqual({
      status: 404, body: { error: 'NotFound', message: 'Project not found' },
    });
  });

  it('does not reveal whether an out-of-scope project exists', async () => {
    expect(await get('/v1/projects/missing-project')).toEqual(await get(`/v1/projects/${projectB.id}`));
    expect(await get('/v1/audit?projectId=missing-project')).toEqual(await get(`/v1/audit?projectId=${projectB.id}`));
  });

  it('rejects a missing audit projectId instead of listing every project', async () => {
    for (const path of ['/v1/audit', '/v1/audit?projectId=']) {
      expect(await get(path)).toEqual({
        status: 400, body: { error: 'ValidationError', message: 'projectId query parameter is required' },
      });
    }
  });

  it('returns an empty audit for a missing project to an unrestricted key', async () => {
    expect(await get('/v1/audit?projectId=missing-project', teamKey)).toEqual({ status: 200, body: { audit: [] } });
  });

  it.each(['project', 'audit'] as const)('rejects missing credentials before reading %s data', async kind => {
    const path = kind === 'project' ? `/v1/projects/${projectA.id}` : `/v1/audit?projectId=${projectA.id}`;
    expect(await get(path, null)).toEqual({
      status: 401,
      body: { error: 'Unauthorized', message: 'Missing API key (Authorization: Bearer <key> or X-Api-Key: <key>)' },
    });
  });
});
