import { createHash } from 'crypto';
import { realpathSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { basename, dirname, join, resolve, sep, win32 } from 'path';
import { resolveDataDirFrom } from './data-dir.js';
import { readJsonFileWithBom } from './atomic-json.js';
import { settingsTarget } from './settings-document.js';
import { withLegacySettingKeys } from './env-compat.js';

const ISOLATED_PORT_BASE = 40000;
const ISOLATED_PORT_SPAN = 9000;
const POSIX_TEMP_ROOTS = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];

export const ISOLATED_IDLE_EXIT_SEC = '60';

// Resolves symlinks through the nearest folder that exists, so a data folder that is not
// created yet still compares equal to its real location (macOS /var is /private/var).
function normalizePath(path: string): string {
  const absolute = resolve(path);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      return join(realpathSync.native(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return absolute;
      missing.push(basename(current));
      current = parent;
    }
  }
}

export function sameDataDir(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b);
}

function isInside(path: string, root: string): boolean {
  const normalizedRoot = normalizePath(root);
  return path === normalizedRoot || path.startsWith(normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep);
}

// A home folder is never a temp root, even when TMPDIR points at it.
function isTemporaryPath(path: string, home: string = homedir()): boolean {
  const normalized = normalizePath(path);
  const normalizedHome = normalizePath(home);
  const roots = process.platform === 'win32' ? [tmpdir()] : [tmpdir(), ...POSIX_TEMP_ROOTS];
  return roots.some(root => normalizePath(root) !== normalizedHome && isInside(normalized, root));
}

export function isTemporaryDataDir(dataDir: string): boolean {
  return isTemporaryPath(dataDir);
}

// True for a test run or a throwaway home: such a worker must never take the user's port
// or outlive the run.
export function isIsolatedHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): boolean {
  if (env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR) return true;
  return isTemporaryPath(resolveDataDirFrom(env, home), home);
}

// Windows has no uid. Each user gets a slot taken from their profile folder, so it stays
// the same for that user and differs between accounts. The band sits clear of the Unix
// formula (38700-38799 worker, 38877-38976 server) and of the isolated range (40000 up).
const WINDOWS_PORT_BASE = 39000;
const WINDOWS_PORT_SLOTS = 500;
const WINDOWS_SERVER_PORT_OFFSET = 500;

function windowsPortSlot(home: string): number {
  const digest = createHash('sha256').update(win32.resolve(home).toLowerCase()).digest();
  return digest.readUInt32BE(0) % WINDOWS_PORT_SLOTS;
}

export function userWorkerPort(
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (platform === 'win32') return readWindowsPortFallback(env, home)?.port ?? usualWindowsWorkerPort(home);
  return 38700 + ((process.getuid?.() ?? 77) % 100);
}

export function userServerPort(
  platform: NodeJS.Platform = process.platform,
  home: string = homedir()
): number {
  if (platform === 'win32') return WINDOWS_PORT_BASE + WINDOWS_SERVER_PORT_OFFSET + windowsPortSlot(home);
  return 38877 + ((process.getuid?.() ?? 77) % 100);
}

export function isolatedWorkerPort(dataDir: string): number {
  const digest = createHash('sha256').update(normalizePath(dataDir)).digest();
  return ISOLATED_PORT_BASE + (digest.readUInt32BE(0) % ISOLATED_PORT_SPAN);
}

export function usualWindowsWorkerPort(home: string = homedir()): number {
  return WINDOWS_PORT_BASE + windowsPortSlot(home);
}

export interface WorkerPortContext {
  platform?: NodeJS.Platform;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

export function readWindowsPortFallback(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): { port: number; defaultPort: number } | null {
  if (isIsolatedHome(env, home)) return null;
  try {
    const record = readJsonFileWithBom<{ port: number; defaultPort: number }>(join(resolveDataDirFrom(env, home), 'state', 'worker-port.json'));
    return record && Number.isInteger(record.port) && record.port >= 49000 && record.port <= 65535
      && record.defaultPort === usualWindowsWorkerPort(home) ? record : null;
  } catch { return null; }
}

// Inspect the persisted document, not merged defaults: a value equal to the default
// is still a deliberate pin when supplied by the user.
export function hasExplicitWorkerPort(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): boolean {
  if (env.MEMINDEX_WORKER_PORT !== undefined || env.AGENT_MEM_WORKER_PORT !== undefined) return true;
  try {
    const document = readJsonFileWithBom<Record<string, unknown>>(join(resolveDataDirFrom(env, home), 'settings.json'));
    return withLegacySettingKeys(settingsTarget(document)).MEMINDEX_WORKER_PORT !== undefined;
  } catch { return false; }
}

export function defaultWorkerPort(env: NodeJS.ProcessEnv = process.env, home: string = homedir(), platform: NodeJS.Platform = process.platform): number {
  return isIsolatedHome(env, home) ? isolatedWorkerPort(resolveDataDirFrom(env, home)) : userWorkerPort(platform, home, env);
}

export function windowsPortFallbackNotice(port: number, env: NodeJS.ProcessEnv = process.env, home: string = homedir(), platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'win32') return;
  const record = readWindowsPortFallback(env, home);
  return record?.port === port ? `Windows reserved the usual port ${record.defaultPort}; using ${port}.` : undefined;
}

export type WorkerDataDirMatch = 'same' | 'foreign' | 'unknown';

export function matchWorkerDataDir(reported: unknown, expected: string): WorkerDataDirMatch {
  if (typeof reported !== 'string' || reported.length === 0) return 'unknown';
  return sameDataDir(reported, expected) ? 'same' : 'foreign';
}
