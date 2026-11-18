import { createHash, randomBytes, randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { paths } from './paths.js';
import { logger } from '../utils/logger.js';
import { GEMINI_REGION_REFUSAL_CODE } from './gemini-error-details.js';

export type KeyPoolId = 'gemini' | 'openrouter' | 'openai-compatible';

export const API_KEY_COOLDOWN_FILENAME = 'api-key-cooldown.json';

export const MAX_POOL_KEYS = 32;

export const KEY_COOLDOWN_MS: Record<string, number> = {
  rate_limit: 60_000,
  quota_exhausted: 30 * 60_000,
  auth_invalid: 6 * 60 * 60_000,
};

const RATE_LIMIT_COOLDOWN_MIN_MS = 1_000;
const RATE_LIMIT_COOLDOWN_MAX_MS = 15 * 60_000;

const ROTATE_KINDS = new Set(['rate_limit', 'quota_exhausted', 'auth_invalid']);

export const KEY_ROTATE_KINDS: readonly string[] = [...ROTATE_KINDS];

export function retryPolicyForPool(poolSize: number): { nonRetryableKinds?: readonly string[] } {
  return poolSize > 1 ? { nonRetryableKinds: KEY_ROTATE_KINDS } : {};
}

interface ClassifiedLike {
  kind: string;
  retryAfterMs?: number;
  code?: string;
}

function asClassified(err: unknown): ClassifiedLike | null {
  if (!err || typeof err !== 'object') return null;
  const kind = (err as { kind?: unknown }).kind;
  if (typeof kind !== 'string') return null;
  const retryAfterMs = (err as { retryAfterMs?: unknown }).retryAfterMs;
  const code = (err as { code?: unknown }).code;
  return {
    kind,
    ...(typeof retryAfterMs === 'number' ? { retryAfterMs } : {}),
    ...(typeof code === 'string' ? { code } : {}),
  };
}

const NOT_THE_KEY_CODES: ReadonlySet<string> = new Set([GEMINI_REGION_REFUSAL_CODE]);

export function shouldRotateKey(err: unknown): boolean {
  const classified = asClassified(err);
  return classified !== null
    && ROTATE_KINDS.has(classified.kind)
    && !(classified.code !== undefined && NOT_THE_KEY_CODES.has(classified.code));
}

export function parseApiKeyList(raw: unknown): string[] {
  const parts: string[] = Array.isArray(raw)
    ? raw.flatMap(entry => typeof entry === 'string' ? splitKeyString(entry) : [])
    : typeof raw === 'string'
      ? splitKeyString(raw)
      : [];

  const seen = new Set<string>();
  const keys: string[] = [];
  for (const part of parts) {
    if (seen.has(part)) continue;
    seen.add(part);
    keys.push(part);
    if (keys.length >= MAX_POOL_KEYS) break;
  }
  return keys;
}

function splitKeyString(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map(part => part.trim())
    .filter(part => part.length > 0);
}

export function buildKeyPool(primary: string, listRaw: unknown): string[] {
  const listed = parseApiKeyList(listRaw);
  const primaryTrimmed = primary.trim();
  if (!primaryTrimmed) return listed;
  return parseApiKeyList([primaryTrimmed, ...listed]);
}

interface KeyCooldown {
  fingerprint: string;
  kind: string;
  untilMs: number;
}

interface PersistedCooldownFile {
  salt: string;
  pools: Record<string, KeyCooldown[]>;
}

let salt: string | null = null;
let cooldowns: Map<string, Map<string, KeyCooldown>> = new Map();
let hydrated = false;

function cooldownFilePath(): string {
  return join(paths.dataDir(), API_KEY_COOLDOWN_FILENAME);
}

export function keyFingerprint(key: string): string {
  hydrate();
  return createHash('sha256').update(`${salt ?? ''}:${key}`).digest('hex').slice(0, 12);
}

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  const filePath = cooldownFilePath();
  try {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as PersistedCooldownFile;
      if (parsed && typeof parsed.salt === 'string' && parsed.salt) {
        salt = parsed.salt;
        const now = Date.now();
        for (const [poolId, entries] of Object.entries(parsed.pools ?? {})) {
          if (!Array.isArray(entries)) continue;
          const pool = new Map<string, KeyCooldown>();
          for (const entry of entries) {
            if (!entry || typeof entry.fingerprint !== 'string') continue;
            if (typeof entry.untilMs !== 'number' || entry.untilMs <= now) continue;
            pool.set(entry.fingerprint, {
              fingerprint: entry.fingerprint,
              kind: typeof entry.kind === 'string' ? entry.kind : 'rate_limit',
              untilMs: entry.untilMs,
            });
          }
          if (pool.size > 0) cooldowns.set(poolId, pool);
        }
      }
    }
  } catch (err) {
    logger.warn('SDK', 'Could not read API key cooldown file; starting with an empty pool state', {
      error: err instanceof Error ? err.message : String(err),
    });
    cooldowns = new Map();
    salt = null;
  }
  if (!salt) {
    salt = randomBytes(16).toString('hex');
  }
}

function persist(): void {
  const filePath = cooldownFilePath();
  const payload: PersistedCooldownFile = { salt: salt ?? '', pools: {} };
  for (const [poolId, pool] of cooldowns) {
    const entries = [...pool.values()];
    if (entries.length > 0) payload.pools[poolId] = entries;
  }
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    // Write-then-rename so a concurrent reader never sees a half-written file.
    // Random name + exclusive create (see #5145): a predictable temp name can
    // be pre-planted as a symlink, and the write would then land on the link's
    // target while the rename only replaced the link.
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, filePath);
    } catch (error) {
      // A failed write or rename (Windows EPERM/EBUSY while the target is held)
      // would otherwise leave this randomly named temp behind on every attempt.
      try { unlinkSync(tmp); } catch { /* the temp may not exist */ }
      throw error;
    }
  } catch (err) {
    logger.debug('SDK', 'Could not persist API key cooldown file', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

function poolState(poolId: KeyPoolId): Map<string, KeyCooldown> {
  hydrate();
  let pool = cooldowns.get(poolId);
  if (!pool) {
    pool = new Map();
    cooldowns.set(poolId, pool);
  }
  return pool;
}

function cooldownMsFor(kind: string, retryAfterMs: number | undefined): number {
  if (kind === 'rate_limit' && retryAfterMs !== undefined) {
    return Math.min(Math.max(retryAfterMs, RATE_LIMIT_COOLDOWN_MIN_MS), RATE_LIMIT_COOLDOWN_MAX_MS);
  }
  return KEY_COOLDOWN_MS[kind] ?? KEY_COOLDOWN_MS.rate_limit;
}

export function markKeyCooldown(
  poolId: KeyPoolId,
  key: string,
  kind: string,
  retryAfterMs?: number,
  nowMs: number = Date.now(),
): void {
  const fingerprint = keyFingerprint(key);
  const untilMs = nowMs + cooldownMsFor(kind, retryAfterMs);
  poolState(poolId).set(fingerprint, { fingerprint, kind, untilMs });
  persist();
}

export function clearKeyCooldown(poolId: KeyPoolId, key: string): void {
  const pool = poolState(poolId);
  if (pool.delete(keyFingerprint(key))) {
    persist();
  }
}

export function keyCooldownRemainingMs(
  poolId: KeyPoolId,
  key: string,
  nowMs: number = Date.now(),
): number {
  const entry = poolState(poolId).get(keyFingerprint(key));
  if (!entry) return 0;
  return entry.untilMs > nowMs ? entry.untilMs - nowMs : 0;
}

export function orderPoolForAttempt(
  poolId: KeyPoolId,
  keys: string[],
  nowMs: number = Date.now(),
): string[] {
  const available: string[] = [];
  const cooling: Array<{ key: string; remaining: number }> = [];
  for (const key of keys) {
    const remaining = keyCooldownRemainingMs(poolId, key, nowMs);
    if (remaining === 0) available.push(key);
    else cooling.push({ key, remaining });
  }
  if (available.length > 0) return available;

  cooling.sort((a, b) => a.remaining - b.remaining);
  return cooling.length > 0 ? [cooling[0].key] : [];
}

export function resolvePoolKeys(config: { apiKey?: string; apiKeys?: string[] }): string[] {
  if (Array.isArray(config.apiKeys) && config.apiKeys.length > 0) return config.apiKeys;
  return config.apiKey ? [config.apiKey] : [];
}

export interface KeyPoolAttempt {
  key: string;
  attempt: number;
  poolSize: number;
}

export async function withKeyPool<T>(
  opts: {
    poolId: KeyPoolId;
    keys: string[];
    label?: string;
    rateLimitUntilNextKey?: (retryAfterMs: number, lastError: unknown) => unknown;
  },
  body: (attempt: KeyPoolAttempt) => Promise<T>,
): Promise<T> {
  const { poolId, label } = opts;
  const keys = Array.isArray(opts.keys) ? opts.keys : [];

  if (keys.length <= 1) {
    return body({ key: keys[0] ?? '', attempt: 1, poolSize: keys.length });
  }

  const ordered = orderPoolForAttempt(poolId, keys);
  let lastRotateError: unknown;

  for (let index = 0; index < ordered.length; index++) {
    const key = ordered[index];
    try {
      const result = await body({ key, attempt: index + 1, poolSize: keys.length });
      clearKeyCooldown(poolId, key);
      return result;
    } catch (err) {
      if (!shouldRotateKey(err)) throw err;
      lastRotateError = err;
      const classified = asClassified(err);
      const kind = classified?.kind ?? 'rate_limit';
      const retryAfterMs = classified?.retryAfterMs;
      markKeyCooldown(poolId, key, kind, retryAfterMs);
      const remaining = ordered.length - index - 1;
      logger.warn(
        'SDK',
        remaining > 0
          ? `${label ?? poolId} key ${index + 1}/${ordered.length} hit ${kind}; rotating to the next key`
          : `${label ?? poolId} key ${index + 1}/${ordered.length} hit ${kind}; no keys left in the pool`,
        {
          poolId,
          keyFingerprint: keyFingerprint(key),
          kind,
          keysRemaining: remaining,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        },
      );
    }
  }

  const lastKind = asClassified(lastRotateError)?.kind;
  if (opts.rateLimitUntilNextKey && lastKind !== undefined && lastKind !== 'rate_limit') {
    const nextKeyFreeMs = soonestKeyFreeWithinRateLimitWindow(poolId, keys);
    if (nextKeyFreeMs !== null) throw opts.rateLimitUntilNextKey(nextKeyFreeMs, lastRotateError);
  }

  throw lastRotateError ?? new Error(`${label ?? poolId} key pool exhausted without an attempt`);
}

function soonestKeyFreeWithinRateLimitWindow(poolId: KeyPoolId, keys: string[]): number | null {
  let soonest: number | null = null;
  for (const key of keys) {
    const remaining = keyCooldownRemainingMs(poolId, key);
    if (remaining <= 0 || remaining > RATE_LIMIT_COOLDOWN_MAX_MS) continue;
    if (soonest === null || remaining < soonest) soonest = remaining;
  }
  return soonest;
}

export function resetKeyPoolStateForTesting(): void {
  cooldowns = new Map();
  salt = null;
  hydrated = false;
  try {
    const filePath = cooldownFilePath();
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {
  }
}
