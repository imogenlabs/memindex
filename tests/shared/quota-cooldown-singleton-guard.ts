import { afterEach, beforeEach } from 'bun:test';
import { getQuotaCooldown, type QuotaProvider } from '../../src/shared/quota-cooldown.js';

const QUOTA_PROVIDERS: QuotaProvider[] = ['claude', 'gemini', 'openrouter'];

export function guardSharedQuotaCooldownSingleton(label: string): void {
  const assertClean = (when: 'before' | 'after') => {
    const armed = QUOTA_PROVIDERS
      .map(provider => ({ provider, state: getQuotaCooldown(provider) }))
      .filter(({ state }) => state !== null);
    if (armed.length > 0) {
      throw new Error(
        `[quota-cooldown-singleton-guard:${label}] shared quota-cooldown singleton is dirty ${when} a test — ` +
        `armed providers=${JSON.stringify(armed.map(({ provider, state }) => ({
          provider,
          probeInFlight: state!.probeInFlightSinceMs !== null,
          probeClaimId: state!.probeClaimId,
        })))}. ` +
        `Some test (possibly in a different file sharing this bun test process) left a quota cooldown armed or a ` +
        `probe claim outstanding instead of calling resetQuotaCooldownsForTesting() in its own afterEach/afterAll. ` +
        `Fix that leak rather than loosening this guard — a stale armed cooldown silently withholds every ` +
        `generator start for this provider in every later test in the same process.`
      );
    }
  };

  beforeEach(() => assertClean('before'));
  afterEach(() => assertClean('after'));
}
