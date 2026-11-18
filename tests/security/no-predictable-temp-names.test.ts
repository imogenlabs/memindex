// A temp file named `<target>.<pid>.tmp` can be predicted and pre-planted as a
// symlink by anyone who can write the directory; a plain write then follows
// the link and clobbers its target, while the rename only replaces the link.
// Every hand-written atomic writer uses a random name opened with 'wx' (#5145,
// #6193, #6198). This guard keeps a new pid-named temp from coming back.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join, relative, sep } from 'path';

const REPO_ROOT = join(import.meta.dir, '..', '..');

const PREDICTABLE_TEMP_NAME = /\$\{process\.pid\}(?:\.shared)?\.tmp/;

describe('no predictable temp names', () => {
  it('no writer names its temp file after the process id', () => {
    const files = ['api-key-pool', 'quota-cooldown', 'sync-health', 'atomic-json']
      .map(name => join(REPO_ROOT, 'src/shared', `${name}.ts`));
    const hits: string[] = [];
    for (const file of files) {
      const path = relative(REPO_ROOT, file).split(sep).join('/');
      readFileSync(file, 'utf-8').split('\n').forEach((line, index) => {
        if (PREDICTABLE_TEMP_NAME.test(line)) hits.push(`${path}:${index + 1}`);
      });
    }
    expect(files).toHaveLength(4);
    expect(hits).toEqual([]);
  });
});
