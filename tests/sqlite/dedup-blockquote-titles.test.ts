import { expect, test } from 'bun:test';
import { exactTitleMatch } from '../../src/services/dedup/normalize.js';

test('leading blockquotes are cosmetic while expression comparisons retain their identity', () => {
  expect(exactTitleMatch('Fix login timeout', '> Fix login timeout')).toBe(true);
  expect(exactTitleMatch('Fix login timeout', '>> Fix login timeout')).toBe(true);
  expect(exactTitleMatch('x > y', 'x y')).toBe(false);
  expect(exactTitleMatch('x > y', 'x < y')).toBe(false);
});
