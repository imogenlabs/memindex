import { removeTree } from '../../shared/safe-remove.js';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';

import path from 'path';
import { homedir, tmpdir } from 'os';
import { existsSync, writeFileSync, readFileSync, unlinkSync, mkdirSync, statSync, utimesSync, mkdtempSync, renameSync, realpathSync } from 'fs';
import { execFileSync, spawnSync } from 'child_process';
import { spawnHidden } from '../../shared/spawn.js';
import { logger } from '../../utils/logger.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { removeOwnedPidFile } from '../../supervisor/shutdown.js';
import { getSupervisor, validateWorkerPidFile, type ValidateWorkerPidStatus } from '../../supervisor/index.js';
import { emitRemapProject, hasSyncLane } from '../sync/remap-outbox.js';
import { buildWorktreeProjectKey } from '../../utils/project-name.js';
import { worktreeRepositoryProjectAsync } from '../../utils/worktree.js';
import { gitRun, isGitTimeout } from '../../utils/git-run.js';
import { paths } from '../../shared/paths.js';
import { BUN_NO_AUTO_INSTALL_FLAG } from '../../shared/bun-auto-install.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { hasExplicitWorkerPort, readWindowsPortFallback } from '../../shared/worker-isolation.js';

const DATA_DIR = paths.dataDir();
const PID_FILE = paths.workerPid();

const BUN_NOT_FOUND_MESSAGE =
  'Bun runtime not found — install from https://bun.sh and ensure it is on PATH, under ~/.bun/bin, or set BUN / BUN_PATH / BUN_INSTALL. The worker daemon requires Bun because it uses bun:sqlite.';

interface RuntimeResolverOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  homeDirectory?: string;
  pathExists?: (candidatePath: string) => boolean;
  lookupInPath?: (binaryName: string, platform: NodeJS.Platform) => string | null;
  realpath?: (candidatePath: string) => string | null;
}

function resolveRealPath(candidatePath: string): string | null {
  try {
    return realpathSync(candidatePath);
  } catch {
    return null;
  }
}

function isBunExecutablePath(executablePath: string | undefined | null): boolean {
  if (!executablePath) return false;

  return /(^|[\\/])bun(\.exe)?$/i.test(executablePath.trim());
}

function lookupBinaryInPath(binaryName: string, platform: NodeJS.Platform): string | null {
  const lookupCommand = platform === 'win32' ? 'where.exe' : 'which';
  const lookupArgs = [binaryName];

  let output: string;
  try {
    output = execFileSync(lookupCommand, lookupArgs, {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
      windowsHide: true
    });
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.debug(
        'SYSTEM',
        `Binary lookup failed for ${binaryName}`,
        { command: lookupCommand, args: lookupArgs },
        error,
      );
    } else {
      logger.debug(
        'SYSTEM',
        `Binary lookup failed for ${binaryName}`,
        { command: lookupCommand, args: lookupArgs },
        new Error(String(error)),
      );
    }
    return null;
  }

  const firstMatch = output
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line.length > 0);

  return firstMatch || null;
}

let cachedWorkerRuntimePath: string | undefined = undefined;

export function resolveWorkerRuntimePath(options: RuntimeResolverOptions = {}): string | null {
  const isMemoizable = Object.keys(options).length === 0;
  if (isMemoizable && cachedWorkerRuntimePath !== undefined) {
    return cachedWorkerRuntimePath;
  }

  const result = resolveWorkerRuntimePathUncached(options);

  if (isMemoizable && result !== null) {
    cachedWorkerRuntimePath = result;
  }
  return result;
}

function bunInstallBinCandidates(bunInstall: string | undefined, platform: NodeJS.Platform): string[] {
  const root = bunInstall?.trim();
  if (!root) return [];
  return platform === 'win32'
    ? [path.join(root, 'bin', 'bun.exe'), path.join(root, 'bin', 'bun'), path.join(root, 'bun.exe')]
    : [path.join(root, 'bin', 'bun'), path.join(root, 'bun')];
}

function resolveWorkerRuntimePathUncached(options: RuntimeResolverOptions): string | null {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;

  if (isBunExecutablePath(execPath)) {
    return execPath;
  }

  const env = options.env ?? process.env;
  const homeDirectory = options.homeDirectory ?? homedir();
  const pathExists = options.pathExists ?? existsSync;
  const lookupInPath = options.lookupInPath ?? lookupBinaryInPath;
  const realpath = options.realpath ?? resolveRealPath;

  const candidatePaths: (string | undefined)[] = platform === 'win32'
    ? [
        env.BUN,
        env.BUN_PATH,
        ...bunInstallBinCandidates(env.BUN_INSTALL, platform),
        path.join(homeDirectory, '.bun', 'bin', 'bun.exe'),
        path.join(homeDirectory, '.bun', 'bin', 'bun'),
        env.USERPROFILE ? path.join(env.USERPROFILE, '.bun', 'bin', 'bun.exe') : undefined,
        env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'bun', 'bun.exe') : undefined,
        env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'bun', 'bin', 'bun.exe') : undefined,
        env.npm_config_prefix ? path.join(env.npm_config_prefix, 'bun.exe') : undefined,
      ]
    : [
        env.BUN,
        env.BUN_PATH,
        ...bunInstallBinCandidates(env.BUN_INSTALL, platform),
        path.join(homeDirectory, '.bun', 'bin', 'bun'),
        '/usr/local/bin/bun',
        '/opt/homebrew/bin/bun',
        '/home/linuxbrew/.linuxbrew/bin/bun',
        '/usr/bin/bun',
        '/snap/bin/bun',
        env.npm_config_prefix ? path.join(env.npm_config_prefix, 'bin', 'bun') : undefined,
      ];

  for (const candidate of candidatePaths) {
    const normalized = candidate?.trim();
    if (!normalized) continue;

    if (isBunExecutablePath(normalized) && pathExists(normalized)) {
      return normalized;
    }

    if (normalized.toLowerCase() === 'bun') {
      return normalized;
    }
  }

  const pathFallback = lookupInPath('bun', platform)?.trim();
  if (!pathFallback || !isBunExecutablePath(pathFallback)) {
    return null;
  }
  const realFallback = realpath(pathFallback) ?? pathFallback;
  return pathExists(realFallback) ? realFallback : null;
}

import {
  captureProcessStartToken,
  verifyPidFileOwnership,
  verifyWorkerPidFileOwnership,
  type PidInfo
} from '../../supervisor/process-registry.js';
export { captureProcessStartToken, verifyPidFileOwnership, verifyWorkerPidFileOwnership, type PidInfo };

export function writePidFile(info: PidInfo): PidInfo {
  const resolvedToken = info.startToken ?? captureProcessStartToken(info.pid);
  const payload: PidInfo = resolvedToken ? { ...info, startToken: resolvedToken } : info;
  writeJsonFileAtomic(PID_FILE, payload);
  return payload;
}

export function readPidFile(): PidInfo | null {
  if (!existsSync(PID_FILE)) return null;

  try {
    return JSON.parse(readFileSync(PID_FILE, 'utf-8'));
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.warn('SYSTEM', 'Failed to parse PID file', { path: PID_FILE }, error);
    } else {
      logger.warn('SYSTEM', 'Failed to parse PID file', { path: PID_FILE }, new Error(String(error)));
    }
    return null;
  }
}

export function removePidFile(): void {
  if (!existsSync(PID_FILE)) return;

  try {
    unlinkSync(PID_FILE);
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.warn('SYSTEM', 'Failed to remove PID file', { path: PID_FILE }, error);
    } else {
      logger.warn('SYSTEM', 'Failed to remove PID file', { path: PID_FILE }, new Error(String(error)));
    }
  }
}

export function removePidFileIfOwner(expectedOwnerPid: number | null): void {
  removeOwnedPidFile(PID_FILE, expectedOwnerPid, true);
}

export function getPlatformTimeout(baseMs: number): number {
  const WINDOWS_MULTIPLIER = 2.0;
  return process.platform === 'win32' ? Math.round(baseMs * WINDOWS_MULTIPLIER) : baseMs;
}

const CWD_REMAP_MARKER_FILENAME = '.cwd-remap-applied-v1';

type CwdClassification =
  | { kind: 'main'; project: string }
  | { kind: 'worktree'; project: string; repositoryProject: string }
  | { kind: 'skip' };

async function gitQuery(cwd: string, args: string[]): Promise<string | null> {
  const result = await gitRun(cwd, args);
  if (isGitTimeout(result)) throw new Error(`git did not answer for ${cwd}: ${args.join(' ')}`);
  return result.status === 0 ? result.stdout : null;
}

async function classifyCwdForRemap(cwd: string): Promise<CwdClassification> {
  if (!existsSync(cwd)) return { kind: 'skip' };

  const gitDir = await gitQuery(cwd, ['rev-parse', '--absolute-git-dir']);
  if (!gitDir) return { kind: 'skip' };

  const commonDir = await gitQuery(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!commonDir) return { kind: 'skip' };

  const toplevel = await gitQuery(cwd, ['rev-parse', '--show-toplevel']);
  if (!toplevel) return { kind: 'skip' };
  const leaf = path.basename(toplevel);

  if (gitDir === commonDir) {
    return { kind: 'main', project: leaf };
  }

  const parentRepoDir = commonDir.endsWith('/.git')
    ? path.dirname(commonDir)
    : commonDir.replace(/\.git$/, '');
  const parent = path.basename(parentRepoDir);
  return {
    kind: 'worktree',
    project: buildWorktreeProjectKey(parent, leaf),
    repositoryProject: (await worktreeRepositoryProjectAsync(toplevel)) ?? parent,
  };
}

export async function runOneTimeCwdRemap(dataDirectory?: string): Promise<void> {
  const effectiveDataDir = dataDirectory ?? DATA_DIR;
  const markerPath = path.join(effectiveDataDir, CWD_REMAP_MARKER_FILENAME);
  const dbPath = path.join(effectiveDataDir, 'memindex.db');

  if (existsSync(markerPath)) {
    logger.debug('SYSTEM', 'cwd-remap marker exists, skipping');
    return;
  }

  if (!existsSync(dbPath)) {
    mkdirSync(effectiveDataDir, { recursive: true });
    writeFileSync(markerPath, new Date().toISOString());
    logger.debug('SYSTEM', 'No DB present, cwd-remap marker written without work', { dbPath });
    return;
  }

  logger.warn('SYSTEM', 'Running one-time cwd-based project remap', { dbPath });

  try {
    await executeCwdRemap(dbPath, effectiveDataDir, markerPath);
  } catch (err: unknown) {
    if (err instanceof Error) {
      logger.error('SYSTEM', 'cwd-remap failed, marker not written (will retry on next startup)', {}, err);
    } else {
      logger.error('SYSTEM', 'cwd-remap failed, marker not written (will retry on next startup)', {}, new Error(String(err)));
    }
  }
}

async function executeCwdRemap(dbPath: string, effectiveDataDir: string, markerPath: string): Promise<void> {
  const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');

  const probe = new Database(dbPath, { readonly: true });
  const hasPending = probe.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'"
  ).get() as { name: string } | undefined;
  const cwdRows = hasPending
    ? probe.prepare(`
      SELECT cwd FROM pending_messages
      WHERE cwd IS NOT NULL AND cwd != ''
      GROUP BY cwd
    `).all() as Array<{ cwd: string }>
    : [];
  probe.close();

  if (!hasPending) {
    mkdirSync(effectiveDataDir, { recursive: true });
    writeFileSync(markerPath, new Date().toISOString());
    logger.info('SYSTEM', 'pending_messages table not present, cwd-remap skipped');
    return;
  }

  const byCwd = new Map<string, CwdClassification>();
  for (const { cwd } of cwdRows) byCwd.set(cwd, await classifyCwdForRemap(cwd));

  const backup = `${dbPath}.bak-cwd-remap-${Date.now()}`;
  const staging = mkdtempSync(path.join(effectiveDataDir, '.cwd-remap-'));
  try {
    const snapshotPath = path.join(staging, 'snapshot.db');
    const source = new Database(dbPath, { readonly: true });
    try { source.query('VACUUM INTO ?').run(snapshotPath); }
    finally { source.close(); }
    const snapshot = new Database(snapshotPath, { readonly: true });
    try {
      const check = snapshot.query('PRAGMA integrity_check').all() as { integrity_check: string }[];
      if (check.length !== 1 || check[0].integrity_check !== 'ok') throw new Error('Pre-remap snapshot failed its integrity check');
    } finally { snapshot.close(); }
    renameSync(snapshotPath, backup);
  } finally { removeTree(staging, effectiveDataDir); }
  logger.info('SYSTEM', 'DB backed up before cwd-remap', { backup });

  const { applySqliteConnectionPragmas } = require('../sqlite/connection.js') as typeof import('../sqlite/connection.js');
  const db = new Database(dbPath);
  applySqliteConnectionPragmas(db);
  try {
    const sessionRows = db.prepare(`
      SELECT s.id AS session_id, s.memory_session_id, s.project AS old_project, p.cwd
      FROM sdk_sessions s
      JOIN pending_messages p ON p.session_db_id = s.id
      WHERE p.cwd IS NOT NULL AND p.cwd != ''
        AND p.id = (
          SELECT MIN(p2.id) FROM pending_messages p2
          WHERE p2.session_db_id = s.id
            AND p2.cwd IS NOT NULL AND p2.cwd != ''
        )
    `).all() as Array<{ session_id: number; memory_session_id: string | null; old_project: string; cwd: string }>;

    type Target = { sessionId: number; memorySessionId: string | null; newProject: string };
    const targets: Target[] = [];
    for (const r of sessionRows) {
      const c = byCwd.get(r.cwd);
      if (!c || c.kind === 'skip') continue;
      // New writes already belong to the repository. A missing historical
      // migration marker must not turn them back into worktree projects.
      if (c.kind === 'worktree' && r.old_project === c.repositoryProject) continue;
      if (r.old_project === c.project) continue;
      targets.push({ sessionId: r.session_id, memorySessionId: r.memory_session_id, newProject: c.project });
    }

    if (targets.length === 0) {
      logger.info('SYSTEM', 'cwd-remap: no sessions need updating');
    } else {
      const updSession = db.prepare('UPDATE sdk_sessions      SET project = ? WHERE id = ?');
      const updObs     = db.prepare('UPDATE observations      SET project = ? WHERE memory_session_id = ?');
      const updSum     = db.prepare('UPDATE session_summaries SET project = ? WHERE memory_session_id = ?');

      // Two-lane sync (plan Phase 3 task 2): this remap runs on its OWN DB
      // connection, so it cannot reach CloudSync.notify() — emitRemapProject
      // does the pure-SQL rev bump (R = 1+MAX per the SyncApply contract),
      // re-nulls synced_at on native rows, and queues the remap_project
      // mutation op inside the same transaction; the worker's next startup
      // drain or notify() picks it up. Pre-migration DBs (no sync lane yet)
      // take the legacy plain-UPDATE path.
      const syncLane = hasSyncLane(db);

      let sessionN = 0, obsN = 0, sumN = 0;
      const tx = db.transaction(() => {
        for (const t of targets) {
          sessionN += updSession.run(t.newProject, t.sessionId).changes;
          if (t.memorySessionId) {
            if (syncLane) {
              const remap = emitRemapProject(
                db,
                { memory_session_id: t.memorySessionId },
                { project: t.newProject }
              );
              obsN += remap.observations;
              sumN += remap.summaries;
            } else {
              obsN += updObs.run(t.newProject, t.memorySessionId).changes;
              sumN += updSum.run(t.newProject, t.memorySessionId).changes;
            }
          }
        }
      });
      tx();

      logger.info('SYSTEM', 'cwd-remap applied', { sessions: sessionN, observations: obsN, summaries: sumN, backup });
    }

    mkdirSync(effectiveDataDir, { recursive: true });
    writeFileSync(markerPath, new Date().toISOString());
    logger.info('SYSTEM', 'cwd-remap marker written', { markerPath });
  } finally {
    db.close();
  }
}

export function daemonWorkingDirectory(): string {
  const dir = paths.dataDir();
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function pinDaemonWorkingDirectory(
  candidates: ReadonlyArray<() => string> = [daemonWorkingDirectory, homedir, tmpdir],
  chdir: (directory: string) => void = (directory) => process.chdir(directory)
): string | null {
  for (const candidate of candidates) {
    try {
      const directory = candidate();
      if (!directory) continue;
      chdir(directory);
      return directory;
    } catch {
    }
  }
  logger.warn('SYSTEM', 'Could not move the worker daemon into its data, home or temp directory; keeping the inherited cwd');
  return null;
}

export const WORKER_BOOT_PROBE_TIMEOUT_MS = 5000;
const WORKER_BOOT_PROBE_MAX_LINES = 8;

export function shouldRetryWorkerBootProbe(
  error: Error | undefined,
  elapsedMs: number,
  timeoutMs: number
): boolean {
  if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ETIMEDOUT') return false;
  return elapsedMs < timeoutMs / 2;
}

export function probeWorkerBootFailure(
  scriptPath: string,
  timeoutMs: number = getPlatformTimeout(WORKER_BOOT_PROBE_TIMEOUT_MS)
): string | undefined {
  const runtimePath = resolveWorkerRuntimePath();
  if (!runtimePath) return undefined;

  const runProbe = (): { result: ReturnType<typeof spawnSync>; elapsedMs: number } | undefined => {
    const startedAt = Date.now();
    try {
      const result = spawnSync(runtimePath, [BUN_NO_AUTO_INSTALL_FLAG, scriptPath, 'status'], {
        encoding: 'utf-8',
        timeout: timeoutMs,
        windowsHide: true,
        env: sanitizeEnv({ ...process.env })
      });
      return { result, elapsedMs: Date.now() - startedAt };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.debug('SYSTEM', 'Worker boot probe could not be launched', { scriptPath }, err);
      return undefined;
    }
  };

  let attempt = runProbe();
  if (attempt === undefined) return undefined;

  if (shouldRetryWorkerBootProbe(attempt.result.error, attempt.elapsedMs, timeoutMs)) {
    logger.debug('SYSTEM', 'Worker boot probe timed out before it could run — retrying once', {
      scriptPath,
      elapsedMs: attempt.elapsedMs,
      timeoutMs
    });
    attempt = runProbe();
    if (attempt === undefined) return undefined;
  }

  const { result } = attempt;
  if (result.error) return undefined;
  if (result.status === 0) return undefined;

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (!output) return undefined;

  return output.split(/\r?\n/).slice(0, WORKER_BOOT_PROBE_MAX_LINES).join('\n');
}

const SETSID_PATH = '/usr/bin/setsid';
const SYSTEMD_RUN_PATH = '/usr/bin/systemd-run';
const OWN_CGROUP_PATH = '/proc/self/cgroup';

/**
 * #6686: whether a /proc/<pid>/cgroup listing places the process in a
 * transient scope of the user's systemd manager (under user@<uid>.service).
 * Agent hosts such as T3 Code start each session in one and stop it when the
 * session ends, which SIGTERMs every process still in it.
 */
export function isUserManagerScope(cgroupListing: string): boolean {
  return /^0::\/.*\/user@\d+\.service\/.*\.scope$/m.test(cgroupListing);
}

/**
 * Whether `systemd-run --user` can reach the user manager: it connects over
 * the bus socket in XDG_RUNTIME_DIR. Without that socket it exits before
 * starting the daemon, and with stderr ignored nothing would say why.
 */
export function isUserBusReachable(env: NodeJS.ProcessEnv): boolean {
  const runtimeDir = env.XDG_RUNTIME_DIR;
  return runtimeDir ? existsSync(path.join(runtimeDir, 'bus')) : false;
}

/**
 * Whether this process runs in such a scope and `systemd-run --user` can
 * reach the manager to start the daemon in a scope of its own.
 */
function isCallerInUserManagerScope(env: NodeJS.ProcessEnv): boolean {
  return isUserBusReachable(env)
    && existsSync(SYSTEMD_RUN_PATH)
    && existsSync(OWN_CGROUP_PATH)
    && isUserManagerScope(readFileSync(OWN_CGROUP_PATH, 'utf-8'));
}

// The trial scope launch below took 5-10 ms (20 runs, Ubuntu 24.04, systemd
// 255). A stalled user manager would otherwise hold systemd-run for sd-bus's
// 25 s default call timeout. 2 s is 200x the slowest measured run and keeps the
// worst case well inside the spawner's 30 s readiness wait.
export const SYSTEMD_RUN_PROBE_TIMEOUT_MS = 2000;

/**
 * Whether `systemd-run --user --scope` actually starts a process here.
 *
 * The bus socket can exist while systemd-run still fails: a manager that
 * refuses transient units, a stale socket, a D-Bus policy denial. The real
 * launch is detached with stderr discarded, so that failure would leave no
 * worker and no log line, on every worker start. This runs the same scope
 * launch with `<runtime> --version`, where the exit status and stderr can be
 * read. Any failure is logged and the caller uses the plain launch instead.
 */
export function canStartProcessInOwnUserScope(
  runtimePath: string,
  env: NodeJS.ProcessEnv,
  systemdRunPath: string = SYSTEMD_RUN_PATH,
  timeoutMs: number = SYSTEMD_RUN_PROBE_TIMEOUT_MS
): boolean {
  const probeCommand = [systemdRunPath, '--user', '--scope', '--collect', '--quiet', '--expand-environment=no', '--', runtimePath, '--version'];
  let result: ReturnType<typeof spawnSync>;
  try {
    result = spawnSync(probeCommand[0], probeCommand.slice(1), { encoding: 'utf-8', timeout: timeoutMs, env });
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'systemd-run could not be launched; starting the worker without its own systemd scope', { systemdRunPath }, err);
    return false;
  }

  if (result.error === undefined && result.status === 0) return true;

  logger.warn('SYSTEM', 'systemd-run could not start a scope; starting the worker without its own systemd scope', {
    systemdRunPath,
    exitStatus: result.status,
    signal: result.signal,
    error: result.error?.message,
    timeoutMs,
    stderr: String(result.stderr ?? '').trim()
  });
  return false;
}



export interface DetachedWorkerDaemonSpawn {
  command: string;
  args: string[];
  options: { detached: true; stdio: 'ignore'; cwd: string; env: NodeJS.ProcessEnv };
}

// A plain spawn on every platform. Windows used to go through
// `powershell -EncodedCommand Start-Process`, a command line that antivirus products
// treat as a malware dropper: they killed it and the worker never started. spawnHidden
// adds windowsHide, so the child gets no console window; detached lets it outlive the
// hook or CLI that started it. setsid exists only on POSIX.
export function buildDetachedWorkerDaemonSpawn(
  runtimePath: string,
  scriptPath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  setsidAvailable: boolean = existsSync(SETSID_PATH),
  callerInUserManagerScope: boolean = platform === 'linux'
    && isCallerInUserManagerScope(env)
    && canStartProcessInOwnUserScope(runtimePath, env)
): DetachedWorkerDaemonSpawn {
  const useSetsid = platform !== 'win32' && setsidAvailable;
  const runtimeArgs = [BUN_NO_AUTO_INSTALL_FLAG, scriptPath, '--daemon'];
  // The probe verifies support for this option; older systemd falls back to
  // a direct launch. Ordinary paths need no expansion control.
  const literalPathArgs = runtimePath.includes('$') || scriptPath.includes('$') ? ['--expand-environment=no'] : [];
  const launch = platform === 'linux' && callerInUserManagerScope
    ? [SYSTEMD_RUN_PATH, '--user', '--scope', '--collect', ...literalPathArgs, '--', runtimePath, ...runtimeArgs]
    : [runtimePath, ...runtimeArgs];
  return {
    command: useSetsid ? SETSID_PATH : launch[0],
    args: useSetsid ? launch : launch.slice(1),
    options: {
      detached: true,
      stdio: 'ignore',
      cwd: daemonWorkingDirectory(),
      env
    }
  };
}

let lastWorkerDaemonLaunchError: string | undefined;

export function getLastWorkerDaemonLaunchError(): string | undefined {
  return lastWorkerDaemonLaunchError;
}

export function spawnDetachedWorkerDaemon(
  runtimePath: string,
  scriptPath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): number | undefined {
  lastWorkerDaemonLaunchError = undefined;
  if (platform === 'win32' && env.MEMINDEX_QUEUE_REDIS_PREFIX === undefined
    && existsSync(path.join(DATA_DIR, 'state', 'worker-port.json'))
    && !hasExplicitWorkerPort()
    && readWindowsPortFallback()?.port === Number(env.MEMINDEX_WORKER_PORT)) {
    // The launch environment already contains the resolved listener port. Keep
    // the parent's queue namespace before that synthetic port becomes a default.
    const settings = SettingsDefaultsManager.loadFromFile(path.join(DATA_DIR, 'settings.json'), true, { readOnly: true });
    env = { ...env, MEMINDEX_QUEUE_REDIS_PREFIX: settings.MEMINDEX_QUEUE_REDIS_PREFIX };
  }
  const { command, args, options } = buildDetachedWorkerDaemonSpawn(runtimePath, scriptPath, env, platform);
  let child: ReturnType<typeof spawnHidden>;
  try {
    child = spawnHidden(command, args, options);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    lastWorkerDaemonLaunchError = `${command} could not launch the worker: ${err.message}`;
    logger.error('SYSTEM', 'Failed to spawn worker daemon', { runtimePath, execPath: command }, err);
    return undefined;
  }

  child.on('error', (error: Error) => {
    lastWorkerDaemonLaunchError = `${command} could not launch the worker: ${error.message}`;
    logger.error('SYSTEM', BUN_NOT_FOUND_MESSAGE, { runtimePath, execPath: command }, error);
  });

  if (child.pid === undefined) {
    lastWorkerDaemonLaunchError = `could not launch ${command}`;
    return undefined;
  }

  child.unref();
  return child.pid;
}

export function spawnDaemon(
  scriptPath: string,
  port: number,
  extraEnv: Record<string, string> = {}
): number | undefined {
  lastWorkerDaemonLaunchError = undefined;
  getSupervisor().assertCanSpawn('worker daemon');

  const launcherInjectedPort =
    process.env.MEMINDEX_WORKER_PORT === undefined
    && extraEnv.MEMINDEX_WORKER_PORT === undefined;
  const env = sanitizeEnv({
    ...process.env,
    MEMINDEX_WORKER_PORT: String(port),
    ...extraEnv,
    ...(launcherInjectedPort
      ? { MEMINDEX_WORKER_PORT_FROM_LAUNCHER: '1' }
      : { MEMINDEX_WORKER_PORT_FROM_LAUNCHER: '' }),
  });

  const runtimePath = resolveWorkerRuntimePath();
  if (!runtimePath) {
    logger.error('SYSTEM', BUN_NOT_FOUND_MESSAGE);
    lastWorkerDaemonLaunchError = BUN_NOT_FOUND_MESSAGE;
    return undefined;
  }

  return spawnDetachedWorkerDaemon(runtimePath, scriptPath, env);
}

export function isPidFileRecent(thresholdMs: number = 15000): boolean {
  try {
    const stats = statSync(PID_FILE);
    return (Date.now() - stats.mtimeMs) < thresholdMs;
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.debug('SYSTEM', 'PID file not accessible for recency check', { path: PID_FILE }, error);
    } else {
      logger.debug('SYSTEM', 'PID file not accessible for recency check', { path: PID_FILE }, new Error(String(error)));
    }
    return false;
  }
}

export function touchPidFile(): void {
  try {
    if (!existsSync(PID_FILE)) return;
    const now = new Date();
    utimesSync(PID_FILE, now, now);
  } catch {
  }
}

export function cleanStalePidFile(options: { removeStale?: boolean } = {}): ValidateWorkerPidStatus {
  return validateWorkerPidFile({ logAlive: false, removeStale: options.removeStale });
}
