import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { dirname, join } from 'path';
import { paths } from './paths.js';
import { logger } from '../utils/logger.js';
import { resolveClaudeCredentialIdentity, resolveConfigDirProfileKey, type ClaudeCredentialIdentity } from './EnvManager.js';
import { claudeCredentialFingerprint } from './claude-credential-fingerprint.js';

export { setCredentialFingerprintForTesting } from './claude-credential-fingerprint.js';
import {
  clearObserverQuotaCooldown,
  recordObserverQuotaCooldown,
} from './observer-health.js';

export type QuotaProvider = 'claude' | 'gemini' | 'openrouter' | 'codex' | 'openai-compatible';
export type ClaudeCredential = 'api-key' | 'subscription';

export const QUOTA_COOLDOWN_FILENAME = 'quota-cooldown.json';

interface PersistedQuotaCooldown {
  provider: QuotaProvider;
  message: string;
  window?: string;
  profile?: string;
  armedAtMs: number;
  cause?: 'auth';
  auth?: ClaudeCredential;
  /** 'claude' only: non-reversible identity of the credential that armed it. */
  credentialKey?: string;
  credential?: string;
}

let resolveClaudeProfile: () => string = resolveConfigDirProfileKey;

export function setClaudeProfileResolverForTesting(resolver: (() => string) | null): void {
  resolveClaudeProfile = resolver ?? resolveConfigDirProfileKey;
}

/**
 * The credential identity a stored 'claude' hold should match: the primary
 * credential for a hold tagged with one, or both configured credentials for an
 * untagged hold (armed when primary and fallback were both spent), so a change
 * to either drops it.
 */
function claudeCredentialKeyFor(primaryAuth?: string, captured?: ClaudeCredentialIdentity): string {
  // A failure belongs to the credential its request started with, so callers
  // pass the identity captured then instead of rereading .env here.
  const identity: ClaudeCredentialIdentity = captured ?? resolveClaudeCredentialIdentity();
  return primaryAuth === undefined && identity.fallbackKey
    ? `${identity.key}+${identity.fallbackKey}`
    : identity.key;
}

export function cooldownAppliesToCurrentAccount(
  cooldown: { provider: string; profile?: string; auth?: string; credentialKey?: string },
): boolean {
  if (cooldown.provider === 'claude') {
    // A credential swapped in ~/.memindex/.env is another account, even when
    // the config dir is the same: a hold armed on the old one must not pause
    // it until that credential's timer expires. Legacy holds without an
    // identity keep the profile-only behavior.
    if (cooldown.credentialKey !== undefined
      && cooldown.credentialKey !== claudeCredentialKeyFor(cooldown.auth)) {
      return false;
    }
    return cooldown.profile === resolveClaudeProfile();
  }
  return true;
}

function defaultCooldownFilePath(): string {
  return join(paths.dataDir(), QUOTA_COOLDOWN_FILENAME);
}

let hydrated = false;

function hydrateFromDisk(filePath: string = defaultCooldownFilePath()): void {
  if (hydrated) return;
  hydrated = true;
  try {
    if (!existsSync(filePath)) return;
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (!Array.isArray(parsed)) return;
    for (const entry of parsed as PersistedQuotaCooldown[]) {
      if (!entry || typeof entry.provider !== 'string' || typeof entry.armedAtMs !== 'number') continue;
      cooldowns.set(entry.provider, {
        provider: entry.provider,
        message: entry.message ?? 'Provider reported the inference allowance exhausted',
        ...(entry.window ? { window: entry.window } : {}),
        ...(entry.profile ? { profile: entry.profile } : {}),
        ...(entry.cause === 'auth' ? { cause: 'auth' as const } : {}),
        ...(entry.auth === 'api-key' || entry.auth === 'subscription' ? { auth: entry.auth } : {}),
        ...(entry.credentialKey ? { credentialKey: entry.credentialKey } : {}),
        ...(typeof entry.credential === 'string' ? { credential: entry.credential } : {}),
        armedAtMs: entry.armedAtMs,
        probeInFlightSinceMs: null,
        probeClaimId: null,
      });
    }
    syncObserverHealthQuotaCooldown();
  } catch (err) {
    logger.warn('SESSION', 'Failed to read quota-cooldown file', { filePath }, err as Error);
  }
}

function persistToDisk(filePath: string = defaultCooldownFilePath()): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    const rows: PersistedQuotaCooldown[] = [...cooldowns.values()]
      .map((state) => ({
        provider: state.provider,
        message: state.message,
        ...(state.window ? { window: state.window } : {}),
        ...(state.profile ? { profile: state.profile } : {}),
        armedAtMs: state.armedAtMs,
        ...(state.cause ? { cause: state.cause } : {}),
        ...(state.auth ? { auth: state.auth } : {}),
        ...(state.credentialKey ? { credentialKey: state.credentialKey } : {}),
        ...(state.credential ? { credential: state.credential } : {}),
      }));
    if (rows.length === 0) {
      if (existsSync(filePath)) unlinkSync(filePath);
      return;
    }
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(rows, null, 2), { encoding: 'utf-8', flag: 'wx' });
      // Atomic swap, so a reader never sees a half-written ledger.
      renameSync(tmp, filePath);
    } catch (error) {
      // A failed write or rename (Windows EPERM/EBUSY while the target is held)
      // would otherwise leave this randomly named temp behind on every attempt.
      try { unlinkSync(tmp); } catch { /* the temp may not exist */ }
      throw error;
    }
  } catch (err) {
    logger.warn('SESSION', 'Failed to write quota-cooldown file', { filePath }, err as Error);
  }
}

export const QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS = 30 * 60_000;

export const RATE_LIMIT_RECHECK_COOLDOWN_MS = 90_000;

const TRANSIENT_QUOTA_WINDOWS = new Set([
  'rate_limit',
  'unavailable',
]);

export function resolveQuotaCooldownMs(window: string | undefined): number {
  return window !== undefined && TRANSIENT_QUOTA_WINDOWS.has(window)
    ? RATE_LIMIT_RECHECK_COOLDOWN_MS
    : QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS;
}

export const QUOTA_PROBE_STALE_MS = 5 * 60_000;

export interface QuotaCooldownState {
  provider: QuotaProvider;
  message: string;
  window?: string;
  profile?: string;
  armedAtMs: number;
  cause?: 'auth';
  auth?: ClaudeCredential;
  /**
   * 'claude' only: non-reversible identity of the credential that armed the
   * hold. Switching the credential in ~/.memindex/.env drops it on the next
   * admission (cooldownAppliesToCurrentAccount). Absent on legacy ledgers.
   */
  credentialKey?: string;
  credential?: string;
  probeInFlightSinceMs: number | null;
  probeClaimId: number | null;
}

export interface QuotaProbeAdmission {
  admitted: boolean;
  claimId: number | null;
}

const cooldowns = new Map<QuotaProvider, QuotaCooldownState>();

function fingerprintOrUndefined(): string | undefined {
  try {
    return claudeCredentialFingerprint();
  } catch {
    return undefined;
  }
}

function releaseAuthCooldownIfCredentialChanged(provider: QuotaProvider): void {
  const state = cooldowns.get(provider);
  if (!state || state.cause !== 'auth' || !state.credential) return;
  let current: string;
  try {
    current = claudeCredentialFingerprint();
  } catch {
    return;
  }
  if (current === state.credential) return;
  logger.info('SESSION', 'A different credential is available; retrying capture that was paused for sign-in', { provider });
  cooldowns.delete(provider);
  persistToDisk();
  syncObserverHealthQuotaCooldown();
}

let nextProbeClaimId = 1;

export function recordQuotaExhausted(
  provider: QuotaProvider,
  message: string,
  window?: string,
  armedAtMs: number = Date.now(),
  profile?: string,
  auth?: ClaudeCredential,
  identity?: ClaudeCredentialIdentity,
): QuotaCooldownState {
  return armCooldown({
    provider,
    message,
    ...(window ? { window } : {}),
    armedAtMs,
    profile,
    ...(provider === 'claude' && auth ? { auth } : {}),
  }, identity);
}

export function recordAuthCooldown(
  provider: QuotaProvider,
  message: string,
  profile?: string,
  identity?: ClaudeCredentialIdentity,
): QuotaCooldownState {
  return armCooldown({
    provider,
    message,
    armedAtMs: Date.now(),
    profile,
    cause: 'auth',
    ...(provider === 'claude' ? { credential: fingerprintOrUndefined() } : {}),
  }, identity);
}

function armCooldown(
  armed: Pick<QuotaCooldownState, 'provider' | 'message' | 'window' | 'armedAtMs' | 'profile' | 'cause' | 'auth' | 'credential'>,
  identity?: ClaudeCredentialIdentity,
): QuotaCooldownState {
  hydrateFromDisk();
  const { profile, ...rest } = armed;
  const state: QuotaCooldownState = {
    ...rest,
    ...(armed.provider === 'claude' ? { profile: profile ?? resolveClaudeProfile() } : {}),
    ...(armed.provider === 'claude' ? { credentialKey: claudeCredentialKeyFor(armed.auth, identity) } : {}),
    probeInFlightSinceMs: null,
    probeClaimId: null,
  };
  const existing = cooldowns.get(armed.provider);
  if (
    existing
    && armed.provider === 'claude'
    && cooldownAppliesToCurrentAccount(existing)
    && !cooldownAppliesToCurrentAccount(state)
  ) {
    return existing;
  }
  cooldowns.set(armed.provider, state);
  persistToDisk();
  syncObserverHealthQuotaCooldown();
  return state;
}

export function clearQuotaCooldown(provider: QuotaProvider): void {
  hydrateFromDisk();
  cooldowns.delete(provider);
  persistToDisk();
  syncObserverHealthQuotaCooldown();
}

export function getQuotaCooldown(provider: QuotaProvider): QuotaCooldownState | null {
  hydrateFromDisk();
  releaseAuthCooldownIfCredentialChanged(provider);
  return cooldowns.get(provider) ?? null;
}

export function isQuotaCooldownActive(
  provider: QuotaProvider,
  nowMs: number = Date.now(),
  cooldownMs?: number,
): boolean {
  hydrateFromDisk();
  releaseAuthCooldownIfCredentialChanged(provider);
  const state = cooldowns.get(provider);
  if (!state || !cooldownAppliesToCurrentAccount(state)) return false;
  return nowMs - state.armedAtMs < (cooldownMs ?? resolveQuotaCooldownMs(state.window));
}

export function isQuotaCooldownHolding(
  provider: QuotaProvider,
  nowMs: number = Date.now(),
): boolean {
  hydrateFromDisk();
  releaseAuthCooldownIfCredentialChanged(provider);
  const state = cooldowns.get(provider);
  if (!state || !cooldownAppliesToCurrentAccount(state)) return false;
  if (nowMs - state.armedAtMs < resolveQuotaCooldownMs(state.window)) return true;
  const inFlight = state.probeInFlightSinceMs;
  return inFlight !== null && nowMs - inFlight < QUOTA_PROBE_STALE_MS;
}

export function tryAdmitQuotaProbe(
  provider: QuotaProvider,
  nowMs: number = Date.now(),
): QuotaProbeAdmission {
  hydrateFromDisk();
  releaseAuthCooldownIfCredentialChanged(provider);
  let state = cooldowns.get(provider);
  if (state && !cooldownAppliesToCurrentAccount(state)) {
    clearQuotaCooldown(provider);
    state = undefined;
  }
  if (!state) return { admitted: true, claimId: null };

  if (nowMs - state.armedAtMs < resolveQuotaCooldownMs(state.window)) {
    return { admitted: false, claimId: null };
  }

  const inFlight = state.probeInFlightSinceMs;
  if (inFlight !== null && nowMs - inFlight < QUOTA_PROBE_STALE_MS) {
    return { admitted: false, claimId: null };
  }

  const claimId = nextProbeClaimId++;
  state.probeInFlightSinceMs = nowMs;
  state.probeClaimId = claimId;
  return { admitted: true, claimId };
}

export function releaseQuotaProbe(provider: QuotaProvider, claimId: number | null): void {
  if (claimId === null) return;
  hydrateFromDisk();

  const state = cooldowns.get(provider);
  if (state && state.probeClaimId === claimId) {
    state.probeInFlightSinceMs = null;
    state.probeClaimId = null;
  }
}

export function resetQuotaCooldownsForTesting(): void {
  cooldowns.clear();
  resolveClaudeProfile = resolveConfigDirProfileKey;
  hydrated = false;
  try {
    const filePath = defaultCooldownFilePath();
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {
  }
  try {
    clearObserverQuotaCooldown();
  } catch {
  }
}

export type QuotaFallbackResolver = (provider: QuotaProvider, nowMs: number) => QuotaProvider | null;

let quotaFallbackResolver: QuotaFallbackResolver | null = null;

export type UnservableProviderRouter = (
  provider: QuotaProvider,
  message: string,
  window: 'unavailable' | 'rate_limit',
  profile?: string,
  capturedCredential?: ClaudeCredentialIdentity,
) => QuotaProvider | null;

let unservableProviderRouter: UnservableProviderRouter | null = null;

export function setUnservableProviderRouter(router: UnservableProviderRouter | null): void {
  unservableProviderRouter = router;
}

export function routeAroundUnservableProviderIfLoaded(
  ...args: Parameters<UnservableProviderRouter>
): QuotaProvider | null {
  return unservableProviderRouter?.(...args) ?? null;
}

export function setQuotaFallbackResolver(resolver: QuotaFallbackResolver | null): QuotaFallbackResolver | null {
  const previous = quotaFallbackResolver;
  quotaFallbackResolver = resolver;
  return previous;
}

export function syncObserverHealthQuotaCooldown(
  nowMs: number = Date.now(),
  cooldownMs?: number,
  servingProvider?: QuotaProvider,
): void {
  try {
    let latest: QuotaCooldownState | null = null;
    let latestUntil = 0;
    for (const state of cooldowns.values()) {
      if (state.cause === 'auth') continue;
      // A successful selected provider need not advertise another provider's
      // old pause. Keep that breaker's state for a later switch back.
      if (servingProvider && state.provider !== servingProvider) continue;
      const until = state.armedAtMs + (cooldownMs ?? resolveQuotaCooldownMs(state.window));
      if (until <= nowMs) continue;
      if (!latest || until > latestUntil) {
        latest = state;
        latestUntil = until;
      }
    }

    if (!latest) {
      clearObserverQuotaCooldown();
      return;
    }
    let fallbackProvider: QuotaProvider | null = null;
    try {
      fallbackProvider = quotaFallbackResolver?.(latest.provider, nowMs) ?? null;
    } catch {
      fallbackProvider = null;
    }
    recordObserverQuotaCooldown({
      active: true,
      provider: latest.provider,
      ...(latest.profile ? { profile: latest.profile } : {}),
      ...(latest.credentialKey ? { credentialKey: latest.credentialKey } : {}),
      armedAt: latest.armedAtMs,
      until: latestUntil,
      ...(latest.auth ? { auth: latest.auth } : {}),
      ...(latest.window ? { window: latest.window } : {}),
      message: latest.message,
      ...(fallbackProvider ? { servingProvider: fallbackProvider } : {}),
    });
  } catch (err) {
    logger.warn('SESSION', 'Failed to mirror quota cooldown into observer-health', {}, err as Error);
  }
}
