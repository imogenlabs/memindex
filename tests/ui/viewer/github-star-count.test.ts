import { describe, expect, it } from 'bun:test';
import { formatStarCount } from '../../../src/ui/viewer/components/GitHubStarsButton.js';

describe('formatStarCount', () => {
  it('reads the unit from the rounded count, so a count just under a million is "1.0M", not "1000.0k"', () => {
    expect(formatStarCount(999)).toBe('999');
    expect(formatStarCount(1_000)).toBe('1.0k');
    expect(formatStarCount(117_482)).toBe('117.5k');
    expect(formatStarCount(999_949)).toBe('999.9k');
    expect(formatStarCount(999_950)).toBe('1.0M');
    expect(formatStarCount(999_999)).toBe('1.0M');
    expect(formatStarCount(1_000_000)).toBe('1.0M');
    expect(formatStarCount(1_250_000)).toBe('1.3M');
  });
});
