import { createHash } from 'crypto';
import { realpathSync } from 'fs';
import { homedir, tmpdir, userInfo } from 'os';
import { join, resolve, sep } from 'path';
import { expandHome } from './expand-home.js';

const ISOLATED_PORT_BASE = 40000;
const ISOLATED_PORT_SPAN = 9000;
const POSIX_TEMP_ROOTS = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];

export const ISOLATED_IDLE_EXIT_SEC = '60';

function normalizePath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function sameDataDir(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b);
}

function isInside(path: string, root: string): boolean {
  const normalizedRoot = normalizePath(root);
  return path === normalizedRoot || path.startsWith(normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep);
}

function isTemporaryPath(path: string): boolean {
  const normalized = normalizePath(path);
  const roots = process.platform === 'win32' ? [tmpdir()] : [tmpdir(), ...POSIX_TEMP_ROOTS];
  return roots.some(root => isInside(normalized, root));
}

// Node reads the passwd entry here; Bun answers with $HOME, so under Bun only the
// test marker and the temp-folder check can see a temporary home.
function homeDiffersFromAccount(home: string): boolean {
  try {
    const accountHome = userInfo().homedir;
    return Boolean(accountHome) && !sameDataDir(home, accountHome);
  } catch {
    return false;
  }
}

function dataDirFor(env: NodeJS.ProcessEnv, home: string): string {
  return env.MEMINDEX_DATA_DIR ? expandHome(env.MEMINDEX_DATA_DIR, process.platform, home) : join(home, '.memindex');
}

// True for a test run or a throwaway home: such a worker must never take the user's port
// or outlive the run.
export function isIsolatedHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): boolean {
  if (env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR) return true;
  if (homeDiffersFromAccount(home)) return true;
  return isTemporaryPath(dataDirFor(env, home));
}

export function userWorkerPort(): number {
  return 38700 + ((process.getuid?.() ?? 77) % 100);
}

export function isolatedWorkerPort(dataDir: string): number {
  const digest = createHash('sha256').update(normalizePath(dataDir)).digest();
  return ISOLATED_PORT_BASE + (digest.readUInt32BE(0) % ISOLATED_PORT_SPAN);
}

export function defaultWorkerPort(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): number {
  return isIsolatedHome(env, home) ? isolatedWorkerPort(dataDirFor(env, home)) : userWorkerPort();
}

export type WorkerDataDirMatch = 'same' | 'foreign' | 'unknown';

export function matchWorkerDataDir(reported: unknown, expected: string): WorkerDataDirMatch {
  if (typeof reported !== 'string' || reported.length === 0) return 'unknown';
  return sameDataDir(reported, expected) ? 'same' : 'foreign';
}
