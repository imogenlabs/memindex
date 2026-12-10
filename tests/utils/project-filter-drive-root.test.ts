import { expect, spyOn, test } from 'bun:test';
import * as path from 'node:path';
import { isProjectExcluded, matchesAnyGlob } from '../../src/utils/project-filter.js';

test('drive-root exclusions retain the separator while ordinary directory patterns trim it', () => {
  const basename = spyOn(path, 'basename').mockImplementation(path.win32.basename);
  try {
  for (const root of ['C:\\', 'C:/']) {
    expect(isProjectExcluded('C:\\', root)).toBe(true);
    expect(matchesAnyGlob('C:/', [root])).toBe(true);
    expect(isProjectExcluded('D:\\', root)).toBe(false);
  }
  expect(isProjectExcluded('/work/project', '/work/project/')).toBe(true);
  } finally { basename.mockRestore(); }
});
