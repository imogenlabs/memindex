import type { JsonObject, PostgresQueryable } from './utils.js';
import { assertProjectOwnership, newId, queryOne, toDate, toEpoch, toJsonArray, toJsonObject } from './utils.js';

export interface PostgresApiKey {
  id: string;
  keyHash: string;
  keyPrefix?: string | null;
  teamId: string | null;
  projectId: string | null;
  actorId: string;
  scopes: unknown[];
  revokedAtEpoch: number | null;
  expiresAtEpoch: number | null;
  createdAtEpoch: number;
  updatedAtEpoch: number;
}

export interface PostgresAuditLog {
  id: string;
  teamId: string | null;
  projectId: string | null;
  actorId: string | null;
  apiKeyId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  details: JsonObject;
  createdAtEpoch: number;
}

interface ApiKeyRow {
  id: string;
  key_hash: string;
  key_prefix?: string | null;
  team_id: string | null;
  project_id: string | null;
  actor_id: string;
  scopes: unknown;
  revoked_at: Date | null;
  expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface AuditLogRow {
  id: string;
  team_id: string | null;
  project_id: string | null;
  actor_id: string | null;
  api_key_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  details: unknown;
  created_at: Date;
}

export class PostgresAuthRepository {
  constructor(private client: PostgresQueryable) {}

  async createApiKey(input: {
    id?: string;
    keyHash: string;
    teamId?: string | null;
    projectId?: string | null;
    actorId: string;
    scopes?: unknown[];
    expiresAt?: Date | null;
  }): Promise<PostgresApiKey> {
    if (input.projectId && input.teamId) {
      await assertProjectOwnership(this.client, input.projectId, input.teamId);
    }
    if (input.teamId) {
      await assertTeamMember(this.client, input.teamId, input.actorId);
    }
    const id = input.id ?? newId();
    const row = await queryOne<ApiKeyRow>(
      this.client,
      `
        INSERT INTO api_keys (id, key_hash, team_id, project_id, actor_id, scopes, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
        RETURNING *
      `,
      [
        id,
        input.keyHash,
        input.teamId ?? null,
        input.projectId ?? null,
        input.actorId,
        JSON.stringify(input.scopes ?? []),
        input.expiresAt ?? null
      ]
    );
    return mapApiKeyRow(row!);
  }

  /** Insert a salted key without changing the existing ready-hash API. */
  async createApiKeyWithPrefix(
    input: Parameters<PostgresAuthRepository['createApiKey']>[0] & { keyPrefix: string },
  ): Promise<PostgresApiKey> {
    if (input.projectId && input.teamId) {
      await assertProjectOwnership(this.client, input.projectId, input.teamId);
    }
    if (input.teamId) {
      await assertTeamMember(this.client, input.teamId, input.actorId);
    }
    const row = await queryOne<ApiKeyRow>(
      this.client,
      `INSERT INTO api_keys (id, key_hash, key_prefix, team_id, project_id, actor_id, scopes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) RETURNING *`,
      [input.id ?? newId(), input.keyHash, input.keyPrefix, input.teamId ?? null,
        input.projectId ?? null, input.actorId, JSON.stringify(input.scopes ?? []), input.expiresAt ?? null],
    );
    return mapApiKeyRow(row!);
  }

  /** Bound crypto work and exclude dead keys before deriving candidates. */
  async listApiKeysByPrefix(prefix: string): Promise<PostgresApiKey[]> {
    const result = await this.client.query<ApiKeyRow>(
      `SELECT * FROM api_keys WHERE key_prefix = $1
         AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
         AND key_hash LIKE 'scrypt$%'
       ORDER BY id LIMIT 8`,
      [prefix],
    );
    return result.rows.map(mapApiKeyRow);
  }

  async createAuditLog(input: {
    id?: string;
    teamId?: string | null;
    projectId?: string | null;
    actorId?: string | null;
    apiKeyId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    details?: JsonObject;
  }): Promise<PostgresAuditLog> {
    if (input.projectId && input.teamId) {
      await assertProjectOwnership(this.client, input.projectId, input.teamId);
    }
    const id = input.id ?? newId();
    const row = await queryOne<AuditLogRow>(
      this.client,
      `
        INSERT INTO audit_log (
          id, team_id, project_id, actor_id, api_key_id, action,
          resource_type, resource_id, details
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
        RETURNING *
      `,
      [
        id,
        input.teamId ?? null,
        input.projectId ?? null,
        input.actorId ?? null,
        input.apiKeyId ?? null,
        input.action,
        input.resourceType,
        input.resourceId ?? null,
        JSON.stringify(input.details ?? {})
      ]
    );
    return mapAuditLogRow(row!);
  }

  async listApiKeysForTeam(teamId: string): Promise<Array<Omit<PostgresApiKey, 'keyHash'> & { lastUsedAtEpoch: number | null }>> {
    const result = await this.client.query<ApiKeyRow & { last_used_at: Date | null }>(
      'SELECT * FROM api_keys WHERE team_id = $1 ORDER BY created_at DESC, id',
      [teamId]
    );
    return result.rows.map(row => {
      const { keyHash: _hash, ...rest } = mapApiKeyRow(row);
      return { ...rest, lastUsedAtEpoch: toDate(row.last_used_at)?.getTime() ?? null };
    });
  }

  async getApiKeyByHash(keyHash: string): Promise<PostgresApiKey | null> {
    const row = await queryOne<ApiKeyRow>(this.client, 'SELECT * FROM api_keys WHERE key_hash = $1', [keyHash]);
    return row ? mapApiKeyRow(row) : null;
  }
}

async function assertTeamMember(client: PostgresQueryable, teamId: string, userId: string): Promise<void> {
  const row = await queryOne<{ user_id: string }>(
    client,
    'SELECT user_id FROM team_members WHERE team_id = $1 AND user_id = $2 FOR SHARE',
    [teamId, userId]
  );
  if (!row) {
    throw new Error('actor_id must be a member of team_id');
  }
}

function mapApiKeyRow(row: ApiKeyRow): PostgresApiKey {
  return {
    id: row.id,
    keyHash: row.key_hash,
    keyPrefix: row.key_prefix ?? null,
    teamId: row.team_id,
    projectId: row.project_id,
    actorId: row.actor_id,
    scopes: toJsonArray(row.scopes),
    revokedAtEpoch: toDate(row.revoked_at)?.getTime() ?? null,
    expiresAtEpoch: toDate(row.expires_at)?.getTime() ?? null,
    createdAtEpoch: toEpoch(row.created_at),
    updatedAtEpoch: toEpoch(row.updated_at)
  };
}

function mapAuditLogRow(row: AuditLogRow): PostgresAuditLog {
  return {
    id: row.id,
    teamId: row.team_id,
    projectId: row.project_id,
    actorId: row.actor_id,
    apiKeyId: row.api_key_id,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    details: toJsonObject(row.details),
    createdAtEpoch: toEpoch(row.created_at)
  };
}
