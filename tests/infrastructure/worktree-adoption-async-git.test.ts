// SPDX-License-Identifier: Apache-2.0
//
// AMEM-5 (upstream #4741): worktree adoption ran git with spawnSync, which froze
// the whole worker, health checks included, for as long as git took. Sessions
// then killed and restarted the worker in a loop. A fake git that sleeps proves
// the event loop keeps running while adoption waits on it.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { adoptMergedWorktrees } from '../../src/services/infrastructure/WorktreeAdoption.js';

const GIT_SLEEP_SECONDS = 2;

describe('worktree adoption with a slow git', () => {
  let dir: string;
  let marker: string;
  let originalPath: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agent-mem-slow-git-'));
    marker = join(dir, 'git-was-called');
    const fakeGit = join(dir, 'git');
    writeFileSync(fakeGit, `#!/bin/sh\nsleep ${GIT_SLEEP_SECONDS}\ntouch '${marker}'\nexit 1\n`);
    chmodSync(fakeGit, 0o755);
    originalPath = process.env.PATH;
    process.env.PATH = `${dir}:${originalPath ?? ''}`;
  });

  afterEach(() => {
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the event loop responsive while git runs', async () => {
    let last = Date.now();
    let worstGap = 0;
    const ticker = setInterval(() => {
      const now = Date.now();
      worstGap = Math.max(worstGap, now - last);
      last = now;
    }, 20);

    const started = Date.now();
    const result = await adoptMergedWorktrees({ repoPath: dir, dataDirectory: dir });
    clearInterval(ticker);

    // The fake git really ran and adoption really waited for it...
    expect(existsSync(marker)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(GIT_SLEEP_SECONDS * 1000 - 100);
    // ...without ever freezing the loop (a health check would have answered).
    expect(worstGap).toBeLessThan(500);
    // A failed git means "not a repository": same result as before.
    expect(result.scannedWorktrees).toBe(0);
    expect(result.mergedBranches).toEqual([]);
  }, 15_000);
});
