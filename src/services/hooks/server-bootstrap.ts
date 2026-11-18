import { randomBytes } from 'crypto';
import { apiKeyPrefix, hashApiKey as hashApiKeyStorage, hashApiKeyAsync } from '../../server/auth/api-key-hash.js';
import { ensureApiKeySchema } from '../../storage/postgres/schema.js';
import { logger } from '../../utils/logger.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { createPostgresPool, type PostgresPool } from '../../storage/postgres/pool.js';
import { parsePostgresConfig } from '../../storage/postgres/config.js';
import { PostgresAuthRepository } from '../../storage/postgres/auth.js';
import { PostgresProjectsRepository } from '../../storage/postgres/projects.js';
import { PostgresTeamsRepository } from '../../storage/postgres/teams.js';

const LOCAL_HOOK_TEAM_NAME = 'local-hook-team';
const LOCAL_HOOK_PROJECT_NAME = 'local-hook-project';
const LOCAL_HOOK_ACTOR_ID = 'system:local-hook-bootstrap';

export const HOOK_API_KEY_SCOPES: readonly string[] = Object.freeze([
  'memories:read',
  'memories:write',
]);

export interface BootstrapResult {
  rawKey: string;
  apiKeyId: string;
  teamId: string;
  projectId: string;
}

export interface BootstrapDependencies {
  pool?: PostgresPool;
  closePool?: boolean;
}

export async function bootstrapServerApiKey(
  deps: BootstrapDependencies = {},
): Promise<BootstrapResult> {
  const closePool = deps.closePool ?? deps.pool === undefined;
  const pool = deps.pool ?? buildPoolFromEnv();

  try {
    await ensureApiKeySchema(pool);
    const teamId = await findOrCreateTeam(pool);
    const projectId = await findOrCreateProject(pool, teamId);

    const rawKey = createRawApiKey();
    const keyHash = await hashApiKeyAsync(rawKey);

    await new PostgresTeamsRepository(pool).ensureMember({ teamId, userId: LOCAL_HOOK_ACTOR_ID, role: 'owner' });
    const repo = new PostgresAuthRepository(pool);
    const created = await repo.createApiKeyWithPrefix({
      keyHash,
      keyPrefix: apiKeyPrefix(rawKey),
      teamId,
      projectId,
      actorId: LOCAL_HOOK_ACTOR_ID,
      scopes: [...HOOK_API_KEY_SCOPES],
    });
    await repo.createAuditLog({
      teamId,
      projectId,
      actorId: LOCAL_HOOK_ACTOR_ID,
      apiKeyId: created.id,
      action: 'api_key.create',
      resourceType: 'api_key',
      resourceId: created.id,
      details: { source: 'server-bootstrap' },
    });

    return {
      rawKey,
      apiKeyId: created.id,
      teamId,
      projectId,
    };
  } finally {
    if (closePool) {
      await pool.end().catch(() => undefined);
    }
  }
}

export async function revokeServerApiKey(
  apiKeyId: string,
  pool?: PostgresPool,
): Promise<void> {
  const closePool = pool === undefined;
  const activePool = pool ?? buildPoolFromEnv();
  try {
    await activePool.query(
      `UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
      [apiKeyId],
    );
  } finally {
    if (closePool) {
      await activePool.end().catch(() => undefined);
    }
  }
}

export interface RotateOptions {
  previousApiKeyId?: string | null;
  pool?: PostgresPool;
  beforeRevoke?: (result: BootstrapResult) => void | Promise<void>;
}

export async function rotateServerApiKey(options: RotateOptions = {}): Promise<BootstrapResult> {
  const closePool = options.pool === undefined;
  const pool = options.pool ?? buildPoolFromEnv();
  try {
    const result = await bootstrapServerApiKey({ pool, closePool: false });
    let beforeRevokeCompleted = options.beforeRevoke === undefined;
    try {
      if (options.beforeRevoke) {
        await options.beforeRevoke(result);
        beforeRevokeCompleted = true;
      }
      if (options.previousApiKeyId) {
        await pool.query(
          `UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
          [options.previousApiKeyId],
        );
      }
    } catch (error) {
      if (!beforeRevokeCompleted) {
        await revokeServerApiKey(result.apiKeyId, pool).catch(() => undefined);
      }
      throw error;
    }
    return result;
  } finally {
    if (closePool) {
      await pool.end().catch(() => undefined);
    }
  }
}

export function persistServerSettings(
  settingsPath: string,
  values: { apiKey: string; projectId: string; serverBaseUrl?: string; previousApiKeyId?: string | null },
): boolean {
  const updates: Record<string, unknown> = {
    MEMINDEX_SERVER_API_KEY: values.apiKey,
    MEMINDEX_SERVER_PROJECT_ID: values.projectId,
  };
  if (values.serverBaseUrl) updates.MEMINDEX_SERVER_URL = values.serverBaseUrl;
  if (values.previousApiKeyId) updates.MEMINDEX_SERVER_PREVIOUS_API_KEY_ID = values.previousApiKeyId;
  const result = updateSettingsDocument(settingsPath, updates, {}, target => {
    if (!values.previousApiKeyId) delete target.MEMINDEX_SERVER_PREVIOUS_API_KEY_ID;
  });
  if (result.status === 'refused') {
    logger.warn('HOOK', 'Could not persist server settings; leaving existing credentials unchanged.', { settingsPath }, result.error instanceof Error ? result.error : undefined);
    return false;
  }
  return true;
}

export interface ServerKeyRotationState {
  pendingRevocationKeyId: string | null;
  currentApiKey: string | null;
  currentProjectId: string | null;
}

export function readServerKeyRotationState(flat: Record<string, unknown> | null | undefined): ServerKeyRotationState {
  const nonEmpty = (value: unknown): string | null =>
    typeof value === 'string' && value.length > 0 ? value : null;
  return {
    pendingRevocationKeyId: nonEmpty(flat?.MEMINDEX_SERVER_PREVIOUS_API_KEY_ID),
    currentApiKey: nonEmpty(flat?.MEMINDEX_SERVER_API_KEY ?? flat?.MEMINDEX_SERVER_BETA_API_KEY),
    currentProjectId: nonEmpty(flat?.MEMINDEX_SERVER_PROJECT_ID ?? flat?.MEMINDEX_SERVER_BETA_PROJECT_ID),
  };
}

export function createRawApiKey(): string {
  return `mi_${randomBytes(32).toString('base64url')}`;
}

export function hashApiKey(rawKey: string): string {
  return hashApiKeyStorage(rawKey);
}

async function findOrCreateTeam(pool: PostgresPool): Promise<string> {
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM teams WHERE name = $1 LIMIT 1`,
    [LOCAL_HOOK_TEAM_NAME],
  );
  if (existing.rows[0]) {
    return existing.rows[0].id;
  }
  const repo = new PostgresTeamsRepository(pool);
  const team = await repo.create({ name: LOCAL_HOOK_TEAM_NAME, metadata: { source: 'local-hook-bootstrap' } });
  return team.id;
}

async function findOrCreateProject(pool: PostgresPool, teamId: string): Promise<string> {
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM projects WHERE team_id = $1 AND name = $2 LIMIT 1`,
    [teamId, LOCAL_HOOK_PROJECT_NAME],
  );
  if (existing.rows[0]) {
    return existing.rows[0].id;
  }
  const repo = new PostgresProjectsRepository(pool);
  const project = await repo.create({
    teamId,
    name: LOCAL_HOOK_PROJECT_NAME,
    metadata: { source: 'local-hook-bootstrap' },
  });
  return project.id;
}

function buildPoolFromEnv(): PostgresPool {
  const config = parsePostgresConfig({ requireDatabaseUrl: true });
  if (!config) {
    throw new Error(
      'Cannot bootstrap server API key: MEMINDEX_SERVER_DATABASE_URL is not set.',
    );
  }
  return createPostgresPool(config);
}
