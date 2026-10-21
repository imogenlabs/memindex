import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { Database } from 'bun:sqlite';
import { AuthRepository, ensureServerStorageSchema } from '../../storage/sqlite/index.js';
import type { ApiKey } from '../../core/schemas/auth.js';
import { logger } from '../../utils/logger.js';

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

const SCRYPT_SALTED_PREFIX = 'scrypt';
const SCRYPT_COST = 16384;
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;

export function hashServerApiKey(rawKey: string): string {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = scryptSync(rawKey, salt, SCRYPT_KEYLEN, { N: SCRYPT_COST });
  return `${SCRYPT_SALTED_PREFIX}$${SCRYPT_COST}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function hashServerApiKeyLegacySha256(rawKey: string): string {
  return createHash('sha256').update(rawKey).digest('hex');
}

function isSaltedHash(storedHash: string): boolean {
  return storedHash.startsWith(`${SCRYPT_SALTED_PREFIX}$`);
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('HTTP', 'timing-safe hash comparison failed (malformed hex input)', {}, err);
    return false;
  }
}

export function verifyRawKeyAgainstStoredHash(rawKey: string, storedHash: string): boolean {
  if (isSaltedHash(storedHash)) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) {
      return false;
    }
    const [, costStr, saltHex, expectedHex] = parts;
    const cost = Number.parseInt(costStr, 10);
    if (!Number.isInteger(cost) || cost <= 0) {
      return false;
    }
    let derivedHex: string;
    try {
      const salt = Buffer.from(saltHex, 'hex');
      derivedHex = scryptSync(rawKey, salt, SCRYPT_KEYLEN, { N: cost }).toString('hex');
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('HTTP', 'scrypt derivation failed for stored API key hash (malformed salt or cost)', { cost }, err);
      return false;
    }
    return safeEqualHex(derivedHex, expectedHex);
  }
  return safeEqualHex(hashServerApiKeyLegacySha256(rawKey), storedHash);
}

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
