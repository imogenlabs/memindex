/**
 * Bun / tool discovery shared by the npx installer (setup-runtime.ts) and the
 * plugin's SessionStart self-heal (plugin/scripts/ensure-launcher.cjs). Kept
 * free of heavy imports (no settings, no worker helpers, no bun:sqlite) so it
 * bundles into a script that runs under plain `node`.
 */
import { accessSync, constants, existsSync, statSync } from 'fs';
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'child_process';
import { join } from 'path';
import { homedir } from 'os';
import { buildSpawnSyncInvocation, lookupWindowsCommand } from '../../shared/spawn.js';

const IS_WINDOWS = process.platform === 'win32';
const VERSION_PROBE_TIMEOUT_MS = 5_000;

/**
 * Absolute paths bun's installer can write to, recomputed per call so an
 * installer that set `$BUN_INSTALL` earlier in this process is still found.
 * Honours `$BUN_INSTALL`, both `homedir()` and `%USERPROFILE%` (which differ on
 * redirected Windows profiles), `%LOCALAPPDATA%\bun`, and the platform defaults.
 * The previous `homedir()`-only list missed env-directed installs and aborted
 * with "executable not found" even when the binary was present.
 */
export function bunCommonPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const binName = IS_WINDOWS ? 'bun.exe' : 'bun';
  const homeRoots = [homedir(), env.USERPROFILE].filter((v): v is string => Boolean(v));
  const localAppData = IS_WINDOWS && env.LOCALAPPDATA
    ? [join(env.LOCALAPPDATA, 'bun', binName), join(env.LOCALAPPDATA, 'bun', 'bin', binName)]
    : [];
  const systemPaths = IS_WINDOWS
    ? []
    : ['/usr/local/bin/bun', '/opt/homebrew/bin/bun', '/home/linuxbrew/.linuxbrew/bin/bun', '/usr/bin/bun', '/snap/bin/bun'];
  const candidates = [
    ...(env.BUN_INSTALL ? [join(env.BUN_INSTALL, 'bin', binName)] : []),
    ...homeRoots.map(root => join(root, '.bun', 'bin', binName)),
    ...localAppData,
    ...systemPaths,
  ];
  return [...new Set(candidates)];
}

export function spawnVersionProbe(command: string, args: string[]) {
  const options: SpawnSyncOptionsWithStringEncoding = {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: VERSION_PROBE_TIMEOUT_MS,
    // spawnSync keeps waiting if a stuck shim ignores the default SIGTERM.
    killSignal: 'SIGKILL',
  };
  const invocation = buildSpawnSyncInvocation(command, args, options);
  const result = spawnSync(invocation.command, invocation.args, invocation.options);
  // Callers read a null status as "not installed" (which can trigger a bun
  // reinstall), so say out loud that the probe was cut off rather than absent.
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    console.warn(`memindex: ${command} ${args.join(' ')} did not answer within ${VERSION_PROBE_TIMEOUT_MS / 1000}s; treating it as unavailable`);
  }
  return result;
}

export function getToolPath(command: string, commonPaths: string[]): string | null {
  const pathCommand = IS_WINDOWS ? lookupWindowsCommand(command) : command;
  try {
    if (pathCommand) {
      const result = spawnVersionProbe(pathCommand, ['--version']);
      if (result.status === 0) return pathCommand;
    }
  } catch {
    // Not in PATH
  }

  return commonPaths.find(isExecutableFile) || null;
}

/** PATH first (proven by `bun --version`), then the installer's well-known locations. */
export function findBunExecutablePath(): string | null {
  return getToolPath('bun', bunCommonPaths());
}

/** Lies beside a program while it is written in place. If it stays, the program may be half a file. */
export const INCOMPLETE_SUFFIX = '.incomplete';

export function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile() || existsSync(path + INCOMPLETE_SUFFIX)) return false;
    if (!IS_WINDOWS) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
