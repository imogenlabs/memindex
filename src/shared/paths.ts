import { join, dirname, basename, sep } from 'path';
import { homedir } from 'os';
import { chmodSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { expandHome } from './expand-home.js';
import { resolveDataDirFrom } from './data-dir.js';

export { expandHome } from './expand-home.js';

function getDirname(): string {
  if (typeof __dirname !== 'undefined') {
    return __dirname;
  }
  return dirname(fileURLToPath(import.meta.url));
}

const _dirname = getDirname();

function assertNotForbiddenDataDir(dir: string): string {
  const forbidden = process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;
  if (forbidden && dir === forbidden) {
    throw new Error(
      `A test resolved the real data folder ${dir}. Point MEMINDEX_DATA_DIR at a temporary directory ` +
      '(and pass env: process.env to any child process the test starts).'
    );
  }
  return dir;
}

export function resolveDataDir(): string {
  return assertNotForbiddenDataDir(resolveDataDirFrom());
}

export const DATA_DIR = resolveDataDir();
export const DEFAULT_CLAUDE_CONFIG_DIR = join(homedir(), '.claude');
export const CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || DEFAULT_CLAUDE_CONFIG_DIR;

export const MARKETPLACE_ROOT = join(CLAUDE_CONFIG_DIR, 'plugins', 'marketplaces', 'memindex');

// The developer opt-in that lets the current folder supply plugin scripts. Without it, nothing that
// runs or registers a worker, hook or MCP script looks in the current folder.
export function devSourceFromCwdEnabled(): boolean {
  return process.env.MEMINDEX_DEV_HOOK_SOURCE === '1';
}

export const LOGS_DIR = join(DATA_DIR, 'logs');
export const USER_SETTINGS_PATH = join(DATA_DIR, 'settings.json');
export const DB_FILENAME = 'memindex.db';

export function resolveDbPath(): string {
  return join(resolveDataDir(), DB_FILENAME);
}

export const DB_PATH = join(DATA_DIR, DB_FILENAME);

export const OBSERVER_SESSIONS_DIR = join(DATA_DIR, 'observer-sessions');

export const OBSERVER_SESSIONS_PROJECT = basename(OBSERVER_SESSIONS_DIR);

export function ensureDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true });
}

export function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  try { chmodSync(dirPath, 0o700); } catch {
    // Some network filesystems refuse chmod; the creation mode still applies.
  }
}

const PERMANENT_DIRECTORY_ERROR_CODES = new Set(['ENOTDIR', 'EEXIST', 'EACCES', 'EPERM', 'EROFS']);

export const OBSERVER_WORKING_DIRECTORY_ERROR_PREFIX = 'Observer working directory could not be prepared';

export function ensureObserverSessionsDir(
  dir: string = OBSERVER_SESSIONS_DIR,
  makeDirectory: (dirPath: string) => void = ensureDir,
): string {
  try {
    makeDirectory(dir);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code !== 'string' || !PERMANENT_DIRECTORY_ERROR_CODES.has(code)) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${OBSERVER_WORKING_DIRECTORY_ERROR_PREFIX}: ${dir} (${code}): ${detail}`);
  }
  return dir;
}

export function getPackageRoot(): string {
  return join(_dirname, '..');
}

export function expandTilde(
  filePath: string,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  return expandHome(filePath, platform, home);
}

export const paths = {
  dataDir: () => DATA_DIR,
  workerPid: () => join(DATA_DIR, 'worker.pid'),
  workerHeartbeat: () => join(DATA_DIR, 'worker-heartbeat.json'),
  serverPid: () => join(DATA_DIR, '.server-beta.pid'),
  serverPort: () => join(DATA_DIR, '.server-beta.port'),
  serverRuntime: () => join(DATA_DIR, '.server-beta.runtime.json'),
  settings: () => join(DATA_DIR, 'settings.json'),
  database: () => join(DATA_DIR, DB_FILENAME),
  chroma: () => join(DATA_DIR, 'chroma'),
  combinedCerts: () => join(DATA_DIR, 'combined_certs.pem'),
  transcriptsConfig: () => join(DATA_DIR, 'transcript-watch.json'),
  transcriptsState: () => join(DATA_DIR, 'transcript-watch-state.json'),
  corpora: () => join(DATA_DIR, 'corpora'),
  supervisorRegistry: () => join(DATA_DIR, 'supervisor.json'),
  envFile: () => join(DATA_DIR, '.env'),
  logsDir: () => LOGS_DIR,
} as const;
