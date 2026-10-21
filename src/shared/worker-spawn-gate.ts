import { dirname, join } from 'path';
import { mkdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'fs';
import { resolveDataDir } from './paths.js';
import { logger } from '../utils/logger.js';

export const SPAWN_LOCK_STALE_MS = 90_000;

const SPAWN_LOCK_REFRESH_MS = SPAWN_LOCK_STALE_MS / 3;

const SPAWN_LOCK_RETRY_MS = 250;

function getSpawnLockPath(): string {
  return join(resolveDataDir(), 'spawn.lock');
}

function readLockHolderPid(lockPath: string): number | null {
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf-8')) as { pid?: unknown };
    if (typeof lock.pid !== 'number' || !Number.isInteger(lock.pid) || lock.pid <= 0) {
      return null;
    }
    return lock.pid;
  } catch {
    return null;
  }
}

function isPidAlive(pid: number | null): boolean | null {
  if (pid === null) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM') return true;
    return false;
  }
}

export function acquireSpawnLock(): boolean {
  const lockPath = getSpawnLockPath();
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(dirname(lockPath), { recursive: true });
      writeFileSync(lockPath, payload, { flag: 'wx' });
      return true;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        logger.warn('SYSTEM', 'Spawn lock write failed for a non-contention reason; failing open (spawning unlocked)', { lockPath, code }, err);
        return true;
      }
      if (attempt > 0) {
        return false;
      }

      let mtimeMs: number;
      try {
        mtimeMs = statSync(lockPath).mtimeMs;
      } catch {
        continue;
      }

      const breakPid = readLockHolderPid(lockPath);
      let breakContent: string | null = null;
      if (breakPid === null) {
        try {
          breakContent = readFileSync(lockPath, 'utf-8');
        } catch {
          continue;
        }
      }

      const mtimeFresh = Date.now() - mtimeMs <= SPAWN_LOCK_STALE_MS;
      if (mtimeFresh && isPidAlive(breakPid) !== false) {
        return false;
      }

      let recheckedMtimeMs: number;
      try {
        recheckedMtimeMs = statSync(lockPath).mtimeMs;
      } catch {
        continue;
      }
      if (recheckedMtimeMs !== mtimeMs) {
        return false;
      }

      if (breakPid !== null) {
        if (readLockHolderPid(lockPath) !== breakPid) {
          return false;
        }
      } else {
        try {
          if (readFileSync(lockPath, 'utf-8') !== breakContent) {
            return false;
          }
        } catch {
          continue;
        }
      }

      try {
        unlinkSync(lockPath);
      } catch {
        return false;
      }
    }
  }
  return false;
}

export function releaseSpawnLock(): void {
  const lockPath = getSpawnLockPath();
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf-8')) as { pid?: unknown };
    if (lock.pid !== process.pid) return;
    unlinkSync(lockPath);
  } catch {
  }
}

export async function holdSpawnLock(
  waitMs: number,
  refreshEveryMs: number = SPAWN_LOCK_REFRESH_MS,
): Promise<(() => void) | null> {
  const giveUpAt = Date.now() + waitMs;
  while (!acquireSpawnLock()) {
    if (Date.now() >= giveUpAt) return null;
    await new Promise((resolve) => setTimeout(resolve, SPAWN_LOCK_RETRY_MS));
  }
  const refresh = setInterval(refreshOwnSpawnLock, refreshEveryMs);
  refresh.unref();
  return () => {
    clearInterval(refresh);
    releaseSpawnLock();
  };
}

function refreshOwnSpawnLock(): void {
  const lockPath = getSpawnLockPath();
  try {
    if (readLockHolderPid(lockPath) !== process.pid) return;
    const now = new Date();
    utimesSync(lockPath, now, now);
  } catch {
  }
}
