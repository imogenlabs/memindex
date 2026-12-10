// SPDX-License-Identifier: Apache-2.0
import { expect, test } from 'bun:test';
import { isProjectExcluded, matchesAnyGlob } from '../../src/utils/project-filter.js';

for (const [candidate, pattern] of [
  ['/work/project/', '/work/project/'],
  ['/work/project///', '/work/project/'],
  ['/work/project/', 'project/'],
  ['C:\\work\\project\\', 'C:\\work\\project\\'],
  ['/', '/'],
  ['///', '/'],
  ['C:\\', 'C:/'],
  ['C:\\\\', 'C:/'],
]) {
  test(`excludes and matches the directory ${JSON.stringify(candidate)} with trailing separators on both sides`, () => {
    expect(isProjectExcluded(candidate, pattern)).toBe(true);
    expect(matchesAnyGlob(candidate, [pattern])).toBe(true);
    expect(isProjectExcluded('/other/project/', '/work/project/')).toBe(false);
    expect(isProjectExcluded('D:/', 'C:/')).toBe(false);
  });
}
