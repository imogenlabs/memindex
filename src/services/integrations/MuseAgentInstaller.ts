import { spawnSync, type SpawnSyncReturns } from 'child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { readJsonFileWithBom, writeFileAtomic } from '../../shared/atomic-json.js';
import { BUN_NO_AUTO_INSTALL_FLAG } from '../../shared/bun-auto-install.js';
import { isWorkerAutostartDisabled } from '../../shared/worker-autostart.js';
import { resolveWorkerScriptPath } from '../../shared/worker-script-resolution.js';
import { getWorkerServiceAbsolutePath, stableRuntimeFor } from './install-paths.js';
import { isMemIndexScript, isStaleScript, normalize } from '../../npx-cli/install/repair-settings-text.js';
import { resolveDataDirFrom } from '../../shared/data-dir.js';
import {
  daemonWorkingDirectory,
  isUserBusReachable,
  resolveWorkerRuntimePath,
} from '../infrastructure/ProcessManager.js';
import { installWorkerAutorestart, type RunCrontab, type WorkerRestartOutcome } from './WorkerAutorestart.js';
import { DEFAULT_CONFIG_PATH, DEFAULT_STATE_PATH, expandHomePath, SAMPLE_CONFIG } from '../transcripts/config.js';
import type { TranscriptSchema, TranscriptWatchConfig, WatchTarget } from '../transcripts/types.js';

export const DEFAULT_MUSE_AGENT_IDLE_SPLIT_MINUTES = 30;
export const MEMINDEX_WORKER_SYSTEMD_UNIT = 'memindex-worker.service';

export const MUSE_AGENT_SCHEMA: TranscriptSchema = {
  name: 'muse-agent',
  version: '1',
  description: 'Muse agent transcript schema for ~/agents/agent-*/sessions/*.jsonl logs',
  events: [
    {
      name: 'muse-agent-user-message',
      match: {
        all: [
          { path: 'type', equals: 'item' },
          { path: 'item.type', equals: 'message' },
          { path: 'item.role', equals: 'user' },
        ],
      },
      action: 'user_message',
      fields: {
        prompt: 'item.text',
      },
    },
    {
      name: 'muse-agent-assistant-message',
      match: {
        all: [
          { path: 'type', equals: 'item' },
          { path: 'item.type', equals: 'message' },
          { path: 'item.role', equals: 'assistant' },
        ],
      },
      action: 'assistant_message',
      fields: {
        message: 'item.text',
      },
    },
    {
      name: 'muse-agent-tool-use',
      match: {
        all: [
          { path: 'type', equals: 'item' },
          { path: 'item.type', equals: 'function_call' },
        ],
      },
      action: 'tool_use',
      fields: {
        toolId: 'item.call_id',
        toolName: 'item.name',
        toolInput: 'item.arguments',
      },
    },
    {
      name: 'muse-agent-tool-result',
      match: {
        all: [
          { path: 'type', equals: 'item' },
          { path: 'item.type', equals: 'function_call_output' },
        ],
      },
      action: 'tool_result',
      fields: {
        toolId: 'item.call_id',
        toolUseId: 'item.call_id',
        toolResponse: 'item.output',
      },
    },
  ],
};

export function resolveMuseAgentHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.MUSE_AGENT_HOME?.trim();
  if (override) {
    return expandHomePath(override);
  }
  return env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
}

export function hasMuseAgentSessions(env: NodeJS.ProcessEnv = process.env): boolean {
  const agentsDir = path.join(resolveMuseAgentHome(env), 'agents');
  if (!existsSync(agentsDir)) return false;

  try {
    for (const entry of readdirSync(agentsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('agent-')) continue;
      const sessionsDir = path.join(agentsDir, entry.name, 'sessions');
      if (!existsSync(sessionsDir)) continue;
      for (const file of readdirSync(sessionsDir, { withFileTypes: true })) {
        if (file.isFile() && file.name.endsWith('.jsonl')) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }

  return false;
}

export function buildMuseAgentWatch(
  museAgentHome = resolveMuseAgentHome(),
  idleSplitMinutes = DEFAULT_MUSE_AGENT_IDLE_SPLIT_MINUTES,
): WatchTarget {
  return {
    name: 'muse-agent',
    schema: 'muse-agent',
    path: path.join(museAgentHome, 'agents', 'agent-*', 'sessions', '*.jsonl'),
    workspace: museAgentHome,
    project: 'muse-agent',
    startAtEnd: true,
    idleSplitMinutes,
  };
}

export function resolveSystemdUserUnitPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME?.trim() || homedir();
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim() || path.join(home, '.config');
  return path.join(xdgConfigHome, 'systemd', 'user', MEMINDEX_WORKER_SYSTEMD_UNIT);
}

function escapeSystemdExecArg(arg: string): string {
  const percentEscaped = arg.replace(/%/g, '%%');
  if (/[\s"\\]/.test(percentEscaped)) {
    return `"${percentEscaped.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return percentEscaped;
}

export function buildMemindexWorkerSystemdUnit(options: {
  runtimePath: string;
  scriptPath: string;
  workingDirectory: string;
  pathEnv?: string;
  dataDir?: string;
}): string {
  const execStart = [
    escapeSystemdExecArg(options.runtimePath),
    BUN_NO_AUTO_INSTALL_FLAG,
    escapeSystemdExecArg(options.scriptPath),
    '--daemon',
  ].join(' ');

  return [
    '[Unit]',
    'Description=MemIndex Worker Service',
    'After=network.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${options.workingDirectory.replace(/%/g, '%%')}`,
    // A user service starts with a bare PATH; keep the installer's so the worker finds claude, bun and uv.
    ...(options.pathEnv ? [`Environment=${escapeSystemdExecArg(`PATH=${options.pathEnv}`)}`] : []),
    // The worker must open the same data directory the watch config was written to.
    ...(options.dataDir ? [`Environment=${escapeSystemdExecArg(`MEMINDEX_DATA_DIR=${options.dataDir}`)}`] : []),
    // Optional secrets the worker needs (for example CLAUDE_CODE_OAUTH_TOKEN), kept out of the unit file.
    'EnvironmentFile=-%h/.memindex/worker.env',
    `ExecStart=${execStart}`,
    'Restart=always',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

const START_WORKER_SERVICE = `systemctl --user daemon-reload && systemctl --user enable --now ${MEMINDEX_WORKER_SYSTEMD_UNIT}`;

export interface SystemdUnitInstallOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  runtimePath?: string | null;
  scriptPath?: string | null;
  workingDirectory?: string;
  /** False when the user asked for no worker start: the service file is written but not turned on. */
  startWorker?: boolean;
  runSystemctl?: (args: string[], env: NodeJS.ProcessEnv) => Pick<SpawnSyncReturns<string>, 'status' | 'error' | 'stderr'>;
  runCrontab?: RunCrontab;
  runLoginctl?: (args: string[], env: NodeJS.ProcessEnv) => Pick<SpawnSyncReturns<string>, 'status' | 'error' | 'stderr'>;
}

export interface SystemdUnitInstallResult {
  written: boolean;
  enabled: boolean;
  unitPath?: string;
  commands: string[];
  note?: string;
  /** True when lingering is on, so the service also starts at boot with nobody logged in. */
  lingering?: boolean;
  /** True when MEMINDEX_WORKER_AUTOSTART turned the worker's automatic start off on purpose. */
  autostartDisabled?: boolean;
  /** True when this install was asked not to start the worker. */
  startSkipped?: boolean;
  /** What a fallback restart script needs; absent when the worker script could not be found. */
  launch?: { runtimePath: string; scriptPath: string; dataDir: string };
}

function defaultRunSystemctl(args: string[], env: NodeJS.ProcessEnv): Pick<SpawnSyncReturns<string>, 'status' | 'error' | 'stderr'> {
  return spawnSync('systemctl', args, {
    encoding: 'utf-8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function defaultRunLoginctl(args: string[], env: NodeJS.ProcessEnv): Pick<SpawnSyncReturns<string>, 'status' | 'error' | 'stderr'> {
  return spawnSync('loginctl', args, { encoding: 'utf-8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
}

/** The worker the Muse service should start: the one the user named, else the installed one. */
export function resolveMuseAgentWorkerScript(env: NodeJS.ProcessEnv): string | null {
  const override = env.MEMINDEX_WORKER_SCRIPT_PATH?.trim();
  if (override && existsSync(override)) return override;
  return getWorkerServiceAbsolutePath() ?? resolveWorkerScriptPath();
}

/**
 * On update, rewrite only the stale worker script (and Cellar runtime, if any) in the existing
 * systemd user unit, leaving custom unit settings and the transcript-watch config untouched.
 */
export function refreshMuseAgentSystemdUnit(options: SystemdUnitInstallOptions = {}): { code: number; changed: boolean } {
  const env = options.env ?? process.env;
  const unitPath = resolveSystemdUserUnitPath(env);
  if (!existsSync(unitPath)) return { code: 0, changed: false };
  const scriptPath = options.scriptPath !== undefined ? options.scriptPath : resolveMuseAgentWorkerScript(env);
  if (!scriptPath) {
    console.error('Could not locate worker-service.cjs; could not refresh systemd user unit.');
    return { code: 1, changed: false };
  }
  const normalizedTarget = normalize(scriptPath);
  const before = readFileSync(unitPath, 'utf-8');
  const after = before.replace(/^([ \t]*ExecStart[ \t]*=[ \t]*)((?:\\\r?\n|[^\n])+)$/gm, (full, prefix: string, command: string) => {
    const updated = command.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g, (token, dq: string | undefined, sq: string | undefined, bare: string | undefined, offset: number) => {
      const raw = (dq !== undefined ? dq.replace(/\\(["\\])/g, '$1') : sq !== undefined ? sq : bare!).replace(/%%/g, '%');
      if (isMemIndexScript(raw) && /worker-service\.cjs$/.test(normalize(raw)) && normalize(raw) !== normalizedTarget && isStaleScript(raw, existsSync)) {
        return escapeSystemdExecArg(scriptPath);
      }
      if (offset === 0) {
        const runtime = stableRuntimeFor(raw);
        if (runtime) return escapeSystemdExecArg(runtime);
      }
      return token;
    });
    return prefix + updated;
  });
  if (after === before) return { code: 0, changed: false };
  writeFileAtomic(unitPath, after);
  const platform = options.platform ?? process.platform;
  if (platform === 'linux' && !isWorkerAutostartDisabled({ MEMINDEX_WORKER_AUTOSTART: env.MEMINDEX_WORKER_AUTOSTART }) && isUserBusReachable(env)) {
    const runSystemctl = options.runSystemctl ?? defaultRunSystemctl;
    const reload = runSystemctl(['--user', 'daemon-reload'], env);
    if (reload.error || reload.status !== 0) {
      // Put the old file back, so the next update sees it is out of date and tries again.
      writeFileAtomic(unitPath, before);
      console.error(`systemctl --user daemon-reload failed: ${(reload.error?.message || reload.stderr || `exit ${reload.status}`).trim()}`);
      return { code: 1, changed: false };
    }
  }
  console.log(`  Refreshed worker path in systemd user unit: ${unitPath}`);
  return { code: 0, changed: true };
}

export function installMemindexWorkerSystemdUnit(
  options: SystemdUnitInstallOptions = {},
): SystemdUnitInstallResult {
  const platform = options.platform ?? process.platform;
  if (platform !== 'linux') {
    return { written: false, enabled: false, commands: [] };
  }

  const env = options.env ?? process.env;
  // Honor explicit MEMINDEX_WORKER_SCRIPT_PATH first, then prefer the stable folder's script.
  const scriptPath = options.scriptPath !== undefined ? options.scriptPath : resolveMuseAgentWorkerScript(env);
  if (!scriptPath) {
    const note = 'Could not locate worker-service.cjs; skipped writing systemd user unit.';
    console.log(`  Note: ${note}`);
    return { written: false, enabled: false, commands: [], note };
  }

  const runtimePath = options.runtimePath !== undefined
    ? options.runtimePath
    : resolveWorkerRuntimePath({ platform, env });
  const effectiveRuntimePath = runtimePath ?? 'bun';
  const workingDirectory = options.workingDirectory ?? daemonWorkingDirectory();
  const unitPath = resolveSystemdUserUnitPath(env);
  const unitDir = path.dirname(unitPath);
  if (!existsSync(unitDir)) {
    mkdirSync(unitDir, { recursive: true });
  }

  const dataDir = resolveDataDirFrom(env, env.HOME?.trim() || homedir());
  const launch = { runtimePath: effectiveRuntimePath, scriptPath, dataDir };
  const unitContent = buildMemindexWorkerSystemdUnit({
    runtimePath: effectiveRuntimePath,
    scriptPath,
    workingDirectory,
    pathEnv: env.PATH?.trim() || undefined,
    dataDir,
  });
  writeFileAtomic(unitPath, unitContent);
  console.log(`  Wrote systemd user unit: ${unitPath}`);

  if (isWorkerAutostartDisabled({ MEMINDEX_WORKER_AUTOSTART: env.MEMINDEX_WORKER_AUTOSTART })) {
    const note = `MEMINDEX_WORKER_AUTOSTART=false; skipped systemctl --user enable --now ${MEMINDEX_WORKER_SYSTEMD_UNIT}.`;
    console.log(`  Note: ${note}`);
    return { written: true, enabled: false, unitPath, commands: [], note, autostartDisabled: true, launch };
  }

  if (options.startWorker === false) {
    const note = `The worker service was written but not started. To start it: ${START_WORKER_SERVICE}`;
    console.log(`  Note: ${note}`);
    return { written: true, enabled: false, unitPath, commands: [], note, startSkipped: true, launch };
  }

  if (!isUserBusReachable(env)) {
    const note = `systemctl --user is unavailable (no user D-Bus session); enable it later with: ${START_WORKER_SERVICE}`;
    console.log(`  Note: ${note}`);
    return { written: true, enabled: false, unitPath, commands: [], note, launch };
  }

  const runSystemctl = options.runSystemctl ?? defaultRunSystemctl;
  // Without lingering, a user service waits for a login after a reboot. Ask for it; say so if refused.
  const linger = (options.runLoginctl ?? defaultRunLoginctl)(['enable-linger'], env);
  const lingering = !linger.error && linger.status === 0;
  if (!lingering) {
    console.log('  Note: could not turn on lingering; the worker starts after you log in. To start it at boot: loginctl enable-linger');
  } else {
    console.log('  Ran: loginctl enable-linger');
  }
  const steps: string[][] = [
    ['--user', 'daemon-reload'],
    ['--user', 'enable', '--now', MEMINDEX_WORKER_SYSTEMD_UNIT],
  ];
  const ranCommands: string[] = [];

  for (const args of steps) {
    const commandLabel = `systemctl ${args.join(' ')}`;
    const result = runSystemctl(args, env);
    if (result.error || result.status !== 0) {
      const reason = result.error?.message || String(result.stderr ?? '').trim() || `exit code ${result.status}`;
      const note = `systemctl --user is unavailable (${reason}); unit was written to ${unitPath}.`;
      console.log(`  Note: ${note}`);
      return { written: true, enabled: false, unitPath, commands: ranCommands, note, lingering, launch };
    }
    ranCommands.push(commandLabel);
    console.log(`  Ran: ${commandLabel}`);
  }

  return { written: true, enabled: true, unitPath, commands: ranCommands, lingering, launch };
}

function loadOrCreateConfig(configPath: string): TranscriptWatchConfig {
  const resolvedPath = expandHomePath(configPath);
  if (!existsSync(resolvedPath)) {
    return {
      ...SAMPLE_CONFIG,
      schemas: { ...(SAMPLE_CONFIG.schemas ?? {}) },
      watches: [...SAMPLE_CONFIG.watches],
      stateFile: DEFAULT_STATE_PATH,
    };
  }

  const parsed = readJsonFileWithBom<TranscriptWatchConfig>(resolvedPath);
  return {
    version: 1,
    schemas: { ...(parsed.schemas ?? {}) },
    watches: Array.isArray(parsed.watches) ? parsed.watches : [],
    stateFile: parsed.stateFile ?? DEFAULT_STATE_PATH,
  };
}

export interface InstallMuseAgentOptions {
  configPath?: string;
  museAgentHome?: string;
  systemd?: SystemdUnitInstallOptions;
}

export interface MuseAgentInstallResult {
  code: number;
  /** Set on Linux: what, if anything, will start the worker again after a restart of the machine. */
  restart?: WorkerRestartOutcome;
}

export function installMuseAgent(options: InstallMuseAgentOptions = {}): MuseAgentInstallResult {
  const env = options.systemd?.env ?? process.env;
  const museAgentHome = options.museAgentHome?.trim()
    ? expandHomePath(options.museAgentHome.trim())
    : resolveMuseAgentHome(env);
  const resolvedConfigPath = expandHomePath(options.configPath ?? DEFAULT_CONFIG_PATH);
  const configDir = path.dirname(resolvedConfigPath);
  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true });
  }

  const config = loadOrCreateConfig(resolvedConfigPath);
  config.schemas = {
    ...(config.schemas ?? {}),
    'muse-agent': MUSE_AGENT_SCHEMA,
  };

  const museAgentWatch = buildMuseAgentWatch(museAgentHome);
  config.watches = [
    ...config.watches.filter((watch) => watch.name !== 'muse-agent'),
    museAgentWatch,
  ];

  writeFileAtomic(resolvedConfigPath, JSON.stringify(config, null, 2) + '\n');
  console.log(`  Configured Muse agent transcript watcher: ${resolvedConfigPath}`);
  console.log(`  Watching: ${museAgentWatch.path}`);

  const platform = options.systemd?.platform ?? process.platform;
  const systemd = installMemindexWorkerSystemdUnit(options.systemd);
  if (platform !== 'linux') return { code: 0 };

  const restart = resolveWorkerRestart(systemd, env, options.systemd?.runCrontab);
  const label = restart.level === 'none' ? 'WARNING' : 'Worker restart';
  console.log(`  ${label}: ${restart.summary}`);
  return { code: restart.level === 'none' ? 1 : 0, restart };
}

function resolveWorkerRestart(
  systemd: SystemdUnitInstallResult,
  env: NodeJS.ProcessEnv,
  runCrontab: RunCrontab | undefined,
): WorkerRestartOutcome {
  if (systemd.autostartDisabled) {
    return { level: 'off', summary: 'MEMINDEX_WORKER_AUTOSTART is off, so the worker is not started automatically, by design.' };
  }
  if (systemd.startSkipped) {
    return { level: 'skipped', summary: 'This install was asked not to start the worker, so it changed nothing about automatic restarts.' };
  }
  if (systemd.enabled) {
    return systemd.lingering
      ? { level: 'boot', summary: `The ${MEMINDEX_WORKER_SYSTEMD_UNIT} user service starts it at boot.` }
      : { level: 'login', summary: `The ${MEMINDEX_WORKER_SYSTEMD_UNIT} user service starts it when you log in; lingering is off, so not at boot.` };
  }
  if (!systemd.launch) {
    return { level: 'none', summary: 'Nothing can restart the worker: its program file was not found, so no start script could be written.' };
  }
  return installWorkerAutorestart({ env, ...systemd.launch, runCrontab });
}

export function installMuseAgentIntegration(options: InstallMuseAgentOptions = {}): number {
  return installMuseAgent(options).code;
}
