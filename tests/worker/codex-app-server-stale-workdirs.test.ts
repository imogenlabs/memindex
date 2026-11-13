import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as clientModule from '../../src/services/worker/CodexAppServerClient.js';
import { removeTree, removeTreeAsync } from '../../src/shared/safe-remove.js';

const prefix = 'memindex-codex-app-server-';
interface SweepOptions {
  baseDir: string;
  isPidAlive?: (pid: number) => boolean | null;
  removeRoot?: (root: string, within: string) => Promise<void>;
}

async function sweep(options: SweepOptions): Promise<string[]> {
  expect(clientModule).toHaveProperty('sweepStaleAppServerWorkdirs', expect.any(Function));
  return (clientModule as unknown as { sweepStaleAppServerWorkdirs(options: SweepOptions): Promise<string[]> })
    .sweepStaleAppServerWorkdirs(options);
}

let baseDir: string;
beforeEach(() => { baseDir = mkdtempSync(join(tmpdir(), 'memindex-stale-runtime-')); });
afterEach(() => { removeTree(baseDir, tmpdir()); });

function root(name: string, owner?: unknown): string {
  const path = join(baseDir, name);
  mkdirSync(path);
  writeFileSync(join(path, 'keep-or-remove.txt'), 'private runtime fixture');
  if (owner !== undefined) writeFileSync(join(path, 'owner.json'), JSON.stringify(owner));
  return path;
}
const owned = (pid: number, startToken: string | null = null) => ({ version: 1, pid, startToken });

describe('stale Codex private runtimes', () => {
  it('removes a proven dead owned runtime and retains a live owner', async () => {
    const dead = root(prefix + 'dead', owned(91001, 'old'));
    const live = root(prefix + 'live', owned(91002, 'current'));
    const removed = await sweep({ baseDir, isPidAlive: pid => pid === 91002 });
    expect(removed).toEqual([dead]);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
  });

  it('retains every live or unknown PID even when its recorded start token differs', async () => {
    const mismatched = root(prefix + 'reused', owned(91003, 'previous-process'));
    const unavailable = root(prefix + 'unavailable', owned(91004, 'previous-process'));
    const unrecorded = root(prefix + 'no-token', owned(91005));
    const unknown = root(prefix + 'unknown-state', owned(91006, 'previous-process'));
    const removed = await sweep({ baseDir, isPidAlive: pid => pid === 91006 ? null : true });
    expect(removed).toEqual([]);
    for (const retained of [mismatched, unavailable, unrecorded, unknown]) expect(existsSync(retained)).toBe(true);
  });

  it('retains unknown legacy roots, malformed metadata, symlinks and other prefixes', async () => {
    const legacy = root(prefix + 'legacy');
    const unknownVersion = root(prefix + 'unknown-version', { version: 2, pid: 91007 });
    const malformed = root(prefix + 'malformed', { version: 1, pid: -1 });
    const pidOnly = root(prefix + 'pid-only', { pid: 91007 });
    const other = root('other-private-runtime', owned(91007));
    const target = root('linked-target', owned(91007));
    const linked = join(baseDir, prefix + 'linked');
    symlinkSync(target, linked, process.platform === 'win32' ? 'junction' : 'dir');
    const probed: number[] = [];
    expect(await sweep({ baseDir, isPidAlive: pid => {
      probed.push(pid);
      return false;
    } })).toEqual([]);
    expect(probed).toEqual([]);
    for (const retained of [legacy, unknownVersion, malformed, pidOnly, other, target, linked]) {
      expect(existsSync(retained)).toBe(true);
    }
  });

  it('isolates a failed deletion and awaits deletions sequentially', async () => {
    const locked = root(prefix + 'locked', owned(91008));
    const free = root(prefix + 'free', owned(91009));
    let active = 0;
    let peak = 0;
    const removed = await sweep({
      baseDir,
      isPidAlive: () => false,
      removeRoot: async (path, within) => {
        active += 1;
        peak = Math.max(peak, active);
        try {
          await new Promise(resolve => setImmediate(resolve));
          if (path === locked) throw new Error('runtime remains locked');
          await removeTreeAsync(path, within);
        } finally { active -= 1; }
      },
    });
    expect(removed).toEqual([free]);
    expect(peak).toBe(1);
    expect(existsSync(locked)).toBe(true);
    expect(existsSync(free)).toBe(false);
  });

  it('does not delete when the owner identity cannot be read', async () => {
    const retained = root(prefix + 'probe-failure', owned(91010, 'old'));
    expect(await sweep({ baseDir, isPidAlive: () => { throw new Error('probe unavailable'); } })).toEqual([]);
    expect(existsSync(retained)).toBe(true);
  });
});
