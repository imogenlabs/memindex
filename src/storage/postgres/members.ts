import { createHash, randomBytes } from 'crypto';
import { apiKeyPrefix, hashApiKeyAsync } from '../../server/auth/api-key-hash.js';
import type { PostgresPool, PostgresPoolClient } from './pool.js';
import { withPostgresTransaction } from './pool.js';
import { PostgresAuthRepository } from './auth.js';
import type { PostgresTeamRole } from './teams.js';
import { newId, toEpoch, toJsonObject, type JsonObject } from './utils.js';

const ROLE_ORDER: readonly PostgresTeamRole[] = ['viewer', 'member', 'admin', 'owner'];

function rank(role: PostgresTeamRole): number {
  return ROLE_ORDER.indexOf(role);
}

export interface MemberActor {
  teamId: string;
  userId: string | null;
  role: PostgresTeamRole;
  apiKeyId: string | null;
  requestId?: string | null;
  allows: (role: PostgresTeamRole) => boolean;
}

export interface PostgresMember {
  teamId: string;
  userId: string;
  role: PostgresTeamRole;
  metadata: JsonObject;
  createdAtEpoch: number;
  updatedAtEpoch: number;
}

export interface PostgresInvite {
  id: string;
  teamId: string;
  email: string;
  role: PostgresTeamRole;
  invitedBy: string;
  expiresAtEpoch: number;
  createdAtEpoch: number;
}

export type MemberChangeResult =
  | { kind: 'forbidden' }
  | { kind: 'ok'; member: PostgresMember; previousRole: PostgresTeamRole }
  | { kind: 'not_found' }
  | { kind: 'outranked' }
  | { kind: 'last_owner' }
  /** Asked to make someone owner where ownership is handed over: an offer was made, and nobody's role changed. */
  | { kind: 'offered'; userId: string }
  | { kind: 'offer_refused'; message: string };

/**
 * Where ownership is handed over (a hosting extension supplies this), nobody is made an owner by an invitation or a
 * role change: an owner offers it, and the person accepts it themselves.
 */
export interface OwnerHandover {
  /**
   * Inside the caller's transaction, under the team's lock: records an offer from `by`, an owner, to `to`, an admin of
   * the team now. Null when the offer was made; otherwise why not, in words for whoever asked.
   */
  offer(client: PostgresPoolClient, input: { teamId: string; by: string; to: string; via: 'invite' | 'api' }): Promise<string | null>;
}

export type MemberRemoveResult =
  | { kind: 'forbidden' }
  | { kind: 'ok'; userId: string; revokedKeyIds: string[] }
  | { kind: 'not_found' }
  | { kind: 'outranked' }
  | { kind: 'last_owner' };

/**
 * How many seats a team may fill, or null for no limit. The open server has no
 * limit; a hosting extension supplies this to bill per seat.
 */
export type SeatLimitLookup = (client: PostgresPoolClient, teamId: string) => Promise<number | null>;

export type InviteResult =
  | { kind: 'forbidden' }
  | { kind: 'no_seat'; limit: number }
  | { kind: 'ok'; invite: PostgresInvite; token: string }
  | { kind: 'outranked' }
  | { kind: 'already_member' };

export type AcceptResult =
  | { kind: 'ok'; member: PostgresMember; apiKeyId: string; apiKey: string }
  | { kind: 'invalid' }
  | { kind: 'no_seat'; limit: number }
  | { kind: 'already_member' };

/** Joining by the invited address: no key is made, and an invitation as owner joins as an admin with an offer. */
export type JoinResult =
  | { kind: 'ok'; member: PostgresMember; ownerOffered: boolean }
  | { kind: 'invalid' }
  | { kind: 'no_seat'; limit: number }
  | { kind: 'already_member' };

export type KeyRevokeResult =
  | { kind: 'forbidden' }
  | { kind: 'ok'; id: string }
  | { kind: 'not_found' }
  | { kind: 'outranked' };

interface MemberRow {
  team_id: string;
  user_id: string;
  role: PostgresTeamRole;
  metadata: unknown;
  created_at: Date;
  updated_at: Date;
}

interface InviteRow {
  id: string;
  team_id: string;
  email: string;
  role: PostgresTeamRole;
  invited_by: string;
  expires_at: Date;
  created_at: Date;
}

export function hashSecret(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export const MEMBER_KEY_SCOPES: readonly string[] = ['memories:read', 'memories:write'];

export class PostgresMembersRepository {
  constructor(
    private readonly pool: PostgresPool,
    private readonly seatLimit: SeatLimitLookup | null = null,
    private readonly ownerHandover: OwnerHandover | null = null,
  ) {}

  async list(teamId: string): Promise<PostgresMember[]> {
    const result = await this.pool.query<MemberRow>(
      'SELECT * FROM team_members WHERE team_id = $1 ORDER BY created_at, user_id',
      [teamId]
    );
    return result.rows.map(mapMember);
  }

  async createInvite(actor: MemberActor, input: {
    email: string;
    role: PostgresTeamRole;
    expiresAt: Date;
  }): Promise<InviteResult> {
    return withPostgresTransaction(this.pool, async client => {
      await lockTeam(client, actor.teamId);
      const role = await currentRole(client, actor);
      if (!role) return { kind: 'forbidden' } as const;
      if (rank(input.role) > rank(role)) return { kind: 'outranked' } as const;
      const existing = await client.query(
        'SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2',
        [actor.teamId, input.email]
      );
      if ((existing.rowCount ?? 0) > 0) return { kind: 'already_member' } as const;
      const limit = await this.seatLimit?.(client, actor.teamId) ?? null;
      if (limit !== null && await seatsTaken(client, actor.teamId) >= limit && !await hasPendingInvite(client, actor.teamId, input.email)) {
        return { kind: 'no_seat', limit } as const;
      }
      const token = `inv_${randomBytes(24).toString('hex')}`;
      const row = (await client.query<InviteRow>(
        `
          INSERT INTO team_invites (id, team_id, token_hash, email, role, invited_by, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          RETURNING id, team_id, email, role, invited_by, expires_at, created_at
        `,
        [newId(), actor.teamId, hashSecret(token), input.email, input.role, actorName(actor), input.expiresAt]
      )).rows[0]!;
      const invite = mapInvite(row);
      await audit(client, actor, 'member.invited', 'team_invite', invite.id, {
        email: invite.email, role: invite.role, expiresAt: new Date(invite.expiresAtEpoch).toISOString(),
      });
      return { kind: 'ok', invite, token } as const;
    });
  }

  async acceptInvite(token: string, inviterMayInvite: (role: PostgresTeamRole) => boolean): Promise<AcceptResult> {
    const tokenHash = hashSecret(token);
    return withPostgresTransaction(this.pool, async client => {
      const found = (await client.query<{ team_id: string }>(
        'SELECT team_id FROM team_invites WHERE token_hash = $1',
        [tokenHash]
      )).rows[0];
      if (!found) return { kind: 'invalid' } as const;
      await lockTeam(client, found.team_id);
      const claimed = (await client.query<InviteRow>(
        `
          UPDATE team_invites SET accepted_at = now()
          WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
          RETURNING id, team_id, email, role, invited_by, expires_at, created_at
        `,
        [tokenHash]
      )).rows[0];
      if (!claimed) return { kind: 'invalid' } as const;
      if (!await inviterStillMay(client, claimed, inviterMayInvite)) throw new InviteNoLongerValid();
      // Seats can shrink after an invite went out. The claim above is rolled
      // back by the throw, so the invite stays usable once a seat is added.
      const limit = await this.seatLimit?.(client, claimed.team_id) ?? null;
      if (limit !== null && !await isMember(client, claimed.team_id, claimed.email) && await membersCount(client, claimed.team_id) >= limit) {
        throw new NoSeatError(limit);
      }
      const inserted = (await client.query<MemberRow>(
        `
          INSERT INTO team_members (team_id, user_id, role, metadata)
          VALUES ($1, $2, $3, $4::jsonb)
          ON CONFLICT (team_id, user_id) DO NOTHING
          RETURNING *
        `,
        [claimed.team_id, claimed.email, claimed.role, JSON.stringify({ inviteId: claimed.id, invitedBy: claimed.invited_by })]
      )).rows[0];
      if (!inserted) {
        throw new AlreadyMemberError();
      }
      const member = mapMember(inserted);
      await revokePendingInvites(client, member.teamId, member.userId);
      const apiKey = `mi_${randomBytes(24).toString('hex')}`;
      const auth = new PostgresAuthRepository(client);
      const key = await auth.createApiKeyWithPrefix({
        keyHash: await hashApiKeyAsync(apiKey),
        keyPrefix: apiKeyPrefix(apiKey),
        teamId: member.teamId,
        actorId: member.userId,
        scopes: [...MEMBER_KEY_SCOPES],
      });
      const joined: MemberActor = {
        teamId: member.teamId, userId: member.userId, role: member.role, apiKeyId: null, allows: () => false,
      };
      await audit(client, joined, 'member.joined', 'team_member', member.userId, { inviteId: claimed.id, role: member.role });
      await audit(client, joined, 'api_key.created', 'api_key', key.id, { scopes: key.scopes, via: 'invite' });
      return { kind: 'ok', member, apiKeyId: key.id, apiKey } as const;
    }).catch(error => {
      if (error instanceof AlreadyMemberError) return { kind: 'already_member' } as const;
      if (error instanceof InviteNoLongerValid) return { kind: 'invalid' } as const;
      if (error instanceof NoSeatError) return { kind: 'no_seat', limit: error.limit } as const;
      throw error;
    });
  }

  /**
   * The invited address, signed in, joins: only an invitation made for that address, while it is still open, and only
   * while the person who sent it may still invite to that role and a seat is free. No key is made; the person makes
   * one, or connects an app, from their account. Ownership is never given here: an invitation as owner joins as an
   * admin, and, where ownership is handed over, with an offer from the inviter that they accept themselves.
   */
  async acceptInviteForEmail(
    inviteId: string, email: string, inviterMayInvite: (role: PostgresTeamRole) => boolean,
  ): Promise<JoinResult> {
    return withPostgresTransaction(this.pool, async client => {
      const found = (await client.query<{ team_id: string }>(
        'SELECT team_id FROM team_invites WHERE id = $1 AND email = $2',
        [inviteId, email]
      )).rows[0];
      if (!found) return { kind: 'invalid' } as const;
      await lockTeam(client, found.team_id);
      const claimed = (await client.query<InviteRow>(
        `
          UPDATE team_invites SET accepted_at = now()
          WHERE id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
          RETURNING id, team_id, email, role, invited_by, expires_at, created_at
        `,
        [inviteId, email]
      )).rows[0];
      if (!claimed) return { kind: 'invalid' } as const;
      if (!await inviterStillMay(client, claimed, inviterMayInvite)) throw new InviteNoLongerValid();
      // As in acceptInvite: a throw rolls the claim back, so the invitation waits for a seat.
      const limit = await this.seatLimit?.(client, claimed.team_id) ?? null;
      if (limit !== null && !await isMember(client, claimed.team_id, claimed.email) && await membersCount(client, claimed.team_id) >= limit) {
        throw new NoSeatError(limit);
      }
      const asOwner = claimed.role === 'owner';
      const role: PostgresTeamRole = asOwner ? 'admin' : claimed.role;
      const inserted = (await client.query<MemberRow>(
        `
          INSERT INTO team_members (team_id, user_id, role, metadata)
          VALUES ($1, $2, $3, $4::jsonb)
          ON CONFLICT (team_id, user_id) DO NOTHING
          RETURNING *
        `,
        [claimed.team_id, claimed.email, role, JSON.stringify({ inviteId: claimed.id, invitedBy: claimed.invited_by })]
      )).rows[0];
      if (!inserted) throw new AlreadyMemberError();
      const member = mapMember(inserted);
      await revokePendingInvites(client, member.teamId, member.userId);
      const joined: MemberActor = {
        teamId: member.teamId, userId: member.userId, role: member.role, apiKeyId: null, allows: () => false,
      };
      await audit(client, joined, 'member.joined', 'team_member', member.userId, { inviteId: claimed.id, role: member.role, via: 'sign-in' });
      let ownerOffered = false;
      if (asOwner && this.ownerHandover && claimed.invited_by !== LOCAL_DEV_ACTOR) {
        ownerOffered = await this.ownerHandover.offer(client, { teamId: member.teamId, by: claimed.invited_by, to: member.userId, via: 'invite' }) === null;
        if (ownerOffered) {
          await audit(client, joined, 'member.owner_offered', 'team_member', member.userId, { to: member.userId, offeredBy: claimed.invited_by, via: 'invite' });
        }
      }
      return { kind: 'ok', member, ownerOffered } as const;
    }).catch(error => {
      if (error instanceof AlreadyMemberError) return { kind: 'already_member' } as const;
      if (error instanceof InviteNoLongerValid) return { kind: 'invalid' } as const;
      if (error instanceof NoSeatError) return { kind: 'no_seat', limit: error.limit } as const;
      throw error;
    });
  }

  async changeRole(actor: MemberActor, targetUserId: string, newRole: PostgresTeamRole): Promise<MemberChangeResult> {
    return withPostgresTransaction(this.pool, async client => {
      await lockTeam(client, actor.teamId);
      const role = await currentRole(client, actor);
      if (!role) return { kind: 'forbidden' } as const;
      const target = await lockMember(client, actor.teamId, targetUserId);
      if (!target) return { kind: 'not_found' } as const;
      if (rank(target.role) > rank(role) || rank(newRole) > rank(role)) {
        return { kind: 'outranked' } as const;
      }
      if (newRole === 'owner' && target.role !== 'owner' && this.ownerHandover) {
        // Only a person can offer ownership: the offer is theirs, and it lapses if they stop being an owner.
        if (!actor.userId) return { kind: 'forbidden' } as const;
        const refused = await this.ownerHandover.offer(client, { teamId: actor.teamId, by: actor.userId, to: targetUserId, via: 'api' });
        if (refused) return { kind: 'offer_refused', message: refused } as const;
        await audit(client, actor, 'member.owner_offered', 'team_member', targetUserId, { to: targetUserId });
        return { kind: 'offered', userId: targetUserId } as const;
      }
      if (target.role === 'owner' && newRole !== 'owner' && await ownerCount(client, actor.teamId) <= 1) {
        return { kind: 'last_owner' } as const;
      }
      const row = (await client.query<MemberRow>(
        `
          UPDATE team_members SET role = $3, updated_at = now()
          WHERE team_id = $1 AND user_id = $2
          RETURNING *
        `,
        [actor.teamId, targetUserId, newRole]
      )).rows[0]!;
      await audit(client, actor, 'member.role_changed', 'team_member', targetUserId, { from: target.role, to: newRole });
      return { kind: 'ok', member: mapMember(row), previousRole: target.role } as const;
    });
  }

  async remove(actor: MemberActor, targetUserId: string): Promise<MemberRemoveResult> {
    return withPostgresTransaction(this.pool, async client => {
      await lockTeam(client, actor.teamId);
      const role = await currentRole(client, actor);
      if (!role) return { kind: 'forbidden' } as const;
      const target = await lockMember(client, actor.teamId, targetUserId);
      if (!target) return { kind: 'not_found' } as const;
      if (rank(target.role) > rank(role)) return { kind: 'outranked' } as const;
      if (target.role === 'owner' && await ownerCount(client, actor.teamId) <= 1) {
        return { kind: 'last_owner' } as const;
      }
      await client.query('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [actor.teamId, targetUserId]);
      const revoked = await client.query<{ id: string }>(
        `
          UPDATE api_keys SET revoked_at = now(), updated_at = now()
          WHERE team_id = $1 AND actor_id = $2 AND revoked_at IS NULL
          RETURNING id
        `,
        [actor.teamId, targetUserId]
      );
      const revokedKeyIds = revoked.rows.map(r => r.id).sort();
      const revokedInvites = await revokePendingInvites(client, actor.teamId, targetUserId);
      const revokedSentInvites = await revokeInvitesSentBy(client, actor.teamId, targetUserId);
      await audit(client, actor, 'member.removed', 'team_member', targetUserId, {
        role: target.role, revokedKeyIds, revokedInviteIds: [...revokedInvites, ...revokedSentInvites].sort(),
      });
      for (const id of revokedKeyIds) {
        await audit(client, actor, 'api_key.revoked', 'api_key', id, { reason: 'member removed', member: targetUserId });
      }
      return { kind: 'ok', userId: targetUserId, revokedKeyIds } as const;
    });
  }

  async revokeKey(actor: MemberActor, keyId: string): Promise<KeyRevokeResult> {
    return withPostgresTransaction(this.pool, async client => {
      await lockTeam(client, actor.teamId);
      const role = await currentRole(client, actor);
      if (!role) return { kind: 'forbidden' } as const;
      const row = (await client.query<{ id: string; actor_id: string; revoked_at: Date | null; role: PostgresTeamRole | null }>(
        `
          SELECT k.id, k.actor_id, k.revoked_at, m.role
          FROM api_keys k
          LEFT JOIN team_members m ON m.team_id = k.team_id AND m.user_id = k.actor_id
          WHERE k.id = $1 AND k.team_id = $2
          FOR UPDATE OF k
        `,
        [keyId, actor.teamId]
      )).rows[0];
      if (!row) return { kind: 'not_found' } as const;
      if (row.role && rank(row.role) > rank(role)) return { kind: 'outranked' } as const;
      if (!row.revoked_at) {
        await client.query('UPDATE api_keys SET revoked_at = now(), updated_at = now() WHERE id = $1', [keyId]);
        await audit(client, actor, 'api_key.revoked', 'api_key', keyId, { reason: 'revoked', member: row.actor_id });
      }
      return { kind: 'ok', id: keyId } as const;
    });
  }
}

class AlreadyMemberError extends Error {
  constructor() {
    super('already a member');
  }
}

class NoSeatError extends Error {
  constructor(readonly limit: number) {
    super('no free seat');
  }
}

async function membersCount(client: PostgresPoolClient, teamId: string): Promise<number> {
  const res = await client.query<{ n: string }>('SELECT count(*) AS n FROM team_members WHERE team_id = $1', [teamId]);
  return Number(res.rows[0]!.n);
}

async function isMember(client: PostgresPoolClient, teamId: string, userId: string): Promise<boolean> {
  const res = await client.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [teamId, userId]);
  return (res.rowCount ?? 0) > 0;
}

async function hasPendingInvite(client: PostgresPoolClient, teamId: string, email: string): Promise<boolean> {
  const res = await client.query(
    `SELECT 1 FROM team_invites
      WHERE team_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
    [teamId, email]
  );
  return (res.rowCount ?? 0) > 0;
}

/** Members plus people holding a pending invite (one seat per address). */
async function seatsTaken(client: PostgresPoolClient, teamId: string): Promise<number> {
  const res = await client.query<{ n: string }>(
    `SELECT (SELECT count(*) FROM team_members WHERE team_id = $1)
          + (SELECT count(DISTINCT i.email) FROM team_invites i
              WHERE i.team_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
                AND NOT EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = i.team_id AND m.user_id = i.email)) AS n`,
    [teamId]
  );
  return Number(res.rows[0]!.n);
}

class InviteNoLongerValid extends Error {
  constructor() {
    super('invite no longer valid');
  }
}

async function inviterStillMay(
  client: PostgresPoolClient,
  invite: InviteRow,
  inviterMayInvite: (role: PostgresTeamRole) => boolean
): Promise<boolean> {
  if (invite.invited_by === LOCAL_DEV_ACTOR) return true;
  const inviter = await lockMember(client, invite.team_id, invite.invited_by);
  return Boolean(inviter && inviterMayInvite(inviter.role) && rank(invite.role) <= rank(inviter.role));
}

async function revokeInvitesSentBy(client: PostgresPoolClient, teamId: string, inviter: string): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    `
      UPDATE team_invites SET revoked_at = now()
      WHERE team_id = $1 AND invited_by = $2 AND accepted_at IS NULL AND revoked_at IS NULL
      RETURNING id
    `,
    [teamId, inviter]
  );
  return result.rows.map(r => r.id);
}

async function lockTeam(client: PostgresPoolClient, teamId: string): Promise<void> {
  await client.query('SELECT id FROM teams WHERE id = $1 FOR NO KEY UPDATE', [teamId]);
}

async function revokePendingInvites(client: PostgresPoolClient, teamId: string, email: string): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    `
      UPDATE team_invites SET revoked_at = now()
      WHERE team_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL
      RETURNING id
    `,
    [teamId, email]
  );
  return result.rows.map(r => r.id).sort();
}

async function currentRole(client: PostgresPoolClient, actor: MemberActor): Promise<PostgresTeamRole | null> {
  if (!actor.userId) return actor.allows(actor.role) ? actor.role : null;
  const row = await lockMember(client, actor.teamId, actor.userId);
  return row && actor.allows(row.role) ? row.role : null;
}

async function lockMember(client: PostgresPoolClient, teamId: string, userId: string): Promise<MemberRow | null> {
  const result = await client.query<MemberRow>(
    'SELECT * FROM team_members WHERE team_id = $1 AND user_id = $2 FOR UPDATE',
    [teamId, userId]
  );
  return result.rows[0] ?? null;
}

async function ownerCount(client: PostgresPoolClient, teamId: string): Promise<number> {
  const result = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM team_members WHERE team_id = $1 AND role = 'owner'`,
    [teamId]
  );
  return Number(result.rows[0]?.n ?? '0');
}

const LOCAL_DEV_ACTOR = 'local-dev';

function actorName(actor: MemberActor): string {
  return actor.userId ?? LOCAL_DEV_ACTOR;
}

async function audit(
  client: PostgresPoolClient,
  actor: MemberActor,
  action: string,
  resourceType: string,
  resourceId: string,
  details: JsonObject
): Promise<void> {
  await new PostgresAuthRepository(client).createAuditLog({
    teamId: actor.teamId,
    actorId: actorName(actor),
    apiKeyId: actor.apiKeyId,
    action,
    resourceType,
    resourceId,
    details: { ...(actor.requestId ? { requestId: actor.requestId } : {}), ...details },
  });
}

function mapMember(row: MemberRow): PostgresMember {
  return {
    teamId: row.team_id,
    userId: row.user_id,
    role: row.role,
    metadata: toJsonObject(row.metadata),
    createdAtEpoch: toEpoch(row.created_at),
    updatedAtEpoch: toEpoch(row.updated_at),
  };
}

function mapInvite(row: InviteRow): PostgresInvite {
  return {
    id: row.id,
    teamId: row.team_id,
    email: row.email,
    role: row.role,
    invitedBy: row.invited_by,
    expiresAtEpoch: toEpoch(row.expires_at),
    createdAtEpoch: toEpoch(row.created_at),
  };
}
