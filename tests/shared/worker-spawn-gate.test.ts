import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import * as fs from 'fs';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import '../../src/shared/paths.js';

const ORIGINAL_DATA_DIR = process.env.MEMINDEX_DATA_DIR;

async function importGateFresh() {
  return import(`../../src/shared/worker-spawn-gate.js?spawn-gate=${Date.now()}-${Math.random()}`);
}

describe('worker-spawn-gate — cross-launcher spawn lockfile', () => {
  let tempDir: string;
  let lockPath: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-spawn-gate-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    lockPath = join(tempDir, 'spawn.lock');
  });

  afterEach(() => {
    if (ORIGINAL_DATA_DIR === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = ORIGINAL_DATA_DIR;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('second acquire fails while the lock is held', async () => {
    const { acquireSpawnLock } = await importGateFresh();

    expect(acquireSpawnLock()).toBe(true);
    expect(existsSync(lockPath)).toBe(true);

    expect(acquireSpawnLock()).toBe(false);

    const lock = JSON.parse(readFileSync(lockPath, 'utf-8'));
    expect(lock.pid).toBe(process.pid);
  });

  it('breaks a stale lock (mtime backdated >90s) and re-acquires', async () => {
    const { acquireSpawnLock } = await importGateFresh();

    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, startedAt: new Date(Date.now() - 91_000).toISOString() })
    );
    const past = new Date(Date.now() - 91_000);
    utimesSync(lockPath, past, past);

    expect(acquireSpawnLock()).toBe(true);

    const lock = JSON.parse(readFileSync(lockPath, 'utf-8'));
    expect(lock.pid).toBe(process.pid);
  });

  it('honors a lock just inside the 90s staleness boundary', async () => {
    const { acquireSpawnLock } = await importGateFresh();

    const foreignPayload = JSON.stringify({
      pid: process.pid,
      startedAt: new Date(Date.now() - 89_000).toISOString(),
    });
    writeFileSync(lockPath, foreignPayload);
    const past = new Date(Date.now() - 89_000);
    utimesSync(lockPath, past, past);

    expect(acquireSpawnLock()).toBe(false);

    expect(readFileSync(lockPath, 'utf-8')).toBe(foreignPayload);
  });

  it('breaks a fresh-mtime lock whose holder PID is dead (#3300)', async () => {
    const { acquireSpawnLock } = await importGateFresh();

    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, startedAt: new Date().toISOString() })
    );
    const recent = new Date();
    utimesSync(lockPath, recent, recent);

    expect(acquireSpawnLock()).toBe(true);

    const lock = JSON.parse(readFileSync(lockPath, 'utf-8'));
    expect(lock.pid).toBe(process.pid);
  });

  it('does not unlink a same-mtimeMs replacement lock (ownership recheck)', async () => {
    const { acquireSpawnLock } = await importGateFresh();

    const staleMtime = new Date(Date.now() - 1_000);
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, startedAt: staleMtime.toISOString() })
    );
    utimesSync(lockPath, staleMtime, staleMtime);

    const replacementPayload = JSON.stringify({
      pid: process.pid + 1,
      startedAt: new Date().toISOString(),
    });

    const realStatSync = fs.statSync.bind(fs);
    let lockStatCalls = 0;
    const wrapped = spyOn(fs, 'statSync').mockImplementation(((path, options) => {
      if (String(path) === lockPath) {
        lockStatCalls += 1;
        if (lockStatCalls === 2) {
          writeFileSync(lockPath, replacementPayload);
          utimesSync(lockPath, staleMtime, staleMtime);
        }
      }
      return options === undefined
        ? realStatSync(path)
        : realStatSync(path, options as never);
    }) as typeof fs.statSync);

    try {
      expect(acquireSpawnLock()).toBe(false);
      expect(readFileSync(lockPath, 'utf-8')).toBe(replacementPayload);
      expect(lockStatCalls).toBeGreaterThanOrEqual(1);
    } finally {
      wrapped.mockRestore();
    }
  });

  it('release is owner-only: a foreign lock survives releaseSpawnLock', async () => {
    const { releaseSpawnLock } = await importGateFresh();

    const foreignPayload = JSON.stringify({
      pid: process.pid + 1,
      startedAt: new Date().toISOString(),
    });
    writeFileSync(lockPath, foreignPayload);

    releaseSpawnLock();

    expect(existsSync(lockPath)).toBe(true);
    expect(readFileSync(lockPath, 'utf-8')).toBe(foreignPayload);
  });

  it('release after own acquire removes the lock file (and it can be re-acquired)', async () => {
    const { acquireSpawnLock, releaseSpawnLock } = await importGateFresh();

    expect(acquireSpawnLock()).toBe(true);
    expect(existsSync(lockPath)).toBe(true);

    releaseSpawnLock();
    expect(existsSync(lockPath)).toBe(false);

    expect(acquireSpawnLock()).toBe(true);
  });
});

describe('worker-spawn-gate — holdSpawnLock (a long hold, e.g. the installer overwrite)', () => {
  let tempDir: string;
  let lockPath: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-spawn-hold-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    lockPath = join(tempDir, 'spawn.lock');
  });

  afterEach(() => {
    if (ORIGINAL_DATA_DIR === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = ORIGINAL_DATA_DIR;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('keeps the held lock fresh, so the staleness breaker never hands it to a launcher', async () => {
    const { acquireSpawnLock, holdSpawnLock } = await importGateFresh();

    const release = await holdSpawnLock(0, 20);
    expect(release).not.toBeNull();
    const longAgo = new Date(Date.now() - 5 * 60_000);
    utimesSync(lockPath, longAgo, longAgo);
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(acquireSpawnLock()).toBe(false);
    expect(JSON.parse(readFileSync(lockPath, 'utf-8')).pid).toBe(process.pid);

    release!();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('waits for a launcher that is mid-spawn to release the lock', async () => {
    const { holdSpawnLock } = await importGateFresh();
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    setTimeout(() => rmSync(lockPath, { force: true }), 100);

    const release = await holdSpawnLock(5_000);
    expect(release).not.toBeNull();
    release!();
  });

  it('gives up after waitMs and leaves the other launcher its lock', async () => {
    const { holdSpawnLock } = await importGateFresh();
    const holderPayload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
    writeFileSync(lockPath, holderPayload);

    expect(await holdSpawnLock(300)).toBeNull();
    expect(readFileSync(lockPath, 'utf-8')).toBe(holderPayload);
  });
});
