// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

const previous = process.env.MEMINDEX_DATA_DIR;
const dirs: string[] = [];

afterEach(() => {
  ChromaSyncState.resetCacheForTests();
  if (previous === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = previous;
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

function useDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chroma-state-dir-'));
  dirs.push(dir);
  process.env.MEMINDEX_DATA_DIR = dir;
  return dir;
}

describe('Chroma sync state follows the data folder', () => {
  it('does not carry one folder\'s verified adoption digest into another folder', () => {
    useDataDir();
    ChromaSyncState.bump('parent-project', 'observations', 1);
    ChromaSyncState.markMergedPatchVerified('parent-project', 'digest-a');
    expect(ChromaSyncState.getMergedPatchVerified('parent-project')).toBe('digest-a');

    useDataDir();
    expect(ChromaSyncState.getMergedPatchVerified('parent-project')).toBeNull();
  });
});
