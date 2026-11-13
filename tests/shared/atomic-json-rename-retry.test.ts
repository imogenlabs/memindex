import { expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renameWithWindowsRetry } from '../../src/shared/atomic-json.js';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
  it(`finishes an atomic replacement after a temporary Windows ${code} lock`, () => {
    const root = mkdtempSync(join(tmpdir(), 'memindex-rename-'));
    try {
      const from = join(root, 'temporary.json');
      const to = join(root, 'saved.json');
      writeFileSync(from, 'new');
      writeFileSync(to, 'old');
      let locked = true;
      renameWithWindowsRetry(from, to, (source, target) => {
        if (locked) { locked = false; throw Object.assign(new Error('locked'), { code }); }
        renameSync(source, target);
      }, true);
      expect(readFileSync(to, 'utf8')).toBe('new');
    } finally { removeTree(root, tmpdir()); }
  });
}

it('does not retry a permanent rename error', () => {
  let calls = 0;
  expect(() => renameWithWindowsRetry('missing', 'target', () => {
    calls++;
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  }, true)).toThrow('missing');
  expect(calls).toBe(1);
});

it('stops retrying a Windows file that remains locked', () => {
  let calls = 0;
  expect(() => renameWithWindowsRetry('source', 'target', () => {
    calls++;
    throw Object.assign(new Error('locked'), { code: 'EPERM' });
  }, true)).toThrow('locked');
  expect(calls).toBeLessThanOrEqual(8);
});
