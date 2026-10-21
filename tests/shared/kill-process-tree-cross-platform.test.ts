import { describe, it, expect, afterAll } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { killProcessTree, collectDescendantIdentities } from '../../src/shared/kill-process-tree.js';
import { captureProcessStartToken } from '../../src/shared/process-identity.js';
import { isPidAlive } from '../../src/supervisor/process-registry.js';

const isWindows = process.platform === 'win32';
const strays: number[] = [];

function settle(ms = 600): Promise<void> {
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

function spawnTwoLevelTree(): ChildProcess {
  const child = isWindows
    ? spawn('cmd.exe', ['/c', 'ping -n 120 127.0.0.1 > NUL'], { stdio: 'ignore', windowsHide: true })
    : spawn('/bin/sh', ['-c', 'sleep 120 & wait'], { stdio: 'ignore' });
  if (child.pid) strays.push(child.pid);
  return child;
}

afterAll(() => {
  for (const pid of strays) {
    try { process.kill(pid, 'SIGKILL'); } catch { }
  }
});

describe('killProcessTree end-to-end on this platform', () => {
  it('discovers descendants through the production enumeration', async () => {
    const root = spawnTwoLevelTree();
    await settle();

    const descendants = await collectDescendantIdentities(root.pid!);
    expect(descendants.length).toBeGreaterThan(0);

    try { process.kill(root.pid!, 'SIGKILL'); } catch { }
  }, 60_000);

  it('kills the root AND its descendant', async () => {
    const root = spawnTwoLevelTree();
    await settle();

    const descendants = await collectDescendantIdentities(root.pid!);
    expect(descendants.length).toBeGreaterThan(0);
    const childPid = descendants[0]!.pid;

    await killProcessTree(root.pid!);

    expect(await waitUntil(() => !isPidAlive(root.pid!), 20_000)).toBe(true);
    expect(await waitUntil(() => !isPidAlive(childPid), 20_000)).toBe(true);
  }, 60_000);

  it('treats an already-dead target as success, not failure', async () => {
    const root = spawnTwoLevelTree();
    await settle();
    const pid = root.pid!;

    await killProcessTree(pid);
    expect(await waitUntil(() => !isPidAlive(pid), 20_000)).toBe(true);

    await killProcessTree(pid);
  }, 60_000);

  it('is a complete no-op when the root identity does not match', async () => {
    const root = spawnTwoLevelTree();
    await settle();

    const descendants = await collectDescendantIdentities(root.pid!);
    expect(descendants.length).toBeGreaterThan(0);
    const childPid = descendants[0]!.pid;

    await killProcessTree(root.pid!, { expectedStartToken: 'not-this-processes-start-token' });
    await settle(1_000);

    expect(isPidAlive(root.pid!)).toBe(true);
    expect(isPidAlive(childPid)).toBe(true);

    try { process.kill(root.pid!, 'SIGKILL'); } catch { }
    try { process.kill(childPid, 'SIGKILL'); } catch { }
  }, 60_000);

  it('still kills when the supplied root identity matches', async () => {
    const root = spawnTwoLevelTree();
    await settle();

    const descendants = await collectDescendantIdentities(root.pid!);
    expect(descendants.length).toBeGreaterThan(0);
    const childPid = descendants[0]!.pid;

    const token = captureProcessStartToken(root.pid!);
    expect(token).not.toBeNull();

    await killProcessTree(root.pid!, { expectedStartToken: token });

    expect(await waitUntil(() => !isPidAlive(root.pid!), 20_000)).toBe(true);
    expect(await waitUntil(() => !isPidAlive(childPid), 20_000)).toBe(true);
  }, 60_000);
});
