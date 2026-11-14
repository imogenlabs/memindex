import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { logger } from '../utils/logger.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';

export const UTC_START_TOKEN_PREFIX = 'utc:';

export function withUtcStartTokenPrefix(rawToken: string): string {
  return `${UTC_START_TOKEN_PREFIX}${rawToken}`;
}

const WINDOWS_START_TOKEN_CACHE_TTL_MS = 5_000;
const windowsStartTokenCache = new Map<number, { token: string | null; capturedAtMs: number }>();

let rawProbeCount = 0;
export function __identityProbeCountForTesting(): number {
  return rawProbeCount;
}

export function startTokenFromSpawnResult(
  source: string,
  pid: number,
  result: { status: number | null; stdout?: unknown }
): string | null {
  if (result.status !== 0) return null;
  if (typeof result.stdout !== 'string') {
    logger.warn('SYSTEM', 'captureProcessStartToken: start-token probe returned no stdout', {
      pid,
      source,
      status: result.status
    });
    return null;
  }
  const trimmed = result.stdout.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function queryWindowsCreationDate(pid: number): string | null {
  rawProbeCount += 1;
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter \"ProcessId=${pid}\").CreationDate.ToString('yyyyMMddHHmmss.ffffff')`
    ],
    {
      encoding: 'utf-8',
      timeout: 5000,
      windowsHide: true,
      env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C', TZ: 'UTC' }
    }
  );
  return startTokenFromSpawnResult('powershell-cim', pid, result);
}

function captureWindowsStartToken(pid: number, bypassCache = false): string | null {
  if (!bypassCache) {
    const cached = windowsStartTokenCache.get(pid);
    if (cached && (pid === process.pid || Date.now() - cached.capturedAtMs < WINDOWS_START_TOKEN_CACHE_TTL_MS)) {
      return cached.token;
    }
  }

  let token: string | null = null;
  try {
    token = queryWindowsCreationDate(pid);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'captureProcessStartToken: powershell CIM lookup failed', {
      pid,
      error: error instanceof Error ? error.message : String(error)
    });
    token = null;
  }

  if (token !== null || pid !== process.pid) {
    windowsStartTokenCache.set(pid, { token, capturedAtMs: Date.now() });
  }
  return token;
}

function readStartToken(pid: number, bypassCache: boolean): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;

  if (process.platform === 'linux') {
    rawProbeCount += 1;
    try {
      const raw = readFileSync(`/proc/${pid}/stat`, 'utf-8');
      const tailStart = raw.lastIndexOf(') ');
      if (tailStart < 0) return null;
      const fields = raw.slice(tailStart + 2).split(' ');
      const starttime = fields[19];
      return starttime && /^\d+$/.test(starttime) ? starttime : null;
    } catch (error: unknown) {
      logger.debug('SYSTEM', 'captureProcessStartToken: /proc read failed', {
        pid,
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
  }

  if (process.platform === 'win32') {
    return captureWindowsStartToken(pid, bypassCache);
  }

  rawProbeCount += 1;
  try {
    const result = spawnSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf-8',
      timeout: 2000,
      env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C', TZ: 'UTC' }
    });
    const token = startTokenFromSpawnResult('ps-lstart', pid, result);
    return token === null ? null : withUtcStartTokenPrefix(token);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'captureProcessStartToken: ps exec failed', {
      pid,
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

export function captureProcessStartToken(pid: number): string | null {
  return readStartToken(pid, false);
}

export function captureProcessName(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const result = process.platform === 'win32'
      ? spawnSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).ProcessName`],
          { encoding: 'utf-8', timeout: 5000, windowsHide: true, env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C', TZ: 'UTC' } }
        )
      : spawnSync('ps', ['-p', String(pid), '-o', 'comm='], {
          encoding: 'utf-8',
          timeout: 2000,
          env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C', TZ: 'UTC' }
        });
    if (result.status !== 0) return null;
    const name = normalizeProcessName(result.stdout.trim());
    return name.length > 0 ? name : null;
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'captureProcessName: lookup failed', {
      pid,
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

export function normalizeProcessName(nameOrPath: string): string {
  const base = nameOrPath.split(/[\\/]/).pop() ?? '';
  return base.replace(/\.exe$/i, '').toLowerCase();
}

const LINUX_COMM_MAX_CHARS = 15;

export function isSameProcessName(
  currentName: string,
  recordedName: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'linux') return currentName === recordedName;
  return currentName.slice(0, LINUX_COMM_MAX_CHARS) === recordedName.slice(0, LINUX_COMM_MAX_CHARS);
}

// Releases up to 1.4.6 recorded ps lstart in local time with no prefix. Read the same way when the
// snapshot came from one of them, so a worker started by an older release is still recognised.
function readComparableStartToken(pid: number, snapshotToken: string): string | null {
  const currentToken = readStartToken(pid, true);
  if (currentToken === null || !currentToken.startsWith(UTC_START_TOKEN_PREFIX) || snapshotToken.startsWith(UTC_START_TOKEN_PREFIX)) {
    return currentToken;
  }
  try {
    const result = spawnSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf-8',
      timeout: 2000,
      env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C' }
    });
    return startTokenFromSpawnResult('ps-lstart', pid, result);
  } catch {
    return null;
  }
}

export function isSameProcess(pid: number, snapshotToken: string | null): boolean {
  if (snapshotToken === null) return true;
  const currentToken = readComparableStartToken(pid, snapshotToken);
  if (currentToken === null) return true;
  return currentToken === snapshotToken;
}

export function hasMatchingProcessStartToken(pid: number, snapshotToken: string): boolean {
  return readComparableStartToken(pid, snapshotToken) === snapshotToken;
}
