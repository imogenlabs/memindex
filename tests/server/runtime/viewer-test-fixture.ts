// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, spyOn } from 'bun:test';
import type pg from 'pg';
import { Server } from '../../../src/services/server/Server.js';
import { ServerViewerRoutes, type ServerViewerRoutesOptions } from '../../../src/server/runtime/ServerViewerRoutes.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { logger } from '../../../src/utils/logger.js';
import { createIsolatedSchema, newApiKey, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';
import { listenOnEphemeralPort } from '../../helpers/ephemeral-port.js';

export const viewerDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

export function viewerFixture() {
  const fixture = {
    pool: null as unknown as pg.Pool,
    storage: null as unknown as PostgresStorageRepositories,
    server: null as Server | null,
    schemaName: '',
    baseUrl: '',
    teamId: '',
    projectId: '',
    otherProjectId: '',
    foreignTeamId: '',
    foreignProjectId: '',
    sessionId: '',
    teamKey: '',
    projectKey: '',
    writeOnlyKey: '',
    async start(options: Omit<ServerViewerRoutesOptions, 'pool'> = {}, pool = fixture.pool) {
      fixture.server = new Server({
        getInitializationComplete: () => true,
        getMcpReady: () => true,
        onShutdown: async () => {},
        onRestart: async () => {},
        workerPath: '',
        runtime: 'server-beta',
        getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
      });
      fixture.server.registerRoutes(new ServerViewerRoutes({ pool, authMode: 'api-key', ...options }));
      fixture.server.finalizeRoutes();
      fixture.baseUrl = `http://127.0.0.1:${await listenOnEphemeralPort(fixture.server)}`;
    },
    get(path: string, key: string | null = fixture.teamKey) {
      return fetch(`${fixture.baseUrl}${path}`, key ? { headers: { Authorization: `Bearer ${key}` } } : undefined);
    },
    async key(projectId: string | null, scopes = ['memories:read', 'memories:write']) {
      const { raw, hash } = newApiKey();
      await fixture.storage.auth.createApiKey({
        keyHash: hash, actorId: 'viewer-test', teamId: fixture.teamId, projectId, scopes,
      });
      return raw;
    },
  };
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    spies = ['info', 'warn', 'error', 'debug'].map(method => spyOn(logger, method as 'info').mockImplementation(() => {}));
    fixture.schemaName = await createIsolatedSchema(viewerDatabaseUrl!, 'viewer_routes');
    fixture.pool = poolForSchema(viewerDatabaseUrl!, fixture.schemaName);
    await bootstrapServerPostgresSchema(fixture.pool);
    fixture.storage = createPostgresStorageRepositories(fixture.pool);
    const team = await fixture.storage.teams.create({ name: 'team' });
    fixture.teamId = team.id;
    await fixture.storage.teams.ensureMember({ teamId: team.id, userId: 'viewer-test', role: 'owner' });
    fixture.projectId = (await fixture.storage.projects.create({ teamId: team.id, name: 'server-project' })).id;
    fixture.otherProjectId = (await fixture.storage.projects.create({ teamId: team.id, name: 'other-project' })).id;
    fixture.foreignTeamId = (await fixture.storage.teams.create({ name: 'foreign-team' })).id;
    fixture.foreignProjectId = (await fixture.storage.projects.create({ teamId: fixture.foreignTeamId, name: 'foreign-project' })).id;
    const session = await fixture.storage.sessions.create({
      projectId: fixture.projectId, teamId: team.id, contentSessionId: 'content-session-1',
      platformSource: 'codex', metadata: { project: 'repo-a', prompt: 'Fix the login redirect' },
    });
    fixture.sessionId = session.id;
    await fixture.storage.observations.create({
      projectId: fixture.projectId, teamId: team.id, serverSessionId: session.id,
      kind: 'bugfix', content: 'Fixed login redirect loop.',
      metadata: { title: 'Login redirect fixed', narrative: 'The callback dropped the return URL.',
        facts: ['return URL was dropped'], files_modified: ['/repo-a/src/auth.ts'], project: 'repo-a' },
    });
    await fixture.storage.observations.create({
      projectId: fixture.projectId, teamId: team.id, serverSessionId: session.id,
      kind: 'summary', content: 'Session summary.',
      metadata: { request: 'Fix login', completed: 'Redirect fixed', next_steps: 'Add a test' },
    });
    await fixture.storage.observations.create({
      projectId: fixture.otherProjectId, teamId: team.id, kind: 'manual', content: 'A manual note.',
    });
    await fixture.storage.observations.create({
      projectId: fixture.foreignProjectId, teamId: fixture.foreignTeamId,
      kind: 'discovery', content: 'Foreign secret.', metadata: { title: 'Foreign row' },
    });
    fixture.teamKey = await fixture.key(null);
    fixture.projectKey = await fixture.key(fixture.projectId, ['memories:read']);
    fixture.writeOnlyKey = await fixture.key(null, ['memories:write']);
  });

  afterEach(async () => {
    if (fixture.server?.getHttpServer()) await fixture.server.close();
    fixture.server = null;
    if (fixture.pool) {
      await fixture.pool.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(fixture.schemaName)} CASCADE`);
      await fixture.pool.end();
    }
    spies.forEach(spy => spy.mockRestore());
  });
  return fixture;
}
