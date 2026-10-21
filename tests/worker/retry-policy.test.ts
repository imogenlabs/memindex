import { describe, it, expect } from 'bun:test';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';
import { isRetryableKind } from '../../src/services/worker/retry.js';

const classified = (kind: string) => new ClassifiedProviderError(`test ${kind}`, { kind, cause: null });

describe('isRetryableKind', () => {
  for (const kind of ['quota_exhausted', 'auth_invalid', 'unrecoverable']) {
    it(`does not retry ${kind}`, () => {
      expect(isRetryableKind(classified(kind))).toBe(false);
    });
  }

  it('retries rate_limit (refused before work)', () => {
    expect(isRetryableKind(classified('rate_limit'))).toBe(true);
  });

  it('does not retry transient (ambiguous: may have been billed)', () => {
    expect(isRetryableKind(classified('transient'))).toBe(false);
  });

  it('does not retry a plain (unclassified) Error', () => {
    expect(isRetryableKind(new Error('ECONNRESET'))).toBe(false);
  });

  it('does not retry an allowance_exhausted gateway envelope carried as quota_exhausted', () => {
    const err = new ClassifiedProviderError('You have used your allowance.', {
      kind: 'quota_exhausted',
      cause: null,
      code: 'allowance_exhausted',
      requestId: 'abc',
    });
    expect(isRetryableKind(err)).toBe(false);
  });
});
