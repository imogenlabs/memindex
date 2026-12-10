import { describe, expect, it } from 'bun:test';
import { isProjectExcluded } from '../../src/utils/project-filter.js';

describe('isProjectExcluded trailing slash normalization', () => {
  it('matches a project directory when the exclusion pattern ends with a trailing slash', () => {
    expect(isProjectExcluded('/Users/dev/work/client', '/Users/dev/work/client/')).toBe(true);
    expect(isProjectExcluded('/Users/dev/work/client', '/Users/dev/work/client///')).toBe(true);
    expect(isProjectExcluded('C:\\work\\client', 'C:\\work\\client\\')).toBe(true);
  });
});
