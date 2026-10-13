// SPDX-License-Identifier: Apache-2.0
//
// AMEM-16: `server keys` read api_keys.last_used_at, a column the schema never
// created, so listing keys failed on every fresh database. The column now
// exists and is stamped when a key authenticates. Postgres-gated.

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import pg from 'pg';
import { randomUUID } from 'crypto';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
} from '../../src/storage/postgres/index.js';
import { verifyPostgresApiKey } from '../../src/server/middleware/postgres-auth.js';
import { listServerApiKeys } from '../../src/server/runtime/ServerService.js';
import { logger } from '../../src/utils/logger.js';
import { newApiKey } from '../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.CLAUDE_MEM_TEST_POSTGRES_URL;
const q = (n: string) => `"${n.replaceAll('"', '""')}"`;

async function lastUsed(client: PostgresPoolClient, id: string): Promise<Date | null> {
  const r = await client.query<{ last_used_at: Date | null }>('SELECT last_used_at FROM api_keys WHERE id = $1', [id]);
  return r.rows[0]!.last_used_at;
}

async function waitFor<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 50; i++) {
    const v = await read();
    if (done(v)) return v;
    await Bun.sleep(20);
  }
  return read();
}

describe('API key last use (AMEM-16)', () => {
  if (!testDatabaseUrl) {
    it.skip('requires CLAUDE_MEM_TEST_POSTGRES_URL', () => {});
    return;
  }

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let keyId: string;
  let rawKey: string;
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    spies = ['info', 'warn', 'error', 'debug'].map((m) => spyOn(logger, m as 'info').mockImplementation(() => {}));
    pool = new pg.Pool({ connectionString: testDatabaseUrl });
    client = await pool.connect();
    schemaName = `cm_lastused_${randomUUID().replaceAll('-', '_')}`;
    await client.query(`CREATE SCHEMA ${q(schemaName)}`);
    await client.query(`SET search_path TO ${q(schemaName)}`);
    await bootstrapServerPostgresSchema(client);
    pool.on('connect', (c) => { c.query(`SET search_path TO ${q(schemaName)}`).catch(() => {}); });
    const storage = createPostgresStorageRepositories(client);
    const team = await storage.teams.create({ name: 'team' });
    const key = newApiKey();
    rawKey = key.raw;
    const created = await storage.auth.createApiKey({ keyHash: key.hash, teamId: team.id, projectId: null, actorId: 't', scopes: ['memories:read'] });
    keyId = created.id;
  });

  afterEach(async () => {
    try { await client.query(`DROP SCHEMA IF EXISTS ${q(schemaName)} CASCADE`); } catch {}
    client.release();
    await pool.end();
    for (const s of spies) s.mockRestore();
  });

  it('lists keys on a fresh database, with no use recorded yet', async () => {
    const { rows } = await listServerApiKeys(client, { active: true, teamId: null, limit: 100, offset: 0 });
    expect(rows.map(r => r.id)).toEqual([keyId]);
    expect(rows[0]!.last_used_at).toBeNull();
    expect(Object.keys(rows[0]!)).not.toContain('key_hash');
  });

  it('records when a key authenticates, at most once a minute', async () => {
    expect(await verifyPostgresApiKey(client, rawKey, [])).not.toBeNull();
    const first = await waitFor(() => lastUsed(client, keyId), v => v !== null);
    expect(first).not.toBeNull();

    expect(await verifyPostgresApiKey(client, rawKey, [])).not.toBeNull();
    await Bun.sleep(200);
    expect((await lastUsed(client, keyId))!.getTime()).toBe(first!.getTime());

    await client.query(`UPDATE api_keys SET last_used_at = now() - interval '2 minutes' WHERE id = $1`, [keyId]);
    const stale = (await lastUsed(client, keyId))!.getTime();
    expect(await verifyPostgresApiKey(client, rawKey, [])).not.toBeNull();
    const fresh = await waitFor(() => lastUsed(client, keyId), v => v!.getTime() > stale);
    expect(fresh!.getTime()).toBeGreaterThan(stale);
  });

  it('does not record use for a key that fails its scope check', async () => {
    expect(await verifyPostgresApiKey(client, rawKey, ['memories:write'])).toBeNull();
    await Bun.sleep(200);
    expect(await lastUsed(client, keyId)).toBeNull();
  });
});
