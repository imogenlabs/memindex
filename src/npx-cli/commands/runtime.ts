import { spawnHidden } from '../../shared/spawn.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { styleText } from 'node:util';
import { getBunPath } from '../install/setup-runtime.js';
import { npmPackageRootDirectory } from '../utils/paths.js';
import { resolvePluginRoot, buildWorkerUrl } from '../../shared/worker-utils.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { expandHome } from '../../shared/expand-home.js';
import { defaultExportFileName } from '../../services/import/export-file-name.js';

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

function serverServiceScriptPath(pluginRoot: string): string {
  const scriptsDir = join(pluginRoot, 'scripts');
  const renamed = join(scriptsDir, 'server-service.cjs');
  if (existsSync(renamed)) {
    return renamed;
  }
  return join(scriptsDir, 'server-beta-service.cjs');
}

function packagePluginScriptPath(scriptName: string): string {
  return join(npmPackageRootDirectory(), 'plugin', 'scripts', scriptName);
}

function spawnPlugin(bunPath: string, args: string[], cwd: string, startFailureLabel = 'Bun'): void {
  const child = spawnHidden(bunPath, args, {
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

function spawnBunServerCommand(command: string, extraArgs: string[] = []): void {
  const pluginRoot = pluginRootOrExit();
  const bunPath = resolveBunOrExit();
  const serverScript = serverServiceScriptPath(pluginRoot);

  if (!existsSync(serverScript)) {
    console.error(styleText('red', `Server script not found at: ${serverScript}`));
    console.error('The installation may be corrupted. Try: npx memindex install');
    process.exit(1);
  }

  spawnPlugin(bunPath, [serverScript, command, ...extraArgs], pluginRoot);
}

export function runServerStartCommand(): void {
  spawnBunServerCommand('start');
}

export function runServerStopCommand(): void {
  spawnBunServerCommand('stop');
}

export function runServerRestartCommand(): void {
  spawnBunServerCommand('restart');
}

export function runServerStatusCommand(): void {
  spawnBunServerCommand('status');
}

export function runServerWorkerStartCommand(): void {
  spawnBunServerCommand('worker', ['start']);
}

export function runStartCommand(): void {
  spawnBunWorkerCommand('start');
}

export function runStopCommand(): void {
  spawnBunWorkerCommand('stop');
}

export function runRestartCommand(): void {
  spawnBunWorkerCommand('restart');
}

export function runStatusCommand(): void {
  spawnBunWorkerCommand('status');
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
  spawnBunWorkerCommand('project', extraArgs);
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
  const workerScript = packagePluginScriptPath('worker-service.cjs');
  if (!existsSync(workerScript)) {
    console.error(styleText('red', `Worker script not found at: ${workerScript}`));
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
    response = await fetch(searchUrl);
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

  if (typeof data === 'object' && data !== null) {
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
