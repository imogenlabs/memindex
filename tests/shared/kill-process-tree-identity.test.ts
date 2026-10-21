import { describe, it, expect, afterAll } from 'bun:test';
import { spawn, spawnSync } from 'child_process';
import path from 'path';
import { collectDescendantIdentities } from '../../src/shared/kill-process-tree.js';
import { reapSnapshottedDescendants, snapshotDescendants, type ProcessIdentity } from '../integration/helpers/process-tree.js';
import {
  captureProcessStartToken,
  isSameProcess,
  isSameProcessName,
  __identityProbeCountForTesting,
} from '../../src/shared/process-identity.js';

const strays: Array<{ command: ReturnType<typeof spawn>; descendants: ProcessIdentity[] }> = [];

function settle(ms = 500): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function stopFixture(fixture: (typeof strays)[number]): void {
  try {
    if (process.platform === 'win32') {
      reapSnapshottedDescendants(fixture.descendants);
    } else {
      reapSnapshottedDescendants(fixture.descendants, undefined, pid => {
        try { process.kill(pid, 'SIGKILL'); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      });
    }
  } finally {
    fixture.command.kill('SIGKILL');
  }
}

afterAll(() => {
  for (const fixture of strays) stopFixture(fixture);
});

describe('descendant enumeration agrees with captureProcessStartToken', () => {
  it.if(process.platform === 'win32')('ghost test helper recognizes real CIM creation times (Windows)', async () => {
    const command = spawn('cmd.exe', ['/c', 'ping -n 60 127.0.0.1 > NUL'], {
      stdio: 'ignore', windowsHide: true,
    });
    const rootPid = command.pid!;
    const fixture = { command, descendants: [] as ProcessIdentity[] };
    strays.push(fixture);
    try {
      await settle();

      const rootToken = captureProcessStartToken(rootPid);
      if (rootToken) fixture.descendants = snapshotDescendants(rootPid, rootToken);
      expect(rootToken).toMatch(/^\d{14}\.\d{6}$/);
      expect(fixture.descendants.length).toBeGreaterThan(0);
      const verified = fixture.descendants.filter(entry => entry.startToken !== null);
      expect(verified.length).toBeGreaterThan(0);
      const reprobed = captureProcessStartToken(verified[0]!.pid);
      if (reprobed !== null) expect(reprobed).toBe(verified[0]!.startToken);
    } finally {
      stopFixture(fixture);
    }
  }, 30_000);

  it('produces tokens identical to an independent re-probe', async () => {
    const command = process.platform === 'win32'
      ? spawn('cmd.exe', ['/c', 'ping -n 60 127.0.0.1 > NUL'], { stdio: 'ignore', windowsHide: true })
      : spawn('/bin/sh', ['-c', 'sleep 60 & sleep 60 & wait'], { stdio: 'ignore' });

    const rootPid = command.pid!;
    const fixture = { command, descendants: [] as ProcessIdentity[] };
    strays.push(fixture);
    try {
      await settle();
      const rootToken = captureProcessStartToken(rootPid);
      if (rootToken) fixture.descendants = snapshotDescendants(rootPid, rootToken);

      const descendants = await collectDescendantIdentities(rootPid);
      expect(descendants.length).toBeGreaterThan(0);

      const withTokens = descendants.filter(entry => entry.startToken !== null);
      expect(withTokens.length).toBeGreaterThan(0);

      for (const entry of withTokens) {
        const reprobed = captureProcessStartToken(entry.pid);
        if (reprobed === null) continue;
        expect(reprobed).toBe(entry.startToken);
      }
    } finally {
      stopFixture(fixture);
    }
  }, 60_000);

  it('returns leaves before their ancestors', async () => {
    if (process.platform === 'win32') return;

    const command = spawn(
      '/bin/sh',
      ['-c', '/bin/sh -c "sleep 60 & wait" & wait'],
      { stdio: 'ignore' }
    );
    const rootPid = command.pid!;
    const fixture = { command, descendants: [] as ProcessIdentity[] };
    strays.push(fixture);
    try {
      await settle();
      const rootToken = captureProcessStartToken(rootPid);
      if (rootToken) fixture.descendants = snapshotDescendants(rootPid, rootToken);

      const descendants = await collectDescendantIdentities(rootPid);
      expect(descendants.length).toBeGreaterThanOrEqual(2);

      const pids = descendants.map(entry => entry.pid);
      const intermediate = pids[pids.length - 1];
      expect(descendants[0]!.pid).not.toBe(intermediate);
    } finally {
      stopFixture(fixture);
    }
  }, 30_000);
});

describe('identity revalidation never trusts the cache', () => {
  it('isSameProcess performs a fresh read on every call', () => {
    const token = captureProcessStartToken(process.pid);
    expect(token).not.toBeNull();

    const before = __identityProbeCountForTesting();
    isSameProcess(process.pid, token);
    const afterFirst = __identityProbeCountForTesting();
    isSameProcess(process.pid, token);
    const afterSecond = __identityProbeCountForTesting();

    expect(afterFirst).toBeGreaterThan(before);
    expect(afterSecond).toBeGreaterThan(afterFirst);
  });

  it('still returns the correct verdict while bypassing the cache', () => {
    const token = captureProcessStartToken(process.pid);

    expect(isSameProcess(process.pid, token)).toBe(true);
    expect(isSameProcess(process.pid, 'a-token-from-some-other-process')).toBe(false);
    expect(isSameProcess(process.pid, null)).toBe(true);
  });

  it.if(process.platform === 'win32')('the cached accessor DOES serve from cache (Windows)', () => {
    captureProcessStartToken(process.pid);

    const before = __identityProbeCountForTesting();
    captureProcessStartToken(process.pid);
    const after = __identityProbeCountForTesting();

    expect(after).toBe(before);
  });

  it.if(process.platform === 'win32')('a failed read of our own PID is not cached (Windows)', () => {
    const modulePath = path.resolve(import.meta.dir, '../../src/shared/process-identity.ts').replace(/\\/g, '/');
    const script = `
      const { captureProcessStartToken } = await import('${modulePath}');
      const saved = process.env.PATH;
      process.env.PATH = '';
      const first = captureProcessStartToken(process.pid);
      process.env.PATH = saved;
      console.log(JSON.stringify({ first, second: captureProcessStartToken(process.pid) }));
    `;
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf-8' });
    const { first, second } = JSON.parse(result.stdout.trim().split('\n').pop()!);

    expect(first).toBeNull();
    expect(second).not.toBeNull();
  });

  it.if(process.platform === 'win32')('our own token outlives the TTL (Windows)', () => {
    const token = captureProcessStartToken(process.pid);
    expect(token).not.toBeNull();

    const realNow = Date.now;
    Date.now = () => realNow() + 60 * 60 * 1000;
    try {
      const before = __identityProbeCountForTesting();
      expect(captureProcessStartToken(process.pid)).toBe(token);
      expect(__identityProbeCountForTesting()).toBe(before);
    } finally {
      Date.now = realNow;
    }
  });
});

describe('isSameProcessName (Chroma writer lock, #4239)', () => {
  it('matches a Linux comm name truncated to 15 characters', () => {
    expect(isSameProcessName('memindex-worker', 'memindex-worker-1', 'linux')).toBe(true);
    expect(isSameProcessName('python3', 'bun', 'linux')).toBe(false);
  });

  it('requires an exact match off Linux', () => {
    expect(isSameProcessName('memindex-worker', 'memindex-worker-1', 'darwin')).toBe(false);
    expect(isSameProcessName('bun', 'bun', 'win32')).toBe(true);
  });
});
