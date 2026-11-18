import { randomBytes } from 'crypto';
import {
  apiKeyPrefix, hashApiKey as hashServerApiKey, hashApiKeyAsync,
  hashApiKeyLegacySha256 as hashServerApiKeyLegacySha256, isSaltedHash,
  verifyRawKeyAgainstStoredHash, verifyRawKeyAgainstStoredHashAsync,
} from './api-key-hash.js';
export { hashServerApiKey, hashServerApiKeyLegacySha256, verifyRawKeyAgainstStoredHash };
import { Database } from 'bun:sqlite';
import { AuthRepository, ensureServerStorageSchema } from '../../storage/sqlite/index.js';
import type { ApiKey } from '../../core/schemas/auth.js';

export interface CreatedServerApiKey {
  rawKey: string;
  record: ApiKey;
}

export interface VerifiedServerApiKey {
  record: ApiKey;
  teamId: string | null;
  projectId: string | null;
  scopes: string[];
}

export interface CreateServerApiKeyInput {
  name: string;
  teamId?: string | null;
  projectId?: string | null;
  scopes?: string[];
  expiresAtEpoch?: number | null;
  metadata?: Record<string, unknown>;
}

export const DEFAULT_LOCAL_API_KEY_SCOPES: readonly string[] = Object.freeze([
  'memories:read',
  'memories:write',
]);

export function upgradeLegacyKeyHashIfNeeded(
  db: Database,
  record: ApiKey,
  rawKey: string,
): void {
  if (isSaltedHash(record.keyHash)) {
    return;
  }
  ensureServerStorageSchema(db);
  new AuthRepository(db).updateApiKeyHash(record.id, hashServerApiKey(rawKey));
}

export function migrateServerApiKeyScopes(
  db: Database,
  id: string,
  scopes: string[] = [...DEFAULT_LOCAL_API_KEY_SCOPES],
): ApiKey | null {
  ensureServerStorageSchema(db);
  return new AuthRepository(db).updateApiKeyScopes(id, scopes);
}

export function createRawServerApiKey(): string {
  return `mi_${randomBytes(32).toString('base64url')}`;
}

export function createServerApiKey(db: Database, input: CreateServerApiKeyInput): CreatedServerApiKey {
  ensureServerStorageSchema(db);
  const rawKey = createRawServerApiKey();
  const repo = new AuthRepository(db);
  const record = repo.createApiKey({
    name: input.name,
    teamId: input.teamId ?? null,
    projectId: input.projectId ?? null,
    keyHash: hashServerApiKey(rawKey),
    prefix: rawKey.slice(0, 10),
    scopes: input.scopes ?? [...DEFAULT_LOCAL_API_KEY_SCOPES],
    expiresAtEpoch: input.expiresAtEpoch ?? null,
    metadata: input.metadata ?? {},
  });

  repo.createAuditLog({
    teamId: record.teamId,
    projectId: record.projectId,
    actorType: 'system',
    action: 'api_key.create',
    targetType: 'api_key',
    targetId: record.id,
  });

  return { rawKey, record };
}

export function verifyServerApiKey(
  db: Database,
  rawKey: string,
  requiredScopes: string[] = [],
): VerifiedServerApiKey | null {
  ensureServerStorageSchema(db);
  const repo = new AuthRepository(db);

  const candidates = repo.listActiveApiKeysByPrefix(rawKey.slice(0, 10));
  let record: ApiKey | null = null;
  for (const candidate of candidates) {
    if (verifyRawKeyAgainstStoredHash(rawKey, candidate.keyHash)) {
      record = candidate;
      break;
    }
  }
  if (!record) {
    return null;
  }
  if (record.expiresAtEpoch !== null && record.expiresAtEpoch <= Date.now()) {
    return null;
  }
  if (!hasRequiredScopes(record.scopes, requiredScopes)) {
    return null;
  }

  upgradeLegacyKeyHashIfNeeded(db, record, rawKey);

  repo.markApiKeyUsed(record.id);
  return {
    record,
    teamId: record.teamId,
    projectId: record.projectId,
    scopes: record.scopes,
  };
}

export function listServerApiKeys(db: Database): ApiKey[] {
  ensureServerStorageSchema(db);
  return new AuthRepository(db).listApiKeys();
}

/** Request-path verification uses the shared bounded KDF queue, not the event loop. */
export async function verifyServerApiKeyAsync(
  db: Database,
  rawKey: string,
  requiredScopes: string[] = [],
): Promise<VerifiedServerApiKey | null> {
  const repo = new AuthRepository(db);
  for (const candidate of repo.listActiveApiKeysByPrefix(apiKeyPrefix(rawKey))) {
    let record: ApiKey | null = candidate;
    // A concurrent first use may upgrade the same legacy hash while we await
    // derivation. Reverify the replacement once; never trust a changed hash.
    for (let attempt = 0; attempt < 2 && record; attempt++) {
      if (record.status !== 'active'
        || (record.expiresAtEpoch !== null && record.expiresAtEpoch <= Date.now())
        || !hasRequiredScopes(record.scopes, requiredScopes)) break;
      if (!await verifyRawKeyAgainstStoredHashAsync(rawKey, record.keyHash)) break;
      const upgradedHash = isSaltedHash(record.keyHash) ? null : await hashApiKeyAsync(rawKey);
      const current = repo.getApiKeyById(record.id);
      if (!current) break;
      if (current.keyHash !== record.keyHash) {
        record = current;
        continue;
      }
      // Revocation, expiry and scope edits remain effective while crypto is
      // running. No await separates this final read from granting the request.
      if (current.status !== 'active'
        || (current.expiresAtEpoch !== null && current.expiresAtEpoch <= Date.now())
        || !hasRequiredScopes(current.scopes, requiredScopes)) break;
      if (upgradedHash !== null) repo.updateApiKeyHash(current.id, upgradedHash);
      const used = repo.markApiKeyUsed(current.id)!;
      return { record: used, teamId: used.teamId, projectId: used.projectId, scopes: used.scopes };
    }
  }
  return null;
}

export function revokeServerApiKey(db: Database, id: string): ApiKey | null {
  ensureServerStorageSchema(db);
  const repo = new AuthRepository(db);
  const record = repo.revokeApiKey(id);
  if (record) {
    repo.createAuditLog({
      teamId: record.teamId,
      projectId: record.projectId,
      actorType: 'system',
      action: 'api_key.revoke',
      targetType: 'api_key',
      targetId: record.id,
    });
  }
  return record;
}

function hasRequiredScopes(grantedScopes: string[], requiredScopes: string[]): boolean {
  if (requiredScopes.length === 0 || grantedScopes.includes('*')) {
    return true;
  }
  return requiredScopes.every(scope => grantedScopes.includes(scope));
}
