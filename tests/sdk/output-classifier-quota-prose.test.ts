import { describe, expect, it } from 'bun:test';
import { isQuotaLimitedObserverOutput } from '../../src/sdk/output-classifier.js';

describe('isQuotaLimitedObserverOutput anchored quota phrases', () => {
  it('does not classify prose mentioning a session limit or credits as quota-limited', () => {
    expect(isQuotaLimitedObserverOutput('The application session limit is configurable.')).toBe(false);
    expect(isQuotaLimitedObserverOutput('Users should be warned when out of usage credits in the billing UI.')).toBe(false);
  });

  it('still classifies anchored session-limit and out-of-credits notices as quota-limited', () => {
    expect(isQuotaLimitedObserverOutput('Session limit reached. Try again later.')).toBe(true);
    expect(isQuotaLimitedObserverOutput("You're out of usage credits.")).toBe(true);
    expect(isQuotaLimitedObserverOutput("You've hit your session limit · resets 5:50pm")).toBe(true);
  });
});
