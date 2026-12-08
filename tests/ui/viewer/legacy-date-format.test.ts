import { expect, test } from 'bun:test';
import { formatDate } from '../../../src/ui/viewer/utils/formatters.js';

test('the viewer renders old seconds timestamps as their actual date', () => {
  const expected = new Date('2026-01-01T00:00:00Z').toLocaleString();
  expect(formatDate(1767225600)).toBe(expected);
  expect(formatDate(1767225600000)).toBe(expected);
});
