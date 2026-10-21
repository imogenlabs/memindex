import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';

const adoptionModule = join(import.meta.dir, '../../src/services/infrastructure/WorktreeAdoption.ts');
const posixOnly = it.skipIf(process.platform === 'win32');

interface AdoptionRun { worstGap: number; elapsed: number; scanned: number; merged: string[] }

describe('worktree adoption with a misbehaving git', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'memindex-slow-git-'));
  });

  afterEach(() => {
    const helperPid = join(dir, 'helper.pid');
    if (existsSync(helperPid)) {
      try { process.kill(Number(readFileSync(helperPid, 'utf8').trim())); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  });

  function runAdoptionWithFakeGit(fakeGit: string): AdoptionRun {
    const gitPath = join(dir, 'git');
    writeFileSync(gitPath, fakeGit);
    chmodSync(gitPath, 0o755);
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
      process.exit(0);
    `;
    const child = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}` },
      timeout: 60_000,
    });
    const line = child.stdout.trim().split('\n').pop() ?? '';
    return JSON.parse(line) as AdoptionRun;
  }

  posixOnly('keeps the event loop responsive while git runs', () => {
    const marker = join(dir, 'git-was-called');
    const out = runAdoptionWithFakeGit(`#!/bin/sh\nsleep 2\ntouch '${marker}'\nexit 1\n`);

    expect(existsSync(marker)).toBe(true);
    expect(out.elapsed).toBeGreaterThanOrEqual(1900);
    expect(out.worstGap).toBeLessThan(500);
    expect(out.scanned).toBe(0);
    expect(out.merged).toEqual([]);
  }, 30_000);

  posixOnly('gives up at the timeout when a helper keeps git\'s output open', () => {
    const out = runAdoptionWithFakeGit(
      `#!/bin/sh\nsleep 120 &\necho $! > '${join(dir, 'helper.pid')}'\nexit 0\n`
    );
    expect(out.elapsed).toBeGreaterThanOrEqual(14_000);
    expect(out.elapsed).toBeLessThan(25_000);
    expect(out.worstGap).toBeLessThan(500);
    expect(out.scanned).toBe(0);
  }, 60_000);
});
