import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { legacyNamesOf } from '../shared/env-compat.js';
import { findMissingPluginDependencies } from '../shared/plugin-dependency-closure.js';
import { sortPluginRootsByVersion } from '../shared/worker-script-resolution.js';

function newestFirst(a: string, b: string): number {
  const numbers = (value: string) => basename(value).replace(/^v/, '').split('-')[0].split('.').map(Number);
  const left = numbers(a);
  const right = numbers(b);
  for (let i = 0; i < 3; i++) {
    const difference = (right[i] || 0) - (left[i] || 0);
    if (difference) return difference;
  }
  return Number(a.includes('-')) - Number(b.includes('-')) || (a < b ? 1 : a > b ? -1 : 0);
}

function versionDirectories(root: string, nodeVersions = false): string[] {
  try {
    return readdirSync(root)
      .filter(name => (nodeVersions ? /^v?\d/ : /^\d/).test(name))
      .sort(newestFirst)
      .map(name => join(root, name))
      .filter(dir => {
        try { return statSync(dir).isDirectory() && !existsSync(join(dir, '.orphaned_at')); }
        catch { return false; }
      });
  } catch {
    return [];
  }
}

interface NodeLocation {
  home: string;
  env: NodeJS.ProcessEnv;
  nodeExecutable: string;
}

function firstFile(candidates: string[], fallback: string): string {
  return candidates.find(candidate => {
    try { return statSync(candidate).isFile(); } catch { return false; }
  }) ?? fallback;
}

function nodeCandidates({ home, env }: NodeLocation) {
  const versioned = [
    ...versionDirectories(join(home, '.nvm/versions/node'), true).map(dir => join(dir, 'bin/node.exe')),
    ...(env.NVM_HOME ? versionDirectories(env.NVM_HOME, true).map(dir => join(dir, 'node.exe')) : []),
  ];
  const path = env.PATH ?? env.Path ?? '';
  const stable = [
    join(home, '.local/bin/node.exe'),
    ...(env.NVM_SYMLINK ? [join(env.NVM_SYMLINK, 'node.exe')] : []),
    ...path.split(';').filter(Boolean).map(dir => join(dir.replace(/^"|"$/g, ''), 'node.exe')),
    join(env.VOLTA_HOME || join(home, '.volta'), 'bin/node.exe'),
  ];
  return { versioned, stable };
}

// Used by the launcher at run time: same order the bash hooks used (newest version first).
export function resolveWindowsNode(location: NodeLocation): string {
  const { versioned, stable } = nodeCandidates(location);
  return firstFile([...versioned, ...stable], location.nodeExecutable);
}

// Saved into the hooks at install time: a version-specific folder disappears when the user
// switches Node versions, so prefer the symlink, shim or PATH entry that survives.
export function resolveStableWindowsNode(location: NodeLocation): string {
  const { versioned, stable } = nodeCandidates(location);
  return firstFile([...stable, ...versioned], location.nodeExecutable);
}

interface LauncherOptions extends NodeLocation {
  spawn: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  exit: (code: number) => void;
  diagnostic: (message: string) => void;
}

export function launchWindowsHook(args: string[], overrides: Partial<LauncherOptions> = {}): void {
  const options: LauncherOptions = {
    env: process.env,
    home: homedir(),
    nodeExecutable: process.execPath,
    spawn,
    exit: code => { process.exit(code); },
    diagnostic: message => { process.stderr.write(`${message}\n`); },
    ...overrides,
  };
  const { env, home, diagnostic } = options;
  const setup = args[0] === 'version-check.js';
  const fail = (message: string, status = 1) => {
    diagnostic(message);
    options.exit(setup ? status : 0);
  };
  const setting = (key: string) => [key, ...legacyNamesOf(key)]
    .map(name => env[name]).find(value => value !== undefined && value !== '');
  const event = args.at(-3) === 'hook' ? args.at(-1) : undefined;
  const disable = event === 'observation' ? 'MEMINDEX_DISABLE_OBSERVATION'
    : event === 'file-context' ? 'MEMINDEX_DISABLE_FILE_CONTEXT' : undefined;
  if (disable && (setting('MEMINDEX_DISABLE_TOOL_HOOKS') === '1' || setting(disable) === '1')) {
    options.exit(0);
    return;
  }
  const config = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const roots = [
    env.CLAUDE_PLUGIN_ROOT || env.PLUGIN_ROOT,
    ...versionDirectories(join(config, 'plugins/cache/memindex/memindex')),
    join(config, 'plugins/marketplaces/memindex/plugin'),
  ];
  const scripts = setup ? ['version-check.js'] : ['bun-runner.js', args[1]];
  const available = sortPluginRootsByVersion(roots.filter((candidate): candidate is string => Boolean(candidate)).map(candidate => {
    const plugin = existsSync(join(candidate, 'plugin/scripts')) ? join(candidate, 'plugin') : candidate;
    return scripts.every(script => existsSync(join(plugin, 'scripts', script))) ? plugin : null;
  }).filter((candidate): candidate is string => candidate !== null));
  const root = available.find(candidate => findMissingPluginDependencies(candidate, { includeOptional: true }).length === 0)
    ?? available.find(candidate => findMissingPluginDependencies(candidate).length === 0)
    ?? available[0];
  if (!root) {
    fail(setup ? 'memindex: version-check.js not found' : 'memindex: plugin scripts not found');
    return;
  }
  const scriptArgs = args.map((arg, index) => index < scripts.length ? join(root!, 'scripts', arg) : arg);
  try {
    const node = resolveWindowsNode(options);
    const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
    const childEnv = { ...env };
    for (const key of Object.keys(childEnv)) {
      if (key.toUpperCase() === 'PATH') delete childEnv[key];
    }
    childEnv[pathKey] = [dirname(node), join(home, '.local/bin'), env[pathKey]].filter(Boolean).join(';');
    const child = options.spawn(node, scriptArgs, {
      stdio: 'inherit', env: childEnv, shell: false, windowsHide: true,
    });
    child.once('error', error => fail(`memindex: hook command failed (${error.message})`));
    child.once('exit', status => {
      if (status === 0) options.exit(0);
      else fail(`memindex: hook command failed (exit ${status ?? 1})`, status ?? 1);
    });
  } catch (error) {
    fail(`memindex: hook command failed (${error instanceof Error ? error.message : String(error)})`);
  }
}
