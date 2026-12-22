import { spawnHidden } from '../../shared/spawn.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { styleText } from 'node:util';
import { getBunPath } from '../install/setup-runtime.js';
import { npmPackageRootDirectory } from '../utils/paths.js';
import { resolvePluginRoot, buildWorkerUrl } from '../../shared/worker-utils.js';
import { verifiedWorkerAuth } from '../../shared/worker-auth.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { expandHome } from '../../shared/expand-home.js';
import { defaultExportFileName } from '../../services/import/export-file-name.js';
import { BUN_NO_AUTO_INSTALL_FLAG } from '../../shared/bun-auto-install.js';
import { checkLatestRelease, describeReleaseCheck } from './release-check.js';
import { checkNoteWriter } from './doctor-note-writer.js';

function pluginRootOrExit(): string {
  const resolved = resolvePluginRoot();
  if (!resolved) {
    console.error(styleText('red', 'memindex is not installed.'));
    console.error(`Run: ${styleText('bold', 'npx memindex install')}`);
    process.exit(1);
  }
  return resolved.root;
}

function resolveBunOrExit(): string {
  const bunPath = getBunPath();
  if (!bunPath) {
    console.error(styleText('red', 'Bun not found.'));
    console.error('Install Bun: https://bun.sh');
    console.error('After installation, restart your terminal.');
    process.exit(1);
  }
  return bunPath;
}

function workerServiceScriptPath(pluginRoot: string): string {
  return join(pluginRoot, 'scripts', 'worker-service.cjs');
}

function packagePluginScriptPath(scriptName: string): string {
  return join(npmPackageRootDirectory(), 'plugin', 'scripts', scriptName);
}

function spawnPlugin(bunPath: string, args: string[], cwd: string, startFailureLabel = 'Bun'): void {
  const child = spawnHidden(bunPath, [BUN_NO_AUTO_INSTALL_FLAG, ...args], {
    stdio: 'inherit',
    cwd,
    env: sanitizeEnv(process.env),
  });

  child.on('error', (error) => {
    console.error(styleText('red', `Failed to start ${startFailureLabel}: ${error.message}`));
    process.exit(1);
  });

  child.on('close', (exitCode) => {
    process.exit(exitCode ?? 0);
  });
}

function spawnBunWorkerCommand(command: string, extraArgs: string[] = []): void {
  const pluginRoot = pluginRootOrExit();
  const bunPath = resolveBunOrExit();
  const workerScript = workerServiceScriptPath(pluginRoot);

  if (!existsSync(workerScript)) {
    console.error(styleText('red', `Worker script not found at: ${workerScript}`));
    console.error('The installation may be corrupted. Try: npx memindex install');
    process.exit(1);
  }

  spawnPlugin(bunPath, [workerScript, command, ...extraArgs], pluginRoot);
}

export type WorkerCommand = 'start' | 'stop' | 'restart' | 'status';

export interface WorkerCommandResult {
  text: string;
  exitCode: number;
}

function firstJsonObject(stdout: string): Record<string, unknown> | null {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
    }
  }
  return null;
}

function statusField(stdout: string, label: string): string | undefined {
  return stdout.match(new RegExp(`^\\s*${label}:\\s*(.+)$`, 'm'))?.[1]?.trim();
}

export function describeWorkerOutput(command: WorkerCommand, childExitCode: number, stdout: string): WorkerCommandResult {
  const trimmed = stdout.trim();
  switch (command) {
    case 'start': {
      const reply = firstJsonObject(stdout);
      if (reply?.status === 'error') {
        const reason = typeof reply.message === 'string' && reply.message ? reply.message : 'Failed to start worker';
        return { text: `MemIndex could not start. ${reason}. Run npx memindex doctor to see why.`, exitCode: 1 };
      }
      if (reply?.status === 'ready') {
        const note = typeof reply.message === 'string' && reply.message ? reply.message : '';
        return { text: note ? `MemIndex is running. ${note}.` : 'MemIndex is running.', exitCode: childExitCode };
      }
      break;
    }
    case 'stop':
      if (childExitCode === 0) return { text: 'MemIndex stopped.', exitCode: 0 };
      break;
    case 'restart': {
      const version = trimmed.match(/Worker restart verified \(pid: [^,]+, version: ([^)]+)\)/)?.[1];
      if (childExitCode === 0) return { text: version ? `MemIndex restarted (version ${version}).` : 'MemIndex restarted.', exitCode: 0 };
      break;
    }
    case 'status': {
      if (/^Worker is running/m.test(trimmed)) {
        const version = statusField(trimmed, 'Version');
        const port = statusField(trimmed, 'Port');
        const pid = statusField(trimmed, 'PID');
        const details = [version && `version ${version}`, port && `port ${port}`, pid && `process ${pid}`].filter(Boolean).join(', ');
        return { text: details ? `MemIndex is running (${details}).` : 'MemIndex is running.', exitCode: childExitCode };
      }
      if (/^Worker is not running/m.test(trimmed)) {
        return { text: 'MemIndex is not running. Start it with: npx memindex start', exitCode: childExitCode };
      }
      if (/^Worker port \d+ is in use/m.test(trimmed)) {
        return { text: 'MemIndex is starting or not answering yet. Check again in a moment, or run: npx memindex doctor', exitCode: childExitCode };
      }
      break;
    }
  }
  return { text: trimmed, exitCode: childExitCode };
}

export function describeWorkerJson(command: WorkerCommand, childExitCode: number, stdout: string, noteWriterProblem: string | null = null): WorkerCommandResult {
  const trimmed = stdout.trim();
  const json = (value: Record<string, unknown>, exitCode = childExitCode): WorkerCommandResult => ({ text: JSON.stringify(value), exitCode });
  switch (command) {
    case 'start': {
      const reply = firstJsonObject(stdout);
      if (reply) return { text: JSON.stringify(reply), exitCode: reply.status === 'error' ? 1 : childExitCode };
      break;
    }
    case 'stop':
      if (childExitCode === 0) return json({ stopped: true });
      break;
    case 'restart': {
      const version = trimmed.match(/Worker restart verified \(pid: [^,]+, version: ([^)]+)\)/)?.[1];
      if (childExitCode === 0) return json({ restarted: true, ...(version ? { version } : {}) });
      break;
    }
    case 'status': {
      if (/^Worker is running/m.test(trimmed)) {
        const pid = Number(statusField(trimmed, 'PID'));
        const port = Number(statusField(trimmed, 'Port'));
        const version = statusField(trimmed, 'Version');
        return json({
          running: true,
          ...(Number.isFinite(pid) ? { pid } : {}),
          ...(Number.isFinite(port) ? { port } : {}),
          ...(version ? { version } : {}),
          ...(noteWriterProblem ? { noteWriterProblem } : {}),
        });
      }
      if (/^Worker is not running/m.test(trimmed)) return json({ running: false });
      if (/^Worker port \d+ is in use/m.test(trimmed)) {
        return json({ running: false, portInUse: true, message: trimmed.split(/\r?\n/)[0] });
      }
      break;
    }
  }
  return json({ ok: false, message: trimmed || `${command} failed with exit code ${childExitCode}` }, childExitCode === 0 ? 1 : childExitCode);
}

function spawnWorkerCommand(command: WorkerCommand, json: boolean, trailer?: Promise<string | null>, noteWriter?: Promise<string | null>): void {
  const pluginRoot = pluginRootOrExit();
  const bunPath = resolveBunOrExit();
  const workerScript = workerServiceScriptPath(pluginRoot);

  if (!existsSync(workerScript)) {
    console.error(styleText('red', `Worker script not found at: ${workerScript}`));
    console.error('The installation may be corrupted. Try: npx memindex install');
    process.exit(1);
  }

  const args = [BUN_NO_AUTO_INSTALL_FLAG, workerScript, command, ...(command === 'start' ? ['--wait-for-ready'] : [])];
  const child = spawnHidden(bunPath, args, {
    stdio: ['inherit', 'pipe', 'inherit'],
    cwd: pluginRoot,
    env: sanitizeEnv(process.env),
  });
  let stdout = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { stdout += chunk; });
  child.on('error', (error) => {
    console.error(styleText('red', `Failed to start Bun: ${error.message}`));
    process.exit(1);
  });
  child.on('close', async (exitCode) => {
    const noteWriterProblem = noteWriter && /^Worker is running/m.test(stdout) ? await noteWriter : null;
    if (json) {
      const result = describeWorkerJson(command, exitCode ?? 0, stdout, noteWriterProblem);
      console.log(result.text);
      process.exit(result.exitCode);
    }
    const result = describeWorkerOutput(command, exitCode ?? 0, stdout);
    if (result.text) (result.exitCode === 0 ? console.log : console.error)(result.text);
    if (noteWriterProblem) console.log(styleText('yellow', `Warning: ${noteWriterProblem}`));
    const line = trailer ? await trailer.catch(() => null) : null;
    if (line) console.log(line);
    process.exit(result.exitCode);
  });
}

export function runStartCommand(extraArgs: string[] = []): void {
  spawnWorkerCommand('start', extraArgs.includes('--json'));
}

export function runStopCommand(extraArgs: string[] = []): void {
  spawnWorkerCommand('stop', extraArgs.includes('--json'));
}

export function runRestartCommand(extraArgs: string[] = []): void {
  spawnWorkerCommand('restart', extraArgs.includes('--json'));
}

export function runStatusCommand(extraArgs: string[] = []): void {
  const json = extraArgs.includes('--json');
  const installed = resolvePluginRoot()?.version;
  // Runs while the worker answers, so status waits at most the check's own time limit.
  // A checkout or unreleased copy has no release version to compare, so nothing is said about releases.
  const trailer = json || !installed || !/^\d+\.\d+\.\d+/.test(installed) ? undefined : checkLatestRelease(installed).then(describeReleaseCheck);
  spawnWorkerCommand('status', json, trailer, checkNoteWriter().catch(() => null));
}

export function runServerApiKeyCommand(extraArgs: string[] = []): void {
  spawnBunWorkerCommand('server', ['api-key', ...extraArgs]);
}

export function runAdoptCommand(extraArgs: string[] = []): void {
  const pluginRoot = pluginRootOrExit();
  const bunPath = resolveBunOrExit();
  const workerScript = workerServiceScriptPath(pluginRoot);

  if (!existsSync(workerScript)) {
    console.error(styleText('red', `Worker script not found at: ${workerScript}`));
    console.error('The installation may be corrupted. Try: npx memindex install');
    process.exit(1);
  }

  const userCwd = process.cwd();
  spawnPlugin(bunPath, [workerScript, 'adopt', '--cwd', userCwd, ...extraArgs], pluginRoot);
}

export function runProjectCommand(extraArgs: string[] = []): void {
  if (extraArgs[0] === 'plan-move') {
    runProjectPlanMoveCommand(extraArgs.slice(1));
    return;
  }
  if (extraArgs[0] === 'move') {
    runProjectMoveCommand(extraArgs.slice(1));
    return;
  }
  spawnBunWorkerCommand('project', extraArgs);
}

export function runProjectPlanMoveCommand(extraArgs: string[]): void {
  const script = packagePluginScriptPath('project-plan-move.cjs');
  if (!existsSync(script)) throw new Error(`Project move planner not found at: ${script}`);
  spawnPlugin(resolveBunOrExit(), [script, ...extraArgs], process.cwd());
}

export function runProjectMoveCommand(extraArgs: string[] = []): void {
  const args = extraArgs.map((arg, index) => {
    if ((extraArgs[index - 1] === '--plan' && !arg.trim()) ||
        (arg.startsWith('--plan=') && !arg.slice('--plan='.length).trim())) {
      throw new Error('Usage: memindex projects move --plan <plan.json> [--apply]');
    }
    if (extraArgs[index - 1] === '--plan' && !arg.startsWith('--')) return resolve(process.cwd(), expandHome(arg));
    if (arg.startsWith('--plan=')) return `--plan=${resolve(process.cwd(), expandHome(arg.slice('--plan='.length)))}`;
    return arg;
  });
  spawnBunWorkerCommand('projects', ['move', ...args]);
}

export function runCleanupCommand(extraArgs: string[] = []): void {
  spawnBunWorkerCommand('cleanup', extraArgs);
}

export function runSnapshotCommand(extraArgs: string[] = []): void {
  const args = extraArgs.map((arg, index) =>
    index === 1 && extraArgs[0] === 'restore' && arg !== 'latest'
      ? resolve(process.cwd(), expandHome(arg))
      : arg);
  spawnBunWorkerCommand('snapshot', args);
}

export function runMcpCommand(): void {
  const mcpScript = packagePluginScriptPath('mcp-server.cjs');
  if (!existsSync(mcpScript)) {
    console.error(styleText('red', `MCP server script not found at: ${mcpScript}`));
    process.exit(1);
  }

  const child = spawnHidden(process.execPath, [mcpScript], {
    stdio: 'inherit',
    cwd: npmPackageRootDirectory(),
    env: sanitizeEnv(process.env),
  });

  child.on('error', (error) => {
    console.error(styleText('red', `Failed to start MCP server: ${error.message}`));
    process.exit(1);
  });

  child.on('close', (exitCode) => {
    process.exit(exitCode ?? 0);
  });
}

export function runHookCommand(extraArgs: string[] = []): void {
  const workerScript = join(pluginRootOrExit(), 'scripts', 'hook-runner.cjs');
  if (!existsSync(workerScript)) {
    console.error(styleText('red', `Hook script not found at: ${workerScript}`));
    process.exit(1);
  }

  const bunPath = resolveBunOrExit();
  const child = spawnHidden(bunPath, [workerScript, 'hook', ...extraArgs], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: sanitizeEnv(process.env),
  });

  child.on('error', (error) => {
    console.error(styleText('red', `Failed to start Cursor hook forwarding: ${error.message}`));
    process.exit(1);
  });

  child.on('close', (exitCode) => {
    process.exit(exitCode ?? 0);
  });
}

export async function runSearchCommand(queryParts: string[]): Promise<void> {
  pluginRootOrExit();

  const query = queryParts.join(' ').trim();
  if (!query) {
    console.error(styleText('red', 'Usage: npx memindex search <query>'));
    process.exit(1);
  }

  const searchUrl = buildWorkerUrl(`/api/search?query=${encodeURIComponent(query)}`);

  let response: Response;
  try {
    response = await fetch(searchUrl, await verifiedWorkerAuth(searchUrl));
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (isConnectionRefusedError(error)) {
      console.error(styleText('red', 'Worker is not running.'));
      console.error(`Start it with: ${styleText('bold', 'npx memindex start')}`);
      process.exit(1);
    }
    console.error(styleText('red', `Search failed: ${message}`));
    process.exit(1);
  }

  if (!response.ok) {
    if (response.status === 404) {
      console.error(styleText('red', 'Search endpoint not found. Is the worker running?'));
      console.error(`Try: ${styleText('bold', 'npx memindex start')}`);
      process.exit(1);
    }
    console.error(styleText('red', `Search failed: HTTP ${response.status}`));
    process.exit(1);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(styleText('red', `Search failed: invalid JSON response (${message})`));
    process.exit(1);
  }

  // /api/search answers in the MCP tool shape: print its rendered text.
  const content = (data as { content?: unknown } | null)?.content;
  if (Array.isArray(content)) {
    console.log(content
      .filter((block): block is { type: 'text'; text: string } => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n\n'));
    if ((data as { isError?: unknown }).isError === true) {
      process.exit(1);
    }
  } else if (typeof data === 'object' && data !== null) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(data);
  }
}

export function runTranscriptWatchCommand(): void {
  runTranscriptSubcommand('watch');
}

export function runTranscriptImportCommand(extraArgs: string[] = []): void {
  const args = extraArgs.map((arg, index) =>
    extraArgs[index - 1] === '--project-dir' ? resolve(process.cwd(), arg) : arg);
  runTranscriptSubcommand('import', args);
}

function runTranscriptSubcommand(subcommand: string, extraArgs: string[] = []): void {
  const pluginRoot = pluginRootOrExit();
  const bunPath = resolveBunOrExit();

  const transcriptWatcherPath = join(pluginRoot, 'scripts', 'transcript-watcher.cjs');

  if (!existsSync(transcriptWatcherPath)) {
    spawnBunWorkerCommand('transcript', [subcommand, ...extraArgs]);
    return;
  }

  spawnPlugin(bunPath, [transcriptWatcherPath, subcommand, ...extraArgs], pluginRoot, 'transcript watcher');
}

export function runMemoryIngestCommand(extraArgs: string[] = []): void {
  spawnBunWorkerCommand('memory', ['ingest', '--cwd', process.cwd(), ...extraArgs]);
}

export function runImportCommand(extraArgs: string[] = []): void {
  const args = extraArgs.map((arg, index) => {
    if (extraArgs[index - 1] === '--from' && !arg.startsWith('--')) return resolve(process.cwd(), expandHome(arg));
    if (arg.startsWith('--from=')) return `--from=${resolve(process.cwd(), expandHome(arg.slice('--from='.length)))}`;
    return arg;
  });
  const workerScript = packagePluginScriptPath('worker-service.cjs');
  if (!existsSync(workerScript)) {
    console.error(styleText('red', `Worker script not found at: ${workerScript}`));
    console.error('The installation may be corrupted. Try: npx memindex install');
    process.exit(1);
  }
  spawnPlugin(resolveBunOrExit(), [workerScript, 'import', ...args], dirname(dirname(workerScript)));
}

export function runExportCommand(extraArgs: string[] = []): void {
  const absolute = (value: string) => (value === '-' ? value : resolve(process.cwd(), expandHome(value)));
  let hasOut = false;
  let project: string | undefined;
  const args = extraArgs.map((arg, index) => {
    if (extraArgs[index - 1] === '--project') project = arg;
    if (arg.startsWith('--project=')) project = arg.slice('--project='.length);
    if (extraArgs[index - 1] === '--out' && !arg.startsWith('--')) { hasOut = true; return absolute(arg); }
    if (arg.startsWith('--out=')) { hasOut = true; return `--out=${absolute(arg.slice('--out='.length))}`; }
    return arg;
  });
  if (!hasOut) args.push('--out', resolve(process.cwd(), defaultExportFileName(project)));
  const workerScript = packagePluginScriptPath('worker-service.cjs');
  if (!existsSync(workerScript)) {
    console.error(styleText('red', `Worker script not found at: ${workerScript}`));
    console.error('The installation may be corrupted. Try: npx memindex install');
    process.exit(1);
  }
  spawnPlugin(resolveBunOrExit(), [workerScript, 'export', ...args], dirname(dirname(workerScript)));
}
