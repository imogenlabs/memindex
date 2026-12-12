import { describe, it, expect } from 'bun:test';
import { RateLimitStore, shouldAbortForQuota, explainQuotaAbort } from '../../src/services/worker/RateLimitStore.js';

const NOW = 1_700_000_000_000;
const cliAuth = 'Claude Code OAuth token (read from system keychain at spawn) profile=personal';

describe('live rate-limit entries are scoped by credential', () => {
  function rejectedUnderTokenA(): RateLimitStore {
    const store = new RateLimitStore();
    store.set({
      rateLimitType: 'seven_day', status: 'rejected', resetsAt: NOW + 86_400_000,
      profile: 'personal', credentialKey: 'subscription#aaaa',
    });
    return store;
  }

  it('does not abort a rotated credential on the old credential\'s seven_day rejection', () => {
    const store = rejectedUnderTokenA();
    // The new credential reports an allowed five_hour event with no seven_day snapshot.
    store.set({ rateLimitType: 'five_hour', status: 'allowed', profile: 'personal', credentialKey: 'subscription#bbbb' });
    expect(shouldAbortForQuota(cliAuth, store, NOW, 'personal', 'subscription#bbbb').abort).toBe(false);
    expect(explainQuotaAbort('quota:seven_day:quota_exhausted', store, NOW, 'personal', 'subscription#bbbb')).toBeUndefined();
  });

  it('still aborts the credential that was rejected', () => {
    const store = rejectedUnderTokenA();
    const decision = shouldAbortForQuota(cliAuth, store, NOW, 'personal', 'subscription#aaaa');
    expect(decision.abort).toBe(true);
    expect(decision.window).toBe('seven_day');
  });
});
