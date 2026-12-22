import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import pg from 'pg';
import { bootstrapServerPostgresSchema, TEAM_ROLES_SCHEMA_VERSION } from '../../../src/storage/postgres/index.js';
import { verifyPostgresApiKey } from '../../../src/server/middleware/postgres-auth.js';
import { logger } from '../../../src/utils/logger.js';
import { createIsolatedSchema, dropSchema, newApiKey, poolForSchema } from '../../sdk/pg-isolation.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('team roles migration', () => {
  if (!DATABASE_URL) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let schemaName: string;
  let pool: pg.Pool;
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    spies = ['info', 'warn', 'error', 'debug'].map(m => spyOn(logger, m as 'info').mockImplementation(() => {}));
    schemaName = await createIsolatedSchema(DATABASE_URL!, 'team_roles_mig');
    pool = poolForSchema(DATABASE_URL!, schemaName);
    await bootstrapServerPostgresSchema(pool);
    await pool.query('DROP TABLE team_invites');
    await pool.query('DELETE FROM server_beta_schema_migrations WHERE version = $1', [TEAM_ROLES_SCHEMA_VERSION]);
  });

  afterEach(async () => {
    await pool.end();
    await dropSchema(DATABASE_URL!, schemaName);
    spies.forEach(s => s.mockRestore());
  });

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
    const minted = await legacyKey({ teamId: teamA, actorId: cli.id, scopes: ['memories:read'] });
    const mintedTwice = await legacyKey({ teamId: teamA, actorId: minted.id, scopes: ['memories:read'] });
    await legacyKey({ teamId: teamA, actorId: 'gone-revoked', revoked: true });
    await legacyKey({ teamId: teamA, actorId: 'gone-expired', expired: true });
    await pool.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, 'already-viewer', 'viewer')`, [teamA]);
    const viewerKey = await legacyKey({ teamId: teamA, actorId: 'already-viewer' });
    const hook = await legacyKey({ teamId: teamB, actorId: 'system:local-hook-bootstrap' });
    const teamless = await legacyKey({ teamId: null, actorId: 'nobody' });

    expect(await verifyPostgresApiKey(pool, cli.raw, ['memories:read'])).toBeNull();

    await bootstrapServerPostgresSchema(pool);

    const tables = await pool.query(`SELECT to_regclass('team_invites') AS t`);
    expect(tables.rows[0].t).toBe('team_invites');
    const version = await pool.query('SELECT 1 FROM server_beta_schema_migrations WHERE version = $1', [TEAM_ROLES_SCHEMA_VERSION]);
    expect(version.rowCount).toBe(1);

    expect(await members(teamA)).toEqual([['already-viewer', 'viewer'], ['system:server-cli', 'owner']]);
    expect(await members(teamB)).toEqual([['system:local-hook-bootstrap', 'owner']]);
    const actors = await pool.query('SELECT id, actor_id FROM api_keys WHERE id = ANY($1)', [[minted.id, mintedTwice.id]]);
    expect(actors.rows.map(r => r.actor_id)).toEqual(['system:server-cli', 'system:server-cli']);

    expect(await verifyPostgresApiKey(pool, cli.raw, ['memories:write'])).toMatchObject({ teamId: teamA, role: 'owner', actorId: 'system:server-cli' });
    expect(await verifyPostgresApiKey(pool, minted.raw, ['memories:read'])).toMatchObject({ role: 'owner', actorId: 'system:server-cli' });
    expect(await verifyPostgresApiKey(pool, minted.raw, ['memories:write'])).toBeNull();
    expect(await verifyPostgresApiKey(pool, hook.raw, ['memories:read'])).toMatchObject({ teamId: teamB, role: 'owner' });
    expect(await verifyPostgresApiKey(pool, viewerKey.raw, ['memories:read'])).toMatchObject({ role: 'viewer' });
    expect(await verifyPostgresApiKey(pool, teamless.raw, ['memories:read'])).toBeNull();

    const later = await legacyKey({ teamId: teamA, actorId: 'removed-later' });
    await bootstrapServerPostgresSchema(pool);
    await bootstrapServerPostgresSchema(pool);
    expect(await members(teamA)).toEqual([['already-viewer', 'viewer'], ['system:server-cli', 'owner']]);
    expect(await verifyPostgresApiKey(pool, later.raw, ['memories:read'])).toBeNull();
  });

  it('on a fresh database the step finds nothing and records itself', async () => {
    await bootstrapServerPostgresSchema(pool);
    const rows = await pool.query('SELECT count(*)::int AS n FROM team_members');
    expect(rows.rows[0].n).toBe(0);
    const version = await pool.query('SELECT 1 FROM server_beta_schema_migrations WHERE version = $1', [TEAM_ROLES_SCHEMA_VERSION]);
    expect(version.rowCount).toBe(1);
  });
});
