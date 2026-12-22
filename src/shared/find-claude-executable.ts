import { exec, execFile, type ChildProcess } from 'child_process';
import { promisify } from 'util';
import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { isCurrentDirectoryCandidate, isWindowsNativeExecutable, windowsWhereExecutablePath } from './spawn.js';
import { resolveWindowsExecutableLink } from './windows-executable-link.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, expandTilde } from './paths.js';
import { logger, type Component } from '../utils/logger.js';

const VERSION_CHECK_TIMEOUT_MS = 10_000;

export const CAPABILITY_PROBE_ARGS = ['--permission-mode', 'dontAsk', '--version'] as const;

const RESOLUTION_CACHE_TTL_MS = 15 * 60_000;

interface CachedResolution {
  configuredPath: string;
  path: string;
  version: string;
  expiresAtMs: number;
}

let cachedResolution: CachedResolution | null = null;
const pendingResolutions = new Map<string, Promise<string>>();

export function resetClaudeExecutableCache(): void {
  cachedResolution = null;
  pendingResolutions.clear();
}

export const _internals = {
  exec: promisify(exec),
  execFile: promisify(execFile),
  existsSync,
  realpathSync,
  lstatSync,
  readlinkSync,
  readdir: (path: string): string[] => readdirSync(path),
  localAppData: () => process.env.LOCALAPPDATA,
  homedir,
  platform: (): NodeJS.Platform => process.platform,
  loadSettings: () => SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH),
};

export class ClaudeExecutableUnspawnableError extends Error {
  readonly candidates: ReadonlyArray<{ path: string; detail: string }>;
  constructor(candidates: ReadonlyArray<{ path: string; detail: string }>) {
    const list = candidates.map(c => `  - ${c.path} — ${c.detail}`).join('\n');
    super(
      'Claude executable(s) exist on disk but could not be spawned by this worker process ' +
      '(ENOENT on posix_spawn despite the file being present — typically a stale worker after a ' +
      `Claude Code CLI auto-update):\n${list}\n` +
      `Restarting the worker resolves this. ${updateInstructions()}`
    );
    this.name = 'ClaudeExecutableUnspawnableError';
    this.candidates = candidates;
  }
}
export function isClaudeExecutableUnspawnable(err: unknown): err is ClaudeExecutableUnspawnableError {
  return err instanceof ClaudeExecutableUnspawnableError;
}

function looksLikeDesktopAppPath(candidatePath: string): boolean {
  const normalized = candidatePath.replace(/\\/g, '/').toLowerCase();
  if (normalized.includes('/node_modules/') || normalized.includes('/npm/')) {
    return false;
  }
  return (
    normalized.includes('appdata') ||
    normalized.includes('program files') ||
    normalized.includes('program files (x86)')
  );
}

type ProbeResult =
  | { kind: 'capable'; version: string }
  | { kind: 'incompatible'; version: string; detail: string }
  | { kind: 'broken'; detail: string; launchFailed: boolean };

const runningProbes = new Set<ChildProcess>();
let probesStopped = false;

/**
 * Stops version checks still running and starts no more in this process, for a command that is about to finish without them.
 * Kills directly: on Node an abort signal sends SIGTERM whatever `killSignal` says, and a stuck command can ignore that.
 */
export function stopClaudeProbes(): void {
  probesStopped = true;
  for (const child of runningProbes) {
    child.kill('SIGKILL');
    // Something the command started may still hold its output open, which would keep this process alive.
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}

async function runProbe(candidate: string, args: readonly string[]): Promise<{ stdout: string } | { error: string; flagRejection: boolean; launchFailed: boolean }> {
  if (probesStopped) return { error: 'version check stopped', flagRejection: false, launchFailed: false };
  let child: ChildProcess | undefined;
  try {
    const running = _internals.execFile(candidate, [...args], {
      encoding: 'utf8',
      timeout: VERSION_CHECK_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    child = (running as { child?: ChildProcess }).child;
    if (child) runningProbes.add(child);
    const { stdout } = await running;
    return { stdout: stdout.trim() };
  } catch (error) {
    const err = error as { stderr?: unknown; code?: unknown; signal?: unknown; killed?: unknown };
    const stderrText = String(err.stderr ?? '').trim();
    const firstLine = (stderrText || (error instanceof Error ? error.message : String(error)))
      .split('\n')[0]
      .trim();
    const status = err.code;
    const killed = err.killed === true;
    const signalled = err.signal != null;
    const flagRejection = stderrText.length > 0 && !killed && !signalled && typeof status === 'number' && status !== 0;
    const launchFailed = typeof status !== 'number' && err.signal == null && !err.killed;
    logger.debug('SDK', `Probe of "${candidate}" failed: ${firstLine || 'probe failed'}`, { args: [...args], flagRejection, launchFailed }, error);
    return { error: firstLine || 'probe failed', flagRejection, launchFailed };
  } finally {
    if (child) runningProbes.delete(child);
  }
}

async function probeCandidate(candidate: string): Promise<ProbeResult> {
  const capability = await runProbe(candidate, CAPABILITY_PROBE_ARGS);
  if ('stdout' in capability && capability.stdout) {
    return { kind: 'capable', version: capability.stdout };
  }

  const plain = await runProbe(candidate, ['--version']);
  if ('stdout' in plain && plain.stdout) {
    if ('flagRejection' in capability && capability.flagRejection) {
      return { kind: 'incompatible', version: plain.stdout, detail: capability.error };
    }
    const warm = await runProbe(candidate, CAPABILITY_PROBE_ARGS);
    if ('stdout' in warm && warm.stdout) {
      return { kind: 'capable', version: warm.stdout };
    }
    if ('flagRejection' in warm && warm.flagRejection) {
      return { kind: 'incompatible', version: plain.stdout, detail: warm.error };
    }
    return { kind: 'capable', version: plain.stdout };
  }

  const detail = 'error' in capability ? capability.error : 'failed --version check';
  const launchFailed = 'launchFailed' in plain ? plain.launchFailed : false;
  return { kind: 'broken', detail, launchFailed };
}

function parseVersionKey(version: string): [number, number, number] {
  const match = version.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersionKeysDesc(a: [number, number, number], b: [number, number, number]): number {
  return b[0] - a[0] || b[1] - a[1] || b[2] - a[2];
}

function resolveCandidateLink(candidate: string): string {
  return _internals.platform() === 'win32'
    ? resolveWindowsExecutableLink(candidate, _internals.lstatSync, _internals.readlinkSync, _internals.existsSync)
    : candidate;
}

async function discoverCandidates(): Promise<string[]> {
  const candidates: string[] = [];

  if (_internals.platform() === 'win32') {
    for (const name of ['claude', 'claude.cmd']) {
      try {
        const { stdout: output } = await _internals.execFile(windowsWhereExecutablePath(), [name], {
          encoding: 'utf8',
          windowsHide: true,
        });
        candidates.push(
          ...output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).filter(line => !isCurrentDirectoryCandidate(line)).filter((line) => _internals.existsSync(line)),
        );
      } catch {
      }
    }
    for (const knownPath of [
      join(_internals.homedir(), '.local', 'bin', 'claude.exe'),
      join(_internals.homedir(), '.claude', 'local', 'claude.exe'),
    ]) {
      if (_internals.existsSync(knownPath)) {
        candidates.push(knownPath);
      }
    }
    const packagesRoot = join(
      _internals.localAppData() || join(_internals.homedir(), 'AppData', 'Local'),
      'Microsoft', 'WinGet', 'Packages',
    );
    try {
      for (const name of _internals.readdir(packagesRoot)) {
        if (!/^Anthropic\.ClaudeCode_/i.test(name)) continue;
        const candidate = join(packagesRoot, name, 'claude.exe');
        if (_internals.existsSync(candidate)) candidates.push(candidate);
      }
    } catch {
      // WinGet may not be installed or its package directory may be unreadable.
    }
  } else {
    try {
      const { stdout: output } = await _internals.exec('which -a claude', {
        encoding: 'utf8',
        windowsHide: true,
      });
      candidates.push(...output.split('\n').map((line) => line.trim()).filter(Boolean));
    } catch {
    }
    for (const knownPath of [
      join(_internals.homedir(), '.local', 'bin', 'claude'),
      join(_internals.homedir(), '.claude', 'local', 'claude'),
    ]) {
      if (_internals.existsSync(knownPath)) {
        candidates.push(knownPath);
      }
    }
  }

  const seenPaths = new Set<string>();
  const seenRealPaths = new Set<string>();
  const deduped: string[] = [];
  for (const discovered of candidates) {
    const candidate = resolveCandidateLink(discovered);
    if (seenPaths.has(candidate)) continue;
    seenPaths.add(candidate);
    let realPath = candidate;
    try {
      realPath = _internals.realpathSync(candidate);
    } catch {
    }
    if (seenRealPaths.has(realPath)) continue;
    seenRealPaths.add(realPath);
    deduped.push(candidate);
  }

  if (_internals.platform() === 'win32') {
    deduped.sort((a, b) => Number(isWindowsNativeExecutable(b)) - Number(isWindowsNativeExecutable(a)));
  }

  return deduped;
}

function describeConfiguredPath(rawSetting: string, expandedPath: string): string {
  if (rawSetting === expandedPath) {
    return `"${rawSetting}" (used verbatim, no tilde expansion)`;
  }
  return `"${rawSetting}" (tilde-expanded to "${expandedPath}")`;
}

function updateInstructions(): string {
  return (
    'Update it (`claude update`, or `npm install -g @anthropic-ai/claude-code@latest` for npm installs), ' +
    'remove stale duplicate installs, or set CLAUDE_CODE_PATH in ~/.memindex/settings.json to a current CLI.'
  );
}

export async function findClaudeExecutable(logComponent: Component = 'SDK'): Promise<string> {
  const settings = _internals.loadSettings();
  const configuredPathSetting = settings.CLAUDE_CODE_PATH || '';
  if (cachedResolution && cachedResolution.configuredPath === configuredPathSetting
      && cachedResolution.expiresAtMs > Date.now() && _internals.existsSync(cachedResolution.path)) {
    return cachedResolution.path;
  }
  cachedResolution = null;

  const pending = pendingResolutions.get(configuredPathSetting);
  if (pending) return pending;
  const resolution = resolveClaudeExecutable(configuredPathSetting, logComponent);
  pendingResolutions.set(configuredPathSetting, resolution);
  try {
    return await resolution;
  } finally {
    if (pendingResolutions.get(configuredPathSetting) === resolution) pendingResolutions.delete(configuredPathSetting);
  }
}

async function resolveClaudeExecutable(configuredPathSetting: string, logComponent: Component): Promise<string> {
  if (configuredPathSetting) {
    const expandedPath = expandTilde(configuredPathSetting, _internals.homedir());
    const configuredPath = resolveCandidateLink(expandedPath);
    const describedPath = describeConfiguredPath(configuredPathSetting, expandedPath);
    if (!_internals.existsSync(configuredPath)) {
      throw new Error(
        `CLAUDE_CODE_PATH is set to ${describedPath} but the file does not exist.`
      );
    }

    const probe = await probeCandidate(configuredPath);
    if (probe.kind === 'capable') {
      logger.info(logComponent, `Using configured CLAUDE_CODE_PATH: ${configuredPath} (${probe.version})`);
      cachedResolution = {
        configuredPath: configuredPathSetting,
        path: configuredPath,
        version: probe.version,
        expiresAtMs: Date.now() + RESOLUTION_CACHE_TTL_MS,
      };
      return configuredPath;
    }
    if (probe.kind === 'incompatible') {
      throw new Error(
        `CLAUDE_CODE_PATH is set to ${describedPath} (${probe.version}) but that CLI is too old for memindex — ` +
        `it rejects flags every memory agent spawn requires (${probe.detail}). ${updateInstructions()}`
      );
    }
    if (looksLikeDesktopAppPath(configuredPath)) {
      throw new Error(
        `Found desktop app at ${describedPath} but it doesn't support headless mode. ` +
        `Install Claude Code CLI: npm install -g @anthropic-ai/claude-code`
      );
    }
    if (probe.launchFailed) {
      throw new ClaudeExecutableUnspawnableError([
        {
          path: configuredPath,
          detail:
            `CLAUDE_CODE_PATH is set to ${describedPath} — the file exists but could not be executed (${probe.detail}). ` +
            `A launcher script whose interpreter (shebang) is missing, or a native-installer stub pointing at a deleted version directory, fails this way. ` +
            `Reinstall the Claude Code CLI or point CLAUDE_CODE_PATH at a working binary.`,
        },
      ]);
    }
    throw new Error(
      `CLAUDE_CODE_PATH is set to ${describedPath} — the file ran but failed its version probe (${probe.detail}). ` +
      `It may be the wrong program, or a wrapper that errors before printing a version. ` +
      `Ensure CLAUDE_CODE_PATH points at a working Claude Code CLI binary.`
    );
  }

  const capable: Array<{ path: string; version: string; key: [number, number, number]; order: number }> = [];
  const incompatible: Array<{ path: string; version: string; detail: string }> = [];
  const presentButUnspawnable: Array<{ path: string; detail: string }> = [];

  const candidates = await discoverCandidates();
  for (let order = 0; order < candidates.length; order++) {
    const candidate = candidates[order];
    const probe = await probeCandidate(candidate);

    if (probe.kind === 'capable') {
      capable.push({ path: candidate, version: probe.version, key: parseVersionKey(probe.version), order });
      continue;
    }

    if (probe.kind === 'incompatible') {
      incompatible.push({ path: candidate, version: probe.version, detail: probe.detail });
      logger.warn(
        logComponent,
        `Skipping "${candidate}" (${probe.version}) — too old for memindex: ${probe.detail}`
      );
      continue;
    }

    if (looksLikeDesktopAppPath(candidate)) {
      logger.warn(
        logComponent,
        `Skipping desktop app at "${candidate}" — it doesn't support headless mode. ` +
        `Install Claude Code CLI: npm install -g @anthropic-ai/claude-code`
      );
    } else {
      logger.warn(logComponent, `Skipping "${candidate}" — failed --version check (${probe.detail})`);
      if (probe.launchFailed && _internals.existsSync(candidate)) {
        presentButUnspawnable.push({ path: candidate, detail: probe.detail });
      }
    }
  }

  if (capable.length > 0) {
    capable.sort((a, b) => compareVersionKeysDesc(a.key, b.key) || a.order - b.order);
    const winner = capable[0];
    logger.info(logComponent, `Using Claude CLI v${winner.version} at ${winner.path}`, {
      candidatesProbed: candidates.length,
      skippedTooOld: incompatible.length,
    });
    cachedResolution = {
      configuredPath: configuredPathSetting,
      path: winner.path,
      version: winner.version,
      expiresAtMs: Date.now() + RESOLUTION_CACHE_TTL_MS,
    };
    return winner.path;
  }

  if (incompatible.length > 0) {
    const lines = incompatible
      .map((entry) => `  - ${entry.path} (${entry.version}) — ${entry.detail}`)
      .join('\n');
    throw new Error(
      `Every Claude CLI found is too old for memindex (each rejects flags the memory agent passes on every spawn):\n` +
      `${lines}\n${updateInstructions()}`
    );
  }

  if (presentButUnspawnable.length > 0) {
    throw new ClaudeExecutableUnspawnableError(presentButUnspawnable);
  }
  throw new Error(
    'Claude executable not found. Please either:\n' +
    '1. Add "claude" to your system PATH, or\n' +
    '2. Set CLAUDE_CODE_PATH in ~/.memindex/settings.json'
  );
}
