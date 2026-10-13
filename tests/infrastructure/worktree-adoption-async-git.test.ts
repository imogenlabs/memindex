// SPDX-License-Identifier: Apache-2.0
//
// AMEM-5 (upstream #4741): worktree adoption ran git with spawnSync, which froze
// the whole worker, health checks included, for as long as git took. Sessions
// then killed and restarted the worker in a loop. A fake git that sleeps proves
// the event loop keeps running while adoption waits on it.
//
// Adoption runs in a child process started with the fake git first on PATH:
// Bun's spawnSync resolves programs from the PATH the process started with, so
// changing PATH inside the test would let the old blocking code dodge the fake.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const GIT_SLEEP_SECONDS = 2;
const adoptionModule = join(import.meta.dir, '../../src/services/infrastructure/WorktreeAdoption.ts');

describe('worktree adoption with a slow git', () => {
  let dir: string;
  let marker: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agent-mem-slow-git-'));
    marker = join(dir, 'git-was-called');
    const fakeGit = join(dir, 'git');
    writeFileSync(fakeGit, `#!/bin/sh\nsleep ${GIT_SLEEP_SECONDS}\ntouch '${marker}'\nexit 1\n`);
    chmodSync(fakeGit, 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the event loop responsive while git runs', () => {
    const script = `
      import { adoptMergedWorktrees } from ${JSON.stringify(adoptionModule)};
      let last = Date.now();
      let worstGap = 0;
      const ticker = setInterval(() => {
        const now = Date.now();
        worstGap = Math.max(worstGap, now - last);
        last = now;
      }, 20);
      const started = Date.now();
      const result = await adoptMergedWorktrees({ repoPath: ${JSON.stringify(dir)}, dataDirectory: ${JSON.stringify(dir)} });
      clearInterval(ticker);
      // A freeze that lasts the whole run allows no tick at all, so count the
      // time since the last tick too.
      worstGap = Math.max(worstGap, Date.now() - last);
      console.log(JSON.stringify({ worstGap, elapsed: Date.now() - started, scanned: result.scannedWorktrees, merged: result.mergedBranches }));
    `;
    const child = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` },
      timeout: 30_000,
    });
    const line = child.stdout.trim().split('\n').pop() ?? '';
    const out = JSON.parse(line) as { worstGap: number; elapsed: number; scanned: number; merged: string[] };

    // The fake git really ran and adoption really waited for it...
    expect(existsSync(marker)).toBe(true);
    expect(out.elapsed).toBeGreaterThanOrEqual(GIT_SLEEP_SECONDS * 1000 - 100);
    // ...without freezing the loop (a health check would have answered).
    expect(out.worstGap).toBeLessThan(500);
    // A failed git means "not a repository": same result as before.
    expect(out.scanned).toBe(0);
    expect(out.merged).toEqual([]);
  }, 30_000);
});
