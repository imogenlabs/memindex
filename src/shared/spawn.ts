import {
  spawn,
  spawnSync,
  type SpawnOptions,
  type ChildProcess,
  type SpawnSyncOptionsWithStringEncoding,
} from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, extname, join, win32 } from 'node:path';

export type SpawnHiddenOptions = SpawnOptions;

export function spawnHidden(
  command: string,
  args?: readonly string[],
  options?: SpawnOptions
): ChildProcess {
  return spawn(command, args ?? [], { ...options, windowsHide: true });
}

export const WINDOWS_CMD_EXTENSIONS = new Set(['.cmd', '.bat']);
export const WINDOWS_NATIVE_EXTENSIONS = new Set(['.exe', '.com']);
export const WINDOWS_COMMAND_EXTENSIONS = new Set([
  ...WINDOWS_NATIVE_EXTENSIONS,
  ...WINDOWS_CMD_EXTENSIONS,
]);

export interface SpawnSyncInvocation {
  command: string;
  args: string[];
  options: SpawnSyncOptionsWithStringEncoding;
}

export function quoteWindowsCmdArgument(value: string): string {
  return `"${value.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1')}"`;
}

export function isWindowsNativeExecutable(command: string): boolean {
  return WINDOWS_NATIVE_EXTENSIONS.has(extname(command).toLowerCase());
}

export function windowsWhereExecutablePath(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR || 'C:\\Windows';
  return join(systemRoot, 'System32', 'where.exe');
}

/**
 * True when `candidatePath` sits directly inside `cwd`. On Windows, where.exe
 * searches the current directory BEFORE PATH, so a `bun.exe` / `codex.exe` /
 * `dsh.exe` planted in the project a hook runs from would outrank the real
 * install and execute untrusted code.
 *
 * The comparison is flavor-aware and separator-insensitive: a Windows-style
 * `C:\tools\bun.exe` is parsed with win32 rules even on a POSIX test host
 * (POSIX dirname would otherwise treat the whole string as a basename and
 * resolve() would fold it into cwd, which is the bug this filter exists to
 * prevent). Case-folded: NTFS is case-insensitive. Injectable `cwd` for tests.
 */
export function isCurrentDirectoryCandidate(candidatePath: string, cwd: string = process.cwd()): boolean {
  const looksWindows = /^[a-zA-Z]:[\\/]|\\\\/.test(candidatePath);
  const dir = looksWindows ? win32.dirname(candidatePath) : dirname(candidatePath);
  const normalize = (p: string) => p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
  return normalize(dir) === normalize(cwd);
}

export function lookupWindowsCommandCandidates(command: string, cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): string[] {
  if (process.platform !== 'win32') return [];
  try {
    const result = spawnSync(windowsWhereExecutablePath(), [command], {
      env,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    if (result.status !== 0 || !result.stdout.trim()) return [];
    return result.stdout
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .filter(line => !isCurrentDirectoryCandidate(line, cwd))
      .filter(line => existsSync(line));
  } catch {
    return [];
  }
}

type VoltaWhichRunner = (
  command: string,
  args: readonly string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => { status: number | null; stdout: string };

const VOLTA_SHIM_RESOLUTION_TIMEOUT_MS = 5_000;

const runVoltaWhich: VoltaWhichRunner = (command, args, options) =>
  spawnSync(command, args, options);

export function selectWindowsCommandCandidate(
  candidates: string[],
  resolveShim?: (shimPath: string) => string | null,
): string | null {
  const native = candidates.find(isWindowsNativeExecutable);
  if (native) return native;

  const shim = candidates.find(candidate =>
    WINDOWS_CMD_EXTENSIONS.has(extname(candidate).toLowerCase()));
  if (shim && resolveShim) {
    const resolved = resolveShim(shim);
    if (resolved && isWindowsNativeExecutable(resolved)) {
      return resolved;
    }
  }

  return shim
    ?? candidates.find(candidate => WINDOWS_COMMAND_EXTENSIONS.has(extname(candidate).toLowerCase()))
    ?? candidates[0]
    ?? null;
}

export function resolveVoltaShim(
  command: string,
  shimPath: string,
  run: VoltaWhichRunner = runVoltaWhich,
): string | null {
  if (!/[\\/]volta[\\/]bin[\\/]/i.test(shimPath)) return null;
  try {
    const result = run(join(dirname(shimPath), 'volta.exe'), ['which', command], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: VOLTA_SHIM_RESOLUTION_TIMEOUT_MS,
      windowsHide: true,
    });
    if (result.status !== 0 || !result.stdout.trim()) return null;
    return result.stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? null;
  } catch {
    return null;
  }
}

export function lookupWindowsCommand(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  return selectWindowsCommandCandidate(
    lookupWindowsCommandCandidates(command, process.cwd(), env),
    shimPath => resolveVoltaShim(command, shimPath),
  );
}

export function commandInvocation(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (platform === 'win32' && WINDOWS_CMD_EXTENSIONS.has(extname(command).toLowerCase())) {
    const commandLine = [command, ...args].map(quoteWindowsCmdArgument).join(' ');
    return {
      command: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', `"${commandLine}"`],
      windowsVerbatimArguments: true,
    };
  }
  return {
    command,
    args: [...args],
    windowsVerbatimArguments: false,
  };
}

export function buildSpawnSyncInvocation(
  command: string,
  args: readonly string[],
  options: SpawnSyncOptionsWithStringEncoding,
  platform: NodeJS.Platform = process.platform,
): SpawnSyncInvocation {
  const invocationOptions: SpawnSyncOptionsWithStringEncoding = {
    ...options,
    ...(platform === 'win32' ? { windowsHide: true } : {}),
  };
  const invocation = commandInvocation(command, args, platform);
  return {
    command: invocation.command,
    args: invocation.args,
    options: invocation.windowsVerbatimArguments
      ? { ...invocationOptions, windowsVerbatimArguments: true }
      : invocationOptions,
  };
}
