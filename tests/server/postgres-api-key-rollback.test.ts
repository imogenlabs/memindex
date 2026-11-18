import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type pg from 'pg';
import { createHash } from 'node:crypto';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories } from '../../src/storage/postgres/index.js';
import { ensureApiKeySchema } from '../../src/storage/postgres/schema.js';
import { verifyPostgresApiKey } from '../../src/server/middleware/postgres-auth.js';
import { hashApiKeyAsync, apiKeyPrefix } from '../../src/server/auth/api-key-hash.js';
import { verifyPostgresApiKey as verifyPreviousServer } from './fixtures/postgres-auth-before-scrypt.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../sdk/pg-isolation.js';

const databaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('Postgres API key upgrade and rollback', () => {
  if (!databaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  let pool: pg.Pool;
  let schema: string;
  let teamId: string;
  let projectId: string;
  const raw = 'mi_existing_customer_key_before_scrypt';
  const sha256 = createHash('sha256').update(raw).digest('hex');

  beforeEach(async () => {
    schema = await createIsolatedSchema(databaseUrl, 'mi_key_rollback');
    pool = poolForSchema(databaseUrl, schema);
    await bootstrapServerPostgresSchema(pool);
    // Model a previously installed schema, before the additive upgrade.
    await pool.query('ALTER TABLE api_keys DROP COLUMN IF EXISTS key_prefix');
    const repos = createPostgresStorageRepositories(pool);
    teamId = (await repos.teams.create({ name: 'customer' })).id;
    projectId = (await repos.projects.create({ teamId, name: 'notes' })).id;
    await repos.teams.ensureMember({ teamId, userId: 'customer', role: 'owner' });
    await repos.auth.createApiKey({ id: 'existing-key', keyHash: sha256,
      teamId, projectId, actorId: 'customer', scopes: ['memories:read', 'memories:write'] });
  });

  afterEach(async () => {
    await pool.end();
    await dropSchema(databaseUrl, schema);
  });

  it('keeps old keys signing in and preserves their complete row for the previous server', async () => {
    const before = (await pool.query('SELECT * FROM api_keys WHERE id = $1', ['existing-key'])).rows[0];
    expect(await verifyPreviousServer(pool, raw, ['memories:read'])).toMatchObject({ apiKeyId: 'existing-key' });
    await ensureApiKeySchema(pool);
    await ensureApiKeySchema(pool);
    const current = await Promise.all(Array.from({ length: 20 }, () => verifyPostgresApiKey(pool, raw, ['memories:read'])));
    expect(current.every(key => key?.apiKeyId === 'existing-key')).toBe(true);
    const after = (await pool.query('SELECT * FROM api_keys WHERE id = $1', ['existing-key'])).rows[0];
    expect(after.key_hash).toBe(sha256);
    expect(after.key_prefix).toBeNull();
    expect(after.updated_at).toEqual(before.updated_at);
    expect((await pool.query('SELECT id FROM api_keys WHERE key_hash = $1', [sha256])).rows).toEqual([{ id: 'existing-key' }]);
    expect(await verifyPreviousServer(pool, raw, ['memories:read'])).toMatchObject({ apiKeyId: 'existing-key', actorId: 'customer', role: 'owner' });
    expect(await verifyPreviousServer(pool, raw + 'wrong', [])).toBeNull();
  });

  it('upgrades through full bootstrap without rewriting an old key', async () => {
    await bootstrapServerPostgresSchema(pool);
    expect(await verifyPostgresApiKey(pool, raw, ['memories:read'])).not.toBeNull();
    expect(await verifyPreviousServer(pool, raw, ['memories:read'])).not.toBeNull();
    expect((await pool.query('SELECT key_hash, key_prefix FROM api_keys WHERE id = $1', ['existing-key'])).rows)
      .toEqual([{ key_hash: sha256, key_prefix: null }]);
  });

  it('salted keys retain live membership, scope, expiry and revocation checks', async () => {
    await ensureApiKeySchema(pool);
    const repos = createPostgresStorageRepositories(pool);
    const saltedRaw = 'mi_new_customer_key_after_scrypt';
    const key = await repos.auth.createApiKeyWithPrefix({ keyHash: await hashApiKeyAsync(saltedRaw),
      keyPrefix: apiKeyPrefix(saltedRaw), teamId, projectId, actorId: 'customer', scopes: ['memories:read'] });
    expect(await verifyPreviousServer(pool, saltedRaw, [])).toBeNull();
    expect(await verifyPostgresApiKey(pool, saltedRaw, ['memories:read'])).toMatchObject({ apiKeyId: key.id, role: 'owner' });
    await pool.query("UPDATE team_members SET role = 'viewer' WHERE team_id = $1", [teamId]);
    expect(await verifyPostgresApiKey(pool, saltedRaw, ['memories:read'])).toMatchObject({ role: 'viewer' });
    await pool.query("UPDATE api_keys SET scopes = '[]'::jsonb WHERE id = $1", [key.id]);
    expect(await verifyPostgresApiKey(pool, saltedRaw, ['memories:read'])).toBeNull();
    await pool.query("UPDATE api_keys SET scopes = '[\"memories:read\"]'::jsonb, expires_at = now() - interval '1 minute' WHERE id = $1", [key.id]);
    expect(await verifyPostgresApiKey(pool, saltedRaw, [])).toBeNull();
    await pool.query('UPDATE api_keys SET expires_at = NULL, revoked_at = now() WHERE id = $1', [key.id]);
    expect(await verifyPostgresApiKey(pool, saltedRaw, [])).toBeNull();
    await pool.query('UPDATE api_keys SET revoked_at = NULL WHERE id = $1', [key.id]);
    await pool.query('DELETE FROM team_members WHERE team_id = $1', [teamId]);
    expect(await verifyPostgresApiKey(pool, saltedRaw, [])).toBeNull();
    // The SHA-only previous verifier does not understand keys issued after the upgrade.
    expect(await verifyPreviousServer(pool, saltedRaw, [])).toBeNull();
  });

  for (const change of ['revoke', 'scope', 'expiry', 'hash', 'member'] as const) {
    it(`enforces a ${change} change while salted verification is pending`, async () => {
      await ensureApiKeySchema(pool);
      const saltedRaw = `mi_pending_${change}_key`;
      const key = await createPostgresStorageRepositories(pool).auth.createApiKeyWithPrefix({
        keyHash: await hashApiKeyAsync(saltedRaw), keyPrefix: apiKeyPrefix(saltedRaw),
        teamId, projectId, actorId: 'customer', scopes: ['memories:read'],
      });
      let entered!: () => void;
      let resume!: () => void;
      const read = new Promise<void>(resolve => { entered = resolve; });
      const gate = new Promise<void>(resolve => { resume = resolve; });
      const delayedPool = { query: async (sql: string, values?: unknown[]) => {
        const result = await pool.query(sql, values);
        if (sql.includes('WHERE key_prefix')) { entered(); await gate; }
        return result;
      } } as pg.Pool;
      const verifying = verifyPostgresApiKey(delayedPool, saltedRaw, ['memories:read']);
      try {
        await read;
        if (change === 'revoke') await pool.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [key.id]);
        else if (change === 'scope') await pool.query("UPDATE api_keys SET scopes = '[]'::jsonb WHERE id = $1", [key.id]);
        else if (change === 'expiry') await pool.query("UPDATE api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1", [key.id]);
        else if (change === 'hash') await pool.query('UPDATE api_keys SET key_hash = $1 WHERE id = $2', [await hashApiKeyAsync('replacement'), key.id]);
        else await pool.query('DELETE FROM team_members WHERE team_id = $1', [teamId]);
      } finally {
        resume();
      }
      expect(await verifying).toBeNull();
      expect((await pool.query('SELECT last_used_at FROM api_keys WHERE id = $1', [key.id])).rows[0].last_used_at).toBeNull();
    });
  }
});
