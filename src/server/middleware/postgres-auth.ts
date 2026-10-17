// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import type { AuthContext } from './auth.js';
import {
  checkPermission,
  isTeamRole,
  PERMISSIONS,
  type PermissionAction,
  type TeamRole,
} from '../auth/permissions.js';
import {
  hasForwardedClientHeaders,
  hasLoopbackHostHeader,
  isLocalhost,
  parseBearerToken,
} from './request-auth-helpers.js';
import { logger } from '../../utils/logger.js';

// Postgres-backed auth middleware for the server-beta runtime.
//
// Mirrors src/server/middleware/auth.ts but reads API keys from the Postgres
// `api_keys` table instead of bun:sqlite. Phase 4 routes use this so the
// runtime depends only on the Postgres pool and Postgres-backed repositories.
//
// teamId / projectId on req.authContext come straight from the Postgres
// api_keys row. Routes use those to scope every read and write.

export interface PostgresRequireAuthOptions {
  requiredScopes?: string[];
  authMode?: string;
  allowLocalDevBypass?: boolean;
  // Local-dev fallback team for unauthenticated loopback requests. This is
  // only used when authMode === 'local-dev' AND allowLocalDevBypass is true
  // AND the request is on loopback. It must NEVER be used to scope a real
  // production request.
  localDevTeamId?: string | null;
}

// Module-private on purpose: a route authenticates through
// requirePostgresPermission, which also consults the permission table. A
// route wired to bare key auth would skip every role check, and the route
// census could not see it.
function requirePostgresServerAuth(
  pool: PostgresPool,
  options: PostgresRequireAuthOptions = {},
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await authenticatePostgresRequest(pool, options, req, res, next);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('HTTP', 'postgres auth middleware failed', { path: req.path }, err);
      next(error);
    }
  };
}

async function authenticatePostgresRequest(
  pool: PostgresPool,
  options: PostgresRequireAuthOptions,
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authMode = options.authMode ?? process.env.MEMINDEX_AUTH_MODE ?? 'api-key';
  const authorization = req.header('authorization') ?? '';
  const xApiKey = req.header('x-api-key')?.trim() ?? '';
  // Bearer is canonical; raw X-Api-Key is a fallback so clients using
  // @better-auth/api-key defaults (e.g. the worker bundle shipped from the
  // Windows-canary line) authenticate without a per-client custom config.
  const rawKey = parseBearerToken(authorization) || xApiKey || null;

  const allowLocalDevBypass = options.allowLocalDevBypass
    ?? process.env.MEMINDEX_ALLOW_LOCAL_DEV_BYPASS === '1';
  if (
    !rawKey
    && authMode === 'local-dev'
    && allowLocalDevBypass
    && isLocalhost(req)
    && hasLoopbackHostHeader(req)
    && !hasForwardedClientHeaders(req)
  ) {
    const ctx: AuthContext = {
      userId: null,
      organizationId: null,
      teamId: options.localDevTeamId ?? null,
      projectId: null,
      scopes: ['local-dev'],
      apiKeyId: null,
      mode: 'local-dev',
      // The single-user loopback operator: the whole install is theirs.
      role: 'owner',
    };
    req.authContext = ctx;
    next();
    return;
  }

  if (!rawKey) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing API key (Authorization: Bearer <key> or X-Api-Key: <key>)',
    });
    return;
  }

  const verified = await verifyPostgresApiKey(pool, rawKey, options.requiredScopes ?? []);
  if (!verified) {
    res.status(403).json({ error: 'Forbidden', message: 'Invalid API key or insufficient scope' });
    return;
  }

  const ctx: AuthContext = {
    userId: verified.actorId,
    organizationId: null,
    teamId: verified.teamId,
    projectId: verified.projectId,
    scopes: verified.scopes,
    apiKeyId: verified.apiKeyId,
    mode: 'api-key',
    role: verified.role,
  };
  req.authContext = ctx;
  next();
}

interface VerifiedPostgresApiKey {
  apiKeyId: string;
  teamId: string;
  projectId: string | null;
  /** The member the key belongs to (team_members.user_id). */
  actorId: string;
  /** That member's role, read now: a change applies to the next request. */
  role: TeamRole;
  scopes: string[];
}

export async function verifyPostgresApiKey(
  pool: PostgresPool,
  rawKey: string,
  requiredScopes: string[],
): Promise<VerifiedPostgresApiKey | null> {
  const keyHash = createHash('sha256').update(rawKey).digest('hex');
  // AMEM-63: a key works only while its actor is a member of the key's team.
  // The INNER JOIN is the rule: no member row (removed, never added, or a key
  // with no team) means no row here, so the key is refused like a bad one.
  const result = await pool.query(
    `
      SELECT k.id, k.team_id, k.project_id, k.actor_id, k.scopes, k.revoked_at, k.expires_at,
             m.role
      FROM api_keys k
      INNER JOIN team_members m ON m.team_id = k.team_id AND m.user_id = k.actor_id
      WHERE k.key_hash = $1
    `,
    [keyHash],
  );
  const row = result.rows[0] as {
    id: string;
    team_id: string;
    project_id: string | null;
    actor_id: string;
    scopes: unknown;
    revoked_at: Date | null;
    expires_at: Date | null;
    role: string;
  } | undefined;
  if (!row) {
    return null;
  }
  if (row.revoked_at) {
    return null;
  }
  if (row.expires_at && row.expires_at.getTime() <= Date.now()) {
    return null;
  }
  if (!isTeamRole(row.role)) {
    return null;
  }
  const scopes = normalizeScopes(row.scopes);
  if (!hasRequiredScopes(scopes, requiredScopes)) {
    return null;
  }
  recordKeyUse(pool, row.id);
  return {
    apiKeyId: row.id,
    teamId: row.team_id,
    projectId: row.project_id,
    actorId: row.actor_id,
    role: row.role,
    scopes,
  };
}

function normalizeScopes(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function hasRequiredScopes(grantedScopes: string[], requiredScopes: string[]): boolean {
  if (requiredScopes.length === 0 || grantedScopes.includes('*')) {
    return true;
  }
  return requiredScopes.every(scope => grantedScopes.includes(scope));
}

// Stamps last_used_at at most once a minute per key, so a busy key costs one
// write a minute, not one per request. Never blocks or fails the request.
function recordKeyUse(pool: PostgresPool, apiKeyId: string): void {
  Promise.resolve().then(() => pool.query(
    `UPDATE api_keys SET last_used_at = now()
     WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
    [apiKeyId],
  )).catch(error => {
    logger.debug('HTTP', 'could not record API key use', { apiKeyId }, error);
  });
}

// AMEM-63: the guard every authenticated route uses. It authenticates the key
// (with the action's scope class), then asks the permission table whether the
// key's member role allows the action. The returned handler is tagged with the
// action so the route census can read, from the live router, what each route
// requires (see Server.listRoutes and tests/server/tenant-isolation.test.ts).
export type PermissionGuard = RequestHandler & { permission: PermissionAction };

export function requirePostgresPermission(
  pool: PostgresPool,
  action: PermissionAction,
  options: Omit<PostgresRequireAuthOptions, 'requiredScopes'> = {},
): PermissionGuard {
  const authenticate = requirePostgresServerAuth(pool, {
    ...options,
    requiredScopes: [PERMISSIONS[action].scope],
  });
  const guard: RequestHandler = (req, res, next) => {
    authenticate(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      const ctx = req.authContext;
      if (ctx?.mode === 'local-dev') {
        next();
        return;
      }
      const denial = checkPermission({
        role: ctx?.role ?? null,
        scopes: ctx?.scopes ?? [],
        projectId: ctx?.projectId ?? null,
        action,
      });
      if (denial === 'team-key-only') {
        res.status(403).json({ error: 'Forbidden', message: 'This needs a team-wide API key, not one limited to a project' });
        return;
      }
      if (denial) {
        res.status(403).json({ error: 'Forbidden', message: 'Your role does not allow this action' });
        return;
      }
      next();
    });
  };
  return Object.assign(guard, { permission: action });
}
