import { describe, it, expect, afterAll, afterEach, mock } from 'bun:test';
import { spawn, execFileSync } from 'child_process';

import * as realProcessIdentity from '../../src/shared/process-identity.js';
const realIdentitySnapshot = { ...realProcessIdentity };

const forcedReuse = new Set<number>();

const probeSeesReplacement = new Map<number, string>();
const tokenReadableChecks = new Map<number, number>();

mock.module('../../src/shared/process-identity.js', () => ({
  ...realIdentitySnapshot,
  hasMatchingProcessStartToken: (pid: number, token: string) => {
    const remaining = tokenReadableChecks.get(pid);
    if (remaining === 0) return false;
    if (remaining !== undefined) tokenReadableChecks.set(pid, remaining - 1);
    return realIdentitySnapshot.hasMatchingProcessStartToken(pid, token);
  },
  captureProcessStartToken: (pid: number) =>
    probeSeesReplacement.get(pid) ?? realIdentitySnapshot.captureProcessStartToken(pid),
  isSameProcess: (pid: number, token: string | null) => {
    if (forcedReuse.has(pid)) return false;
    const replacement = probeSeesReplacement.get(pid);
    if (replacement !== undefined) {
      if (token === null) return true;
      return token === replacement;
    }
    return realIdentitySnapshot.isSameProcess(pid, token);
  },
}));

const { killProcessTree } = await import('../../src/shared/kill-process-tree.js');
const { isPidAlive } = await import('../../src/supervisor/process-registry.js');

const isPosix = process.platform !== 'win32';
const strays: number[] = [];

function settle(ms = 500): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await settle(50);
  }
  return predicate();
}

function spawnTermProofChild(): { rootPid: number } {
  const child = spawn(
    '/bin/sh',
    ['-c', `/bin/sh -c "trap '' TERM; while :; do sleep 1; done" & wait`],
    { stdio: 'ignore' }
  );
  const rootPid = child.pid!;
  strays.push(rootPid);
  return { rootPid };
}

function spawnTermKillableChild(): { rootPid: number } {
  const child = spawn('/bin/sh', ['-c', 'sleep 300 & wait'], { stdio: 'ignore' });
  const rootPid = child.pid!;
  strays.push(rootPid);
  return { rootPid };
}

function directChildOf(rootPid: number): number {
  const out = execFileSync('pgrep', ['-P', String(rootPid)], { encoding: 'utf-8' });
  const pids = out.split('\n').map(l => Number.parseInt(l.trim(), 10)).filter(n => Number.isFinite(n) && n > 0);
  if (pids.length === 0) throw new Error(`fixture has no direct child of ${rootPid}`);
  return pids[0]!;
}

afterEach(() => {
  forcedReuse.clear();
  probeSeesReplacement.clear();
});

afterAll(async () => {
  for (const pid of strays) {
    try { process.kill(pid, 'SIGKILL'); } catch { }
  }
  mock.module('../../src/shared/process-identity.js', () => realIdentitySnapshot);
});

describe.if(isPosix)('killProcessTree revalidates descendant identity before SIGKILL', () => {

  it('kills a descendant whose identity is UNCHANGED', async () => {
    const { rootPid } = spawnTermProofChild();
    await settle();
    const termProof = directChildOf(rootPid);

    process.kill(termProof, 'SIGTERM');
    await settle(300);
    expect(isPidAlive(termProof)).toBe(true);

    await killProcessTree(rootPid);

    const died = await waitUntil(() => !isPidAlive(termProof), 10_000);
    expect(died).toBe(true);
  }, 30_000);

  it('SKIPS a descendant whose PID was reused since the scan', async () => {
    const { rootPid } = spawnTermProofChild();
    await settle();
    const bystander = directChildOf(rootPid);

    forcedReuse.add(bystander);

    await killProcessTree(rootPid);
    await settle(1_000);

    expect(isPidAlive(bystander)).toBe(true);

    try { process.kill(bystander, 'SIGKILL'); } catch { }
  }, 30_000);
});

describe.if(isPosix)('killProcessTree revalidates identity before the INITIAL signal', () => {

  for (const mode of ['graceful', 'immediate'] as const) {
    const opts = mode === 'immediate' ? { signalMode: 'immediate' as const } : {};

    it(`[${mode}] signals a descendant whose identity is UNCHANGED`, async () => {
      const { rootPid } = spawnTermKillableChild();
      await settle();
      const target = directChildOf(rootPid);
      expect(isPidAlive(target)).toBe(true);

      await killProcessTree(rootPid, opts);

      const died = await waitUntil(() => !isPidAlive(target), 10_000);
      expect(died).toBe(true);
    }, 30_000);

    it(`[${mode}] SKIPS a descendant whose PID was reused since enumeration`, async () => {
      const { rootPid } = spawnTermKillableChild();
      await settle();
      const bystander = directChildOf(rootPid);
      expect(isPidAlive(bystander)).toBe(true);

      forcedReuse.add(bystander);

      await killProcessTree(rootPid, opts);
      await settle(1_000);

      expect(isPidAlive(bystander)).toBe(true);

      try { process.kill(bystander, 'SIGKILL'); } catch { }
    }, 30_000);
  }
});

describe.if(isPosix)('killProcessTree refuses a ROOT whose PID was reused', () => {

  it('kills the tree when the root token still matches', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const child = directChildOf(rootPid);
    const token = realIdentitySnapshot.captureProcessStartToken(rootPid);

    await killProcessTree(rootPid, { expectedStartToken: token });

    expect(await waitUntil(() => !isPidAlive(rootPid), 10_000)).toBe(true);
    expect(await waitUntil(() => !isPidAlive(child), 10_000)).toBe(true);
  }, 30_000);

  it('is a complete no-op when the root token differs', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const child = directChildOf(rootPid);

    await killProcessTree(rootPid, { expectedStartToken: 'stale-token-from-a-dead-process' });
    await settle(1_000);

    expect(isPidAlive(rootPid)).toBe(true);
    expect(isPidAlive(child)).toBe(true);

    try { process.kill(rootPid, 'SIGKILL'); } catch { }
    try { process.kill(child, 'SIGKILL'); } catch { }
  }, 30_000);
});

describe.if(isPosix)('killProcessTree is root-safe BY DEFAULT, with no token passed', () => {

  it('kills the tree when the root identity is intact (no token passed)', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const child = directChildOf(rootPid);

    await killProcessTree(rootPid);

    expect(await waitUntil(() => !isPidAlive(rootPid), 10_000)).toBe(true);
    expect(await waitUntil(() => !isPidAlive(child), 10_000)).toBe(true);
  }, 30_000);

  it('does NOT signal a reused root when no token was passed', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const child = directChildOf(rootPid);

    forcedReuse.add(rootPid);

    await killProcessTree(rootPid);
    await settle(1_000);

    expect(isPidAlive(rootPid)).toBe(true);
    expect(isPidAlive(child)).toBe(true);

    try { process.kill(rootPid, 'SIGKILL'); } catch { }
    try { process.kill(child, 'SIGKILL'); } catch { }
  }, 30_000);

  it('does NOT signal a reused root in immediate mode either', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const child = directChildOf(rootPid);

    forcedReuse.add(rootPid);

    await killProcessTree(rootPid, { signalMode: 'immediate' });
    await settle(1_000);

    expect(isPidAlive(rootPid)).toBe(true);
    expect(isPidAlive(child)).toBe(true);

    try { process.kill(rootPid, 'SIGKILL'); } catch { }
    try { process.kill(child, 'SIGKILL'); } catch { }
  }, 30_000);
});

describe.if(isPosix)('descendant identity comes from the discovering observation', () => {

  it('does NOT signal a descendant whose probe disagrees with the table read', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const bystander = directChildOf(rootPid);
    expect(isPidAlive(bystander)).toBe(true);

    probeSeesReplacement.set(bystander, 'token-of-an-unrelated-replacement-process');

    await killProcessTree(rootPid);
    await settle(1_000);

    expect(isPidAlive(bystander)).toBe(true);

    try { process.kill(bystander, 'SIGKILL'); } catch { }
  }, 30_000);

  it('still signals a descendant when table and probe agree', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const target = directChildOf(rootPid);
    expect(isPidAlive(target)).toBe(true);

    await killProcessTree(rootPid);

    expect(await waitUntil(() => !isPidAlive(target), 10_000)).toBe(true);
  }, 30_000);
});

describe.if(isPosix)('a caller-supplied token beats self-capture for a DEAD pid', () => {

  it('SKIPS the kill when the spawn-time token no longer matches', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const child = directChildOf(rootPid);

    probeSeesReplacement.set(rootPid, 'token-of-whatever-now-owns-this-pid');

    await killProcessTree(rootPid, { expectedStartToken: 'token-captured-while-the-child-was-alive' });
    await settle(1_000);

    expect(isPidAlive(rootPid)).toBe(true);
    expect(isPidAlive(child)).toBe(true);

    try { process.kill(rootPid, 'SIGKILL'); } catch { }
    try { process.kill(child, 'SIGKILL'); } catch { }
  }, 30_000);

  it('still kills when the spawn-time token matches the live process', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const child = directChildOf(rootPid);

    const token = realIdentitySnapshot.captureProcessStartToken(rootPid);
    expect(token).not.toBeNull();

    await killProcessTree(rootPid, { expectedStartToken: token });

    expect(await waitUntil(() => !isPidAlive(rootPid), 10_000)).toBe(true);
    expect(await waitUntil(() => !isPidAlive(child), 10_000)).toBe(true);
  }, 30_000);
});

describe.if(isPosix)('killProcessTree with requireStartToken needs a readable, matching token', () => {
  afterEach(() => {
    tokenReadableChecks.clear();
  });

  async function expectNoSignals(expectedStartToken: string | null | undefined, readableChecks?: number) {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const childPid = directChildOf(rootPid);
    const token = expectedStartToken === undefined
      ? realIdentitySnapshot.captureProcessStartToken(rootPid)
      : expectedStartToken;
    if (readableChecks !== undefined) tokenReadableChecks.set(rootPid, readableChecks);

    await killProcessTree(rootPid, { expectedStartToken: token, requireStartToken: true });
    await settle(500);

    expect(isPidAlive(rootPid)).toBe(true);
    expect(isPidAlive(childPid)).toBe(true);
    for (const pid of [rootPid, childPid]) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* fine */ }
    }
  }

  it('kills the tree when every token matches', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const childPid = directChildOf(rootPid);
    const token = realIdentitySnapshot.captureProcessStartToken(rootPid);

    await killProcessTree(rootPid, { expectedStartToken: token, requireStartToken: true });

    expect(await waitUntil(() => !isPidAlive(rootPid) && !isPidAlive(childPid), 10_000)).toBe(true);
  }, 30_000);

  it('sends no signal when the expected token is missing', () => expectNoSignals(null), 30_000);

  it('sends no signal when the current token is unreadable', () => expectNoSignals(undefined, 0), 30_000);

  it('sends no signal, to the root or its children, when the token becomes unreadable during descendant discovery',
    () => expectNoSignals(undefined, 1), 30_000);

  it('skips a descendant whose token is unreadable', async () => {
    const { rootPid } = spawnTermKillableChild();
    await settle();
    const childPid = directChildOf(rootPid);
    const token = realIdentitySnapshot.captureProcessStartToken(rootPid);
    tokenReadableChecks.set(childPid, 0);

    await killProcessTree(rootPid, { expectedStartToken: token, requireStartToken: true });

    expect(await waitUntil(() => !isPidAlive(rootPid), 10_000)).toBe(true);
    expect(isPidAlive(childPid)).toBe(true);
    try { process.kill(childPid, 'SIGKILL'); } catch { /* fine */ }
  }, 30_000);
});

describe('isSameProcess fallback semantics', () => {
  const { isSameProcess, captureProcessStartToken } = realIdentitySnapshot;

  it('proceeds when no token was captured at snapshot time', () => {
    expect(isSameProcess(process.pid, null)).toBe(true);
  });

  it('proceeds when the token matches', () => {
    const token = captureProcessStartToken(process.pid);
    expect(token).not.toBeNull();
    expect(isSameProcess(process.pid, token)).toBe(true);
  });

  it('refuses only when a readable token genuinely differs', () => {
    expect(isSameProcess(process.pid, 'definitely-not-this-processes-start-token')).toBe(false);
  });
});
