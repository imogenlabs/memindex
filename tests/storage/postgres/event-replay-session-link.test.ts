// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type pg from 'pg';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories, type PostgresStorageRepositories } from '../../../src/storage/postgres/index.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../../sdk/pg-isolation.js';

const databaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('event replay session linkage', () => {
  if (!databaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let pool: pg.Pool;
  let schema: string;
  let storage: PostgresStorageRepositories;
  let teamId: string;
  let projectId: string;

  beforeEach(async () => {
    schema = await createIsolatedSchema(databaseUrl, 'mi_replay');
    pool = poolForSchema(databaseUrl, schema);
    await bootstrapServerPostgresSchema(pool);
    storage = createPostgresStorageRepositories(pool);
    teamId = (await storage.teams.create({ name: 'Replay team' })).id;
    projectId = (await storage.projects.create({ teamId, name: 'Replay project' })).id;
  });
  afterEach(async () => {
    await pool.end();
    await dropSchema(databaseUrl, schema);
  });

  it('links a previously unscoped event without changing its identity or replacing its first session', async () => {
    const scope = { projectId, teamId };
    const input = { ...scope, contentSessionId: 'native-session', sourceAdapter: 'hook',
      eventType: 'tool_use', occurredAt: new Date(1000), payload: { result: 'deployed' } };
    const first = await storage.agentEvents.create(input);
    expect(first.serverSessionId).toBeNull();
    const session = await storage.sessions.create({ ...scope, contentSessionId: 'native-session' });
    const linked = await storage.agentEvents.create({ ...input, serverSessionId: session.id });
    expect(linked.id).toBe(first.id);
    expect(linked.serverSessionId).toBe(session.id);
    const other = await storage.sessions.create({ ...scope, contentSessionId: 'other-session' });
    for (const serverSessionId of [other.id, null]) {
      const replay = await storage.agentEvents.create({ ...input, serverSessionId });
      expect(replay.id).toBe(first.id);
      expect(replay.serverSessionId).toBe(session.id);
    }
    expect(await storage.agentEvents.listByProject({ ...scope, serverSessionId: session.id })).toHaveLength(1);
    const otherProject = await storage.projects.create({ teamId, name: 'Other project' });
    const foreignSession = await storage.sessions.create({ projectId: otherProject.id, teamId });
    await expect(storage.agentEvents.create({ ...input, serverSessionId: foreignSession.id })).rejects.toThrow('server_session_id must belong');
  });
});
