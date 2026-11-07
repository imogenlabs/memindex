import { describe, it, expect } from 'bun:test';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  killProcessTree,
  collectDescendantPids,
  ProcessTreeKillError,
} from '../../src/shared/kill-process-tree.js';
import { isPidAlive } from '../../src/supervisor/process-registry.js';

const isPosix = process.platform !== 'win32';

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return predicate();
}

function spawnTwoLevelTree(): { rootPid: number } {
  const child = spawn('/bin/sh', ['-c', 'sleep 300 & sleep 300 & wait'], {
    stdio: 'ignore',
    detached: false,
  });
  return { rootPid: child.pid! };
}

function settle(ms = 500): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// A shell that touches `marker` when it gets SIGTERM. It waits with the `wait`
// builtin, which a signal interrupts at once, so the trap runs inside the
// 500 ms grace before SIGKILL even on a busy machine; and it reports when the
// trap is installed, so the signal never arrives before the trap does.
async function spawnTrapShell(marker: string): Promise<number> {
  const ready = `${marker}.ready`;
  const child = spawn(
    '/bin/sh',
    ['-c', `trap 'touch "${marker}"; exit 0' TERM; touch "${ready}"; while :; do sleep 300 & wait $!; done`],
    { stdio: 'ignore' }
  );
  const installed = await waitUntil(() => fs.existsSync(ready), 10_000);
  fs.rmSync(ready, { force: true });
  expect(installed).toBe(true);
  return child.pid!;
}

describe.if(isPosix)('killProcessTree signal modes', () => {
  it("'immediate' reaps the whole tree without sending SIGTERM (#3378)", async () => {
    const { rootPid } = spawnTwoLevelTree();
    await settle();

    const descendants = await collectDescendantPids(rootPid);
    expect(descendants.length).toBeGreaterThan(0);

    await killProcessTree(rootPid, { signalMode: 'immediate' });

    const allGone = await waitUntil(
      () => !isPidAlive(rootPid) && descendants.every(pid => !isPidAlive(pid)),
      10_000
    );
    expect(allGone).toBe(true);
  }, 30_000);

  it("'graceful' (default) also reaps the whole tree", async () => {
    const { rootPid } = spawnTwoLevelTree();
    await settle();

    const descendants = await collectDescendantPids(rootPid);
    expect(descendants.length).toBeGreaterThan(0);

    await killProcessTree(rootPid);

    const allGone = await waitUntil(
      () => !isPidAlive(rootPid) && descendants.every(pid => !isPidAlive(pid)),
      10_000
    );
    expect(allGone).toBe(true);
  }, 30_000);

  it('is not an error when the target is already gone', async () => {
    const { rootPid } = spawnTwoLevelTree();
    await settle();
    await killProcessTree(rootPid, { signalMode: 'immediate' });
    await waitUntil(() => !isPidAlive(rootPid), 10_000);

    await killProcessTree(rootPid, { signalMode: 'immediate' });
  }, 30_000);
});

describe.if(isPosix)('the #3378 invariant is enforced, not just documented', () => {
  it("'immediate' never delivers SIGTERM to the root", async () => {
    const marker = path.join(
      os.tmpdir(),
      `memindex-sigterm-marker-${process.pid}-${Date.now()}`
    );

    const rootPid = await spawnTrapShell(marker);

    await killProcessTree(rootPid, { signalMode: 'immediate' });
    await waitUntil(() => !isPidAlive(rootPid), 10_000);
    // A trap that fired would have touched the marker before the shell exited.
    await settle(250);

    const trapFired = fs.existsSync(marker);
    fs.rmSync(marker, { force: true });

    expect(trapFired).toBe(false);
  }, 30_000);

  it("'graceful' DOES deliver SIGTERM — proving the marker works", async () => {
    const marker = path.join(
      os.tmpdir(),
      `memindex-sigterm-control-${process.pid}-${Date.now()}`
    );

    const rootPid = await spawnTrapShell(marker);

    await killProcessTree(rootPid);
    await waitUntil(() => !isPidAlive(rootPid), 10_000);

    const trapFired = await waitUntil(() => fs.existsSync(marker), 5_000);
    fs.rmSync(marker, { force: true });

    expect(trapFired).toBe(true);
  }, 30_000);
});

describe('ProcessTreeKillError', () => {
  it('carries the pid so callers can report which kill failed', () => {
    const error = new ProcessTreeKillError(4242, 'taskkill failed');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ProcessTreeKillError');
    expect(error.pid).toBe(4242);
  });
});
