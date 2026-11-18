// Snapshot of the middleware before the salted-key port; only import paths adapted.
import { createHash } from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { PostgresPool } from '../../../src/storage/postgres/pool.js';
import type { PostgresTeamRole } from '../../../src/storage/postgres/teams.js';
import type { AuthContext } from '../../../src/server/middleware/auth.js';
import {
  checkPermission,
  isTeamRole,
  PERMISSIONS,
  READ_SCOPE,
  WRITE_SCOPE,
  type PermissionAction,
  type PermissionRule,
  type TeamRole,
} from '../../../src/server/auth/permissions.js';
import {
  hasForwardedClientHeaders,
  hasLoopbackHostHeader,
  isLocalhost,
  parseBearerToken,
} from '../../../src/server/middleware/request-auth-helpers.js';
import { logger } from '../../../src/utils/logger.js';

/** Ids of the access-token rows sign-in (OAuth) issues; they live in api_keys beside real keys. */
export const OAUTH_ACCESS_KEY_PREFIX = 'oauth-';

export interface PostgresRequireAuthOptions {
  requiredScopes?: string[];
  /**
   * The URL of the protected-resource metadata. When it returns one, a missing
   * or unusable credential gets 401 with a WWW-Authenticate challenge naming it,
   * so an OAuth client knows where to sign in. A key that is good but lacks the
   * scope still gets 403.
   */
  bearerChallenge?: (req: Request) => string | null;
  authMode?: string;
  allowLocalDevBypass?: boolean;
  localDevTeamId?: string | null;
}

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
      role: 'owner',
    };
    req.authContext = ctx;
    next();
    return;
  }

  const metadataUrl = options.bearerChallenge?.(req) ?? null;

  if (!rawKey) {
    if (metadataUrl) res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${metadataUrl}"`);
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing API key (Authorization: Bearer <key> or X-Api-Key: <key>)',
    });
    return;
  }

  const verified = await verifyPostgresApiKey(pool, rawKey, options.requiredScopes ?? []);
  if (!verified) {
    if (metadataUrl && !(await verifyPostgresApiKey(pool, rawKey, []))) {
      res.setHeader('WWW-Authenticate', `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`);
      res.status(401).json({ error: 'Unauthorized', message: 'This credential is invalid, expired or revoked. Sign in again.' });
      return;
    }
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
  actorId: string;
  role: TeamRole;
  scopes: string[];
}

export async function verifyPostgresApiKey(
  pool: PostgresPool,
  rawKey: string,
  requiredScopes: string[],
): Promise<VerifiedPostgresApiKey | null> {
  const keyHash = createHash('sha256').update(rawKey).digest('hex');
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

function recordKeyUse(pool: PostgresPool, apiKeyId: string): void {
  Promise.resolve().then(() => pool.query(
    `UPDATE api_keys SET last_used_at = now()
     WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
    [apiKeyId],
  )).catch(error => {
    logger.debug('HTTP', 'could not record API key use', { apiKeyId }, error);
  });
}

export type PermissionGuard = RequestHandler & { permission: PermissionAction };

export function requirePostgresPermission(
  pool: PostgresPool,
  action: PermissionAction,
  options: Omit<PostgresRequireAuthOptions, 'requiredScopes'> = {},
): PermissionGuard {
  const authenticate = requirePostgresServerAuth(pool, {
    ...options,
    requiredScopes: action === 'key.create' ? [READ_SCOPE, WRITE_SCOPE] : [PERMISSIONS[action].scope],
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
      if ((PERMISSIONS[action] as PermissionRule).teamKeyOnly === true && ctx?.apiKeyId?.startsWith(OAUTH_ACCESS_KEY_PREFIX)) {
        res.status(403).json({ error: 'Forbidden', message: 'A signed-in app can read memory only; it cannot manage keys, members or the account' });
        return;
      }
      const denial = checkPermission({
        role: (ctx?.role ?? null) as PostgresTeamRole | null,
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
