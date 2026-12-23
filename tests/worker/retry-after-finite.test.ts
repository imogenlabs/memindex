import { describe, expect, it } from 'bun:test';
import { parseRetryAfterMs } from '../../src/services/worker/retry.js';
import { parseRetryAfterMs as parseServerRetryAfterMs } from '../../src/server/generation/providers/shared/error-classification.js';

describe('finite Retry-After hints', () => {
  for (const [name, parse] of [['worker', parseRetryAfterMs], ['server', parseServerRetryAfterMs]] as const) {
    it(`${name} ignores malformed values instead of retrying at once`, () => {
      for (const value of [' ', '-1', '-5', '0x10', '1e3', 'soon', 'Mon, 01', 'Sun 2020', 'Monday']) {
        expect(parse(value)).toBeUndefined();
      }
      expect(parse(' 30 ')).toBe(30_000);
      expect(parse('1.5')).toBe(1_500);
      expect(parse('Sunday, 06-Nov-94 08:49:37 GMT')).toBe(0);
      expect(parse('Sun Nov  6 08:49:37 1994')).toBe(0);
      expect(parse('Sun, 06 Nov 1994 08:49:37 GMT')).toBe(0);
    });
  }
});
