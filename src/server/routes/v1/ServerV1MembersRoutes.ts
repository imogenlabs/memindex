// SPDX-License-Identifier: Apache-2.0
//
// AMEM-63: team members and keys.
//
//   GET    /v1/members              list the team's members           member.read
//   POST   /v1/members/invites      invite someone, returns a token    member.manage
//   PATCH  /v1/members/:userId      change a member's role             member.manage
//   DELETE /v1/members/:userId      remove a member, revoke their keys member.manage
//   GET    /v1/keys                 list the team's keys (no secrets)  key.read
//   DELETE /v1/keys/:id             revoke one key                     key.revoke
//   POST   /v1/invites/accept       redeem an invite token (no API key: the token is the credential)
//
// The team is always the one the caller's key belongs to; no route reads a
// team id from the URL or body, so another team's ids simply are not found.

import type { Application, Request, RequestHandler, Response } from 'express';
import { z, type ZodTypeAny } from 'zod';
import type { RouteHandler } from '../../../services/server/Server.js';
import type { PostgresPool } from '../../../storage/postgres/pool.js';
import { PostgresAuthRepository } from '../../../storage/postgres/auth.js';
import { PostgresMembersRepository, type MemberActor, type PostgresMember } from '../../../storage/postgres/members.js';
import { roleAllows, TEAM_ROLES, type PermissionAction } from '../../auth/permissions.js';
import { mcpConnectCommand, mcpConnectUrl, permissionChain } from './ServerV1PostgresRoutes.js';

export interface ServerV1MembersRoutesOptions {
  pool: PostgresPool;
  authMode?: string;
  allowLocalDevBypass?: boolean;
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
    this.members = new PostgresMembersRepository(options.pool);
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
      if (result.kind === 'already_member') {
        res.status(409).json({ error: 'Conflict', message: 'That person is already a member of this team' });
        return;
      }
      res.status(201).json({
        invite: {
          id: result.invite.id,
          email: result.invite.email,
          role: result.invite.role,
          expiresAt: new Date(result.invite.expiresAtEpoch).toISOString(),
        },
        token: result.token, // shown ONCE; the invitee redeems it at POST /v1/invites/accept
      });
    }));

    app.patch('/v1/members/:userId', can('member.manage'), this.withBody(RoleChangeSchema, async (req, res, body) => {
      const actor = this.actor(req, res, 'member.manage');
      if (!actor) return;
      const result = await this.members.changeRole(actor, param(req.params.userId), body.role);
      if (result.kind === 'not_found') return notFound(res);
      if (result.kind === 'forbidden') return forbidden(res);
      if (result.kind === 'outranked') return outranked(res);
      if (result.kind === 'last_owner') return lastOwner(res);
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

    // No API key: the invitee has none yet. The token is single use, expires,
    // and only its hash is stored. Every failure answers the same, so a probe
    // learns nothing about which tokens exist.
    app.post('/v1/invites/accept', this.withBody(AcceptSchema, async (req, res, body) => {
      const result = await this.members.acceptInvite(body.token, role => roleAllows(role, 'member.manage'));
      if (result.kind === 'invalid') {
        res.status(404).json({ error: 'NotFound', message: 'This invite is not valid. It may have expired or already been used.' });
        return;
      }
      if (result.kind === 'already_member') {
        res.status(409).json({ error: 'Conflict', message: 'You are already a member of this team' });
        return;
      }
      const mcpUrl = mcpConnectUrl(req);
      res.status(201).json({
        member: serializeMember(result.member),
        keyId: result.apiKeyId,
        apiKey: result.apiKey, // shown ONCE; store it now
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
      // The local-dev loopback operator is the install's owner.
      role: ctx.role ?? 'owner',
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

function lastOwner(res: Response): void {
  res.status(409).json({ error: 'Conflict', message: 'A team must keep at least one owner' });
}
