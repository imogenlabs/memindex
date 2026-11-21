// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type pg from 'pg';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories, type PostgresStorageRepositories } from '../../../src/storage/postgres/index.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../../sdk/pg-isolation.js';

const databaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('session creation replay state', () => {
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

  it('keeps lifecycle progress on omitted state and honors explicit state', async () => {
    const input = { projectId, teamId, contentSessionId: 'native-session', platformSource: 'codex' };
    const first = await storage.sessions.create(input);
    expect(first.generationStatus).toBe('idle');
    await storage.sessions.markGenerationCompleted({ id: first.id, projectId, teamId });
    const replay = await storage.sessions.create(input);
    expect(replay.id).toBe(first.id);
    expect(replay.generationStatus).toBe('completed');
    const explicit = await storage.sessions.create({ ...input, generationStatus: 'processing' });
    expect(explicit.id).toBe(first.id);
    expect(explicit.generationStatus).toBe('processing');
    const otherPlatform = await storage.sessions.create({ ...input, platformSource: 'claude-code' });
    expect(otherPlatform.id).not.toBe(first.id);
    expect(otherPlatform.generationStatus).toBe('idle');
  });
});
