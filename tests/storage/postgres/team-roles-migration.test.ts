// SPDX-License-Identifier: Apache-2.0
//
// AMEM-63: the schema step that introduces team roles, run against a database
// shaped like the hosted one before it: keys whose actors were never members,
// a key minted through POST /v1/keys (whose actor was the minting KEY's id),
// revoked and expired keys, and a member row that already existed.
//
// What must hold:
//   - every key that worked before still works, as an owner of its team;
//   - a key minted by another key now belongs to that key's person;
//   - dead keys promote nobody, and an existing member keeps their role;
//   - the step runs ONCE: a key without a member added later is NOT promoted
//     by the next start (that would undo a removal on every restart).
//
// Postgres-gated: set MEMINDEX_TEST_POSTGRES_URL.

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import pg from 'pg';
import { bootstrapServerPostgresSchema, SERVER_POSTGRES_SCHEMA_VERSION } from '../../../src/storage/postgres/index.js';
import { verifyPostgresApiKey } from '../../../src/server/middleware/postgres-auth.js';
import { logger } from '../../../src/utils/logger.js';
import { createIsolatedSchema, dropSchema, newApiKey, poolForSchema } from '../../sdk/pg-isolation.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('team roles migration (AMEM-63)', () => {
  if (!DATABASE_URL) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let schemaName: string;
  let pool: pg.Pool;
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    spies = ['info', 'warn', 'error', 'debug'].map(m => spyOn(logger, m as 'info').mockImplementation(() => {}));
    schemaName = await createIsolatedSchema(DATABASE_URL!, 'amem63_mig');
    pool = poolForSchema(DATABASE_URL!, schemaName);
    await bootstrapServerPostgresSchema(pool);
    // Back to the shape of a database from before AMEM-63.
    await pool.query('DROP TABLE team_invites');
    await pool.query('DELETE FROM server_beta_schema_migrations WHERE version = $1', [SERVER_POSTGRES_SCHEMA_VERSION]);
  });

  afterEach(async () => {
    await pool.end();
    await dropSchema(DATABASE_URL!, schemaName);
    spies.forEach(s => s.mockRestore());
  });

  // Straight SQL, the way the old code wrote keys: no member required.
  async function legacyKey(input: {
    teamId: string | null; actorId: string; scopes?: string[]; revoked?: boolean; expired?: boolean;
  }): Promise<{ id: string; raw: string }> {
    const key = newApiKey();
    const id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO api_keys (id, key_hash, team_id, actor_id, scopes, revoked_at, expires_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        id, key.hash, input.teamId, input.actorId, JSON.stringify(input.scopes ?? ['memories:read', 'memories:write']),
        input.revoked ? new Date() : null, input.expired ? new Date(Date.now() - 60_000) : null,
      ],
    );
    return { id, raw: key.raw };
  }

  async function team(name: string): Promise<string> {
    const id = crypto.randomUUID();
    await pool.query('INSERT INTO teams (id, name) VALUES ($1, $2)', [id, name]);
    return id;
  }

  async function members(teamId: string): Promise<[string, string][]> {
    const r = await pool.query('SELECT user_id, role FROM team_members WHERE team_id = $1 ORDER BY user_id', [teamId]);
    return r.rows.map(row => [row.user_id, row.role]);
  }

  it('maps every working key to an owner of its team, once, and leaves later orphans alone', async () => {
    const teamA = await team('a');
    const teamB = await team('b');
    const cli = await legacyKey({ teamId: teamA, actorId: 'system:server-cli' });
    // Minted through the old POST /v1/keys: actor = the minting key's id.
    const minted = await legacyKey({ teamId: teamA, actorId: cli.id, scopes: ['memories:read'] });
    const mintedTwice = await legacyKey({ teamId: teamA, actorId: minted.id, scopes: ['memories:read'] });
    await legacyKey({ teamId: teamA, actorId: 'gone-revoked', revoked: true });
    await legacyKey({ teamId: teamA, actorId: 'gone-expired', expired: true });
    await pool.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, 'already-viewer', 'viewer')`, [teamA]);
    const viewerKey = await legacyKey({ teamId: teamA, actorId: 'already-viewer' });
    const hook = await legacyKey({ teamId: teamB, actorId: 'system:local-hook-bootstrap' });
    const teamless = await legacyKey({ teamId: null, actorId: 'nobody' });

    // Before the step, with the new rule, none of the orphans would work.
    expect(await verifyPostgresApiKey(pool, cli.raw, [])).toBeNull();

    await bootstrapServerPostgresSchema(pool);

    const tables = await pool.query(`SELECT to_regclass('team_invites') AS t`);
    expect(tables.rows[0].t).toBe('team_invites');
    const version = await pool.query('SELECT 1 FROM server_beta_schema_migrations WHERE version = $1', [SERVER_POSTGRES_SCHEMA_VERSION]);
    expect(version.rowCount).toBe(1);

    expect(await members(teamA)).toEqual([['already-viewer', 'viewer'], ['system:server-cli', 'owner']]);
    expect(await members(teamB)).toEqual([['system:local-hook-bootstrap', 'owner']]);
    const actors = await pool.query('SELECT id, actor_id FROM api_keys WHERE id = ANY($1)', [[minted.id, mintedTwice.id]]);
    expect(actors.rows.map(r => r.actor_id)).toEqual(['system:server-cli', 'system:server-cli']);

    expect(await verifyPostgresApiKey(pool, cli.raw, ['memories:write'])).toMatchObject({ teamId: teamA, role: 'owner', actorId: 'system:server-cli' });
    expect(await verifyPostgresApiKey(pool, minted.raw, ['memories:read'])).toMatchObject({ role: 'owner', actorId: 'system:server-cli' });
    // A minted read key stays a read key: the role does not widen the key.
    expect(await verifyPostgresApiKey(pool, minted.raw, ['memories:write'])).toBeNull();
    expect(await verifyPostgresApiKey(pool, hook.raw, [])).toMatchObject({ teamId: teamB, role: 'owner' });
    expect(await verifyPostgresApiKey(pool, viewerKey.raw, [])).toMatchObject({ role: 'viewer' });
    expect(await verifyPostgresApiKey(pool, teamless.raw, [])).toBeNull();

    // A later key whose actor is not a member (a removed person's key that was
    // somehow left active) must not be promoted by the next start.
    const later = await legacyKey({ teamId: teamA, actorId: 'removed-later' });
    await bootstrapServerPostgresSchema(pool);
    await bootstrapServerPostgresSchema(pool);
    expect(await members(teamA)).toEqual([['already-viewer', 'viewer'], ['system:server-cli', 'owner']]);
    expect(await verifyPostgresApiKey(pool, later.raw, [])).toBeNull();
  });

  it('on a fresh database the step finds nothing and records itself', async () => {
    await bootstrapServerPostgresSchema(pool);
    const rows = await pool.query('SELECT count(*)::int AS n FROM team_members');
    expect(rows.rows[0].n).toBe(0);
    const version = await pool.query('SELECT 1 FROM server_beta_schema_migrations WHERE version = $1', [SERVER_POSTGRES_SCHEMA_VERSION]);
    expect(version.rowCount).toBe(1);
  });
});
