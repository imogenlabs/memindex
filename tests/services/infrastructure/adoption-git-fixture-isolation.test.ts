// SPDX-License-Identifier: Apache-2.0
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { removeTree } from '../../../src/shared/safe-remove.js';

test('live-target fixtures ignore inherited Git locations without initializing the caller repository', () => {
  const directory = mkdtempSync(join(tmpdir(), 'adoption-git-env-'));
  const foreignGit = join(directory, 'unrelated.git');
  mkdirSync(foreignGit);
  try {
    const result = spawnSync(process.execPath, ['test', 'tests/services/infrastructure/adoption-live-chroma-target.test.ts'], {
      env: { ...process.env, GIT_DIR: foreignGit }, encoding: 'utf8',
    });
    expect(readdirSync(foreignGit)).toEqual([]);
    expect(result.status, result.stderr).toBe(0);
  } finally { removeTree(directory, tmpdir()); }
});
