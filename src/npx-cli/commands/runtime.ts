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

/**
 * The plugin root the worker spawns from — the shared resolveWorkerScript()
 * oracle (cache, marketplace, or dev checkout) — or exit(1) when none exists.
 * A cache-only install the hooks run from is therefore not "not installed".
 */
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
  // Plan §1c line 149: prefer the renamed `server-service.cjs`, but fall
  // back to the legacy `server-beta-service.cjs` for installed plugin
  // caches that pre-date the rename (forced reinstall not required).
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

/**
 * Spawn a plugin .cjs script under Bun with inherited stdio, exiting this
 * process with the child's exit code. `args[0]` is the script path. Sanitizes
 * host CLI bleed-through and Anthropic credentials before launch; credentials
 * are re-read from ~/.memindex/.env at SDK spawn time (#2357 / #2375).
 */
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

// Phase 10 — start the BullMQ generation worker (no HTTP). Use this in
// Compose to scale generation horizontally while a single (or multiple)
// HTTP-only server replicas serve writes/reads.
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

/**
 * Replays Claude Code transcripts into memory. A relative --project-dir is
 * made absolute here, because the plugin script runs from the plugin root.
 */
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

// The worker script runs from the plugin root, so the directory the user ran
// this in travels as --cwd, as it does for adopt. Another checkout is chosen
// with --source, which resolves against this directory.
export function runMemoryIngestCommand(extraArgs: string[] = []): void {
  spawnBunWorkerCommand('memory', ['ingest', '--cwd', process.cwd(), ...extraArgs]);
}

/**
 * `memindex import`. Runs this package's own worker script, which knows the
 * command even when an older plugin is still installed (an older script has
 * no `import` and would start a worker instead). The script runs from the
 * plugin root, so a relative --from is made absolute here first.
 */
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

/**
 * `memindex export`. Like `import`, runs this package's own worker script. The
 * script runs from the plugin root, so the file is named here: a relative
 * --out is made absolute, and without --out the file goes in the folder the
 * command was run from.
 */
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
