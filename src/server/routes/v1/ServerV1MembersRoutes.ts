import type { Application, Request, RequestHandler, Response } from 'express';
import { z, type ZodTypeAny } from 'zod';
import type { RouteHandler } from '../../../services/server/Server.js';
import type { PostgresPool } from '../../../storage/postgres/pool.js';
import type { PostgresTeamRole } from '../../../storage/postgres/teams.js';
import { PostgresAuthRepository } from '../../../storage/postgres/auth.js';
import {
  PostgresMembersRepository, type MemberActor, type OwnerHandover, type PostgresInvite, type PostgresMember, type SeatLimitLookup,
} from '../../../storage/postgres/members.js';
import { roleAllows, TEAM_ROLES, type PermissionAction } from '../../auth/permissions.js';
import { mcpConnectCommand, mcpConnectUrl, permissionChain } from './ServerV1PostgresRoutes.js';

export interface ServerV1MembersRoutesOptions {
  pool: PostgresPool;
  authMode?: string;
  allowLocalDevBypass?: boolean;
  /** Set by an extension that sells seats; without it a team has no member limit. */
  seatLimit?: SeatLimitLookup;
  /** Set by an extension where invitations are accepted by signing in and ownership is handed over. */
  membersPolicy?: MembersPolicy;
}

/**
 * Where an invitation is accepted only by the invited address signed in to its account, and ownership only changes
 * by an offer the person accepts. With it, this API hands out no invitation token and takes none, and a role change
 * to owner makes an offer instead.
 */
export interface MembersPolicy {
  /** Where the invited person signs in to accept, said in answers. */
  signInAt: string;
  /**
   * After an invitation is made here: tells the person where to sign in. When it cannot (the email failed, a daily
   * limit, a team rule), the policy takes the invitation back and says why, so no seat is held for someone nobody
   * told. Never throws.
   */
  invited(invite: PostgresInvite): Promise<{ sent: true } | { sent: false; status: number; error: string; message: string }>;
  /** After an ownership offer is made here: tells the person. Never throws. */
  ownerOffered(input: { teamId: string; by: string; to: string }): Promise<void>;
  ownerHandover: OwnerHandover;
}

const RoleSchema = z.enum(TEAM_ROLES);
const DEFAULT_INVITE_DAYS = 7;

const InviteSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  role: RoleSchema.default('member'),
  expiresInDays: z.number().int().min(1).max(30).optional(),
});
const RoleChangeSchema = z.object({ role: RoleSchema });
const AcceptSchema = z.object({ token: z.string().min(1).max(200) });

export class ServerV1MembersRoutes implements RouteHandler {
  private readonly members: PostgresMembersRepository;

  constructor(private readonly options: ServerV1MembersRoutesOptions) {
    this.members = new PostgresMembersRepository(options.pool, options.seatLimit ?? null, options.membersPolicy?.ownerHandover ?? null);
  }

  setupRoutes(app: Application): void {
    const can = permissionChain(this.options);

    app.get('/v1/members', can('member.read'), this.handle(async (req, res) => {
      const actor = this.actor(req, res, 'member.read');
      if (!actor) return;
      const members = await this.members.list(actor.teamId);
      res.status(200).json({ members: members.map(serializeMember) });
    }));

    app.post('/v1/members/invites', can('member.manage'), this.withBody(InviteSchema, async (req, res, body) => {
      const actor = this.actor(req, res, 'member.manage');
      if (!actor) return;
      const days = body.expiresInDays ?? DEFAULT_INVITE_DAYS;
      const result = await this.members.createInvite(actor, {
        email: body.email,
        role: body.role,
        expiresAt: new Date(Date.now() + days * 86_400_000),
      });
      if (result.kind === 'forbidden') return forbidden(res);
      if (result.kind === 'outranked') return outranked(res);
      if (result.kind === 'no_seat') return noSeat(res, result.limit);
      if (result.kind === 'already_member') {
        res.status(409).json({ error: 'Conflict', message: 'That person is already a member of this team' });
        return;
      }
      const invite = {
        id: result.invite.id,
        email: result.invite.email,
        role: result.invite.role,
        expiresAt: new Date(result.invite.expiresAtEpoch).toISOString(),
      };
      const policy = this.options.membersPolicy;
      if (policy) {
        // No token: the person accepts by signing in with the invited address.
        const told = await policy.invited(result.invite);
        if (!told.sent) {
          res.status(told.status).json({ error: told.error, message: told.message });
          return;
        }
        res.status(201).json({ invite, signInAt: policy.signInAt, emailed: true });
        return;
      }
      res.status(201).json({ invite, token: result.token });
    }));

    app.patch('/v1/members/:userId', can('member.manage'), this.withBody(RoleChangeSchema, async (req, res, body) => {
      const actor = this.actor(req, res, 'member.manage');
      if (!actor) return;
      const result = await this.members.changeRole(actor, param(req.params.userId), body.role);
      if (result.kind === 'not_found') return notFound(res);
      if (result.kind === 'forbidden') return forbidden(res);
      if (result.kind === 'outranked') return outranked(res);
      if (result.kind === 'last_owner') return lastOwner(res);
      if (result.kind === 'offer_refused') {
        res.status(409).json({ error: 'Conflict', message: result.message });
        return;
      }
      if (result.kind === 'offered') {
        await this.options.membersPolicy?.ownerOffered({ teamId: actor.teamId, by: actor.userId!, to: result.userId });
        res.status(202).json({
          offered: true, userId: result.userId,
          message: 'Nobody was made an owner. They were offered it, and become an owner when they accept it, signed in to their own account.',
        });
        return;
      }
      res.status(200).json({ member: serializeMember(result.member), previousRole: result.previousRole });
    }));

    app.delete('/v1/members/:userId', can('member.manage'), this.handle(async (req, res) => {
      const actor = this.actor(req, res, 'member.manage');
      if (!actor) return;
      const result = await this.members.remove(actor, param(req.params.userId));
      if (result.kind === 'not_found') return notFound(res);
      if (result.kind === 'forbidden') return forbidden(res);
      if (result.kind === 'outranked') return outranked(res);
      if (result.kind === 'last_owner') return lastOwner(res);
      res.status(200).json({ removed: true, userId: result.userId, revokedKeyIds: result.revokedKeyIds });
    }));

    app.get('/v1/keys', can('key.read'), this.handle(async (req, res) => {
      const actor = this.actor(req, res, 'key.read');
      if (!actor) return;
      const keys = await new PostgresAuthRepository(this.options.pool).listApiKeysForTeam(actor.teamId);
      res.status(200).json({
        keys: keys.map(key => ({
          id: key.id,
          member: key.actorId,
          projectId: key.projectId,
          scopes: key.scopes,
          status: key.revokedAtEpoch ? 'revoked' : key.expiresAtEpoch && key.expiresAtEpoch <= Date.now() ? 'expired' : 'active',
          lastUsedAt: iso(key.lastUsedAtEpoch),
          expiresAt: iso(key.expiresAtEpoch),
          createdAt: iso(key.createdAtEpoch),
        })),
      });
    }));

    app.delete('/v1/keys/:id', can('key.revoke'), this.handle(async (req, res) => {
      const actor = this.actor(req, res, 'key.revoke');
      if (!actor) return;
      const result = await this.members.revokeKey(actor, param(req.params.id));
      if (result.kind === 'not_found') return notFound(res);
      if (result.kind === 'forbidden') return forbidden(res);
      if (result.kind === 'outranked') return outranked(res);
      res.status(200).json({ revoked: true, id: result.id });
    }));

    app.post('/v1/invites/accept', this.withBody(AcceptSchema, async (req, res, body) => {
      const policy = this.options.membersPolicy;
      if (policy) {
        // A token never grants membership here, an old one included; the token is not even looked up.
        res.status(410).json({
          error: 'SignInToAccept',
          message: `Invitations are accepted by the invited person, signed in with the invited address at ${policy.signInAt}.`,
        });
        return;
      }
      const mcpUrl = mcpConnectUrl(req);
      if (mcpUrl === null) {
        res.status(400).json({
          error: 'InvalidHost',
          message: 'The Host header is not a usable hostname. Set MEMINDEX_PUBLIC_URL or send a valid Host header.',
        });
        return;
      }
      const result = await this.members.acceptInvite(body.token, role => roleAllows(role, 'member.manage'));
      if (result.kind === 'invalid') {
        res.status(404).json({ error: 'NotFound', message: 'This invite is not valid. It may have expired or already been used.' });
        return;
      }
      if (result.kind === 'no_seat') {
        res.status(409).json({
          error: 'SeatLimit',
          message: 'This team has no free seat. Ask a team admin to add a seat, then accept again.',
        });
        return;
      }
      if (result.kind === 'already_member') {
        res.status(409).json({ error: 'Conflict', message: 'You are already a member of this team' });
        return;
      }
      res.status(201).json({
        member: serializeMember(result.member),
        keyId: result.apiKeyId,
        apiKey: result.apiKey,
        mcpUrl,
        connectCommand: mcpConnectCommand(mcpUrl, result.apiKey),
      });
    }));
  }

  private actor(req: Request, res: Response, action: PermissionAction): MemberActor | null {
    const ctx = req.authContext;
    if (!ctx?.teamId) {
      res.status(403).json({ error: 'Forbidden', message: 'API key is not bound to a team' });
      return null;
    }
    return {
      teamId: ctx.teamId,
      userId: ctx.userId,
      role: (ctx.role ?? 'owner') as PostgresTeamRole,
      apiKeyId: ctx.apiKeyId,
      requestId: req.requestId ?? null,
      allows: role => roleAllows(role, action),
    };
  }

  private withBody<S extends ZodTypeAny>(
    schema: S,
    fn: (req: Request, res: Response, body: z.infer<S>) => Promise<void>,
  ): RequestHandler {
    return this.handle(async (req, res) => {
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'ValidationError', issues: parsed.error.issues });
        return;
      }
      await fn(req, res, parsed.data);
    });
  }

  private handle(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
    return (req, res, next) => {
      Promise.resolve(fn(req, res)).catch(next);
    };
  }
}

function serializeMember(member: PostgresMember) {
  return {
    userId: member.userId,
    role: member.role,
    joinedAt: new Date(member.createdAtEpoch).toISOString(),
    updatedAt: new Date(member.updatedAtEpoch).toISOString(),
  };
}

function param(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function iso(epoch: number | null): string | null {
  return epoch === null ? null : new Date(epoch).toISOString();
}

function notFound(res: Response): void {
  res.status(404).json({ error: 'NotFound', message: 'Not found' });
}

function forbidden(res: Response): void {
  res.status(403).json({ error: 'Forbidden', message: 'Your role does not allow this action' });
}

function outranked(res: Response): void {
  res.status(403).json({ error: 'Forbidden', message: 'You can only grant or change roles up to your own' });
}

function noSeat(res: Response, limit: number): void {
  res.status(409).json({
    error: 'SeatLimit',
    message: `All ${limit} ${limit === 1 ? 'seat' : 'seats'} on this team ${limit === 1 ? 'is' : 'are'} taken. Add a seat to your subscription, then invite again.`,
    seats: limit,
  });
}

function lastOwner(res: Response): void {
  res.status(409).json({ error: 'Conflict', message: 'A team must keep at least one owner' });
}
