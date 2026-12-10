import { describe, expect, it } from 'bun:test';
import { exactTitleMatch } from '../../src/services/dedup/normalize.js';

describe('exactTitleMatch preserves comparison operators', () => {
  it('treats titles differing only by comparison operators as distinct', () => {
    expect(exactTitleMatch('Fix x < 10 check', 'Fix x > 10 check')).toBe(false);
    expect(exactTitleMatch('Fix x <= 10 check', 'Fix x >= 10 check')).toBe(false);
    expect(exactTitleMatch('Fix a == b guard', 'Fix a != b guard')).toBe(false);
    expect(exactTitleMatch('Fix a === b guard', 'Fix a !== b guard')).toBe(false);
    expect(exactTitleMatch('Fix x < 10 check', 'Fix x < 10 check')).toBe(true);
  });
});
