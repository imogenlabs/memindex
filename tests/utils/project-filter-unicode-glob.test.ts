import { describe, expect, it } from 'bun:test';
import { isProjectExcluded } from '../../src/utils/project-filter.js';

describe('project-filter single-character glob matches full Unicode code points', () => {
  it('matches an astral emoji with a single ? wildcard', () => {
    expect(isProjectExcluded('/Users/dev/work/app-🚀', '/Users/dev/work/app-?')).toBe(true);
    expect(isProjectExcluded('/Users/dev/work/app-🚀x', '/Users/dev/work/app-?')).toBe(false);
  });
});
