import path, { delimiter, isAbsolute, join } from 'path';
import { existsSync, lstatSync, realpathSync } from 'fs';
import { MARKETPLACE_ROOT, devSourceFromCwdEnabled } from '../../shared/paths.js';
import { lookupWindowsCommand } from '../../shared/spawn.js';
import { bunCommonPaths, isExecutableFile, spawnVersionProbe } from '../../npx-cli/install/tool-path.js';
import { cacheWorkerScriptCandidates, pluginRootOfWorkerScript, sortPluginRootsByVersion } from '../../shared/worker-script-resolution.js';
import { findMissingPluginDependencies } from '../../shared/plugin-dependency-closure.js';

export const PLUGIN_NOT_INSTALLED_HINT = 'MemIndex is not installed yet. Run: npx memindex install';

// A checkout in the current folder is only a source with MEMINDEX_DEV_HOOK_SOURCE=1, and always
// after the installed copy: an installer must never save a cloned repository's script as a hook.
function devCheckoutRoots(): string[] {
  return devSourceFromCwdEnabled() ? [path.join(process.cwd(), 'plugin'), process.cwd()] : [];
}

function normalizePluginRoot(root: string): string {
  const absolute = path.resolve(root);
  return existsSync(path.join(absolute, 'plugin', 'scripts')) ? path.join(absolute, 'plugin') : absolute;
}

function explicitPluginRoot(): string | null {
  const root = process.env.CLAUDE_PLUGIN_ROOT || process.env.PLUGIN_ROOT;
  return root ? normalizePluginRoot(root) : null;
}

function pluginRoots(): string[] {
  const explicit = explicitPluginRoot();
  if (explicit) return existsSync(path.join(explicit, 'scripts')) ? [explicit] : [];

  const devRoots = devCheckoutRoots();
  // The marketplace folder keeps its path across releases, so it goes first: tools whose settings
  // name it keep working after an update. A cache folder (named by version, deleted by Claude Code
  // after an update) is used only when the marketplace copy is missing or its dependencies are not
  // complete; completeRootFirst() makes that choice.
  const candidates = [
    path.join(MARKETPLACE_ROOT, 'plugin'),
    ...sortPluginRootsByVersion(cacheWorkerScriptCandidates().map(candidate => pluginRootOfWorkerScript(candidate.scriptPath))),
  ];

  const installed = [...new Set(candidates.map(normalizePluginRoot))]
    .filter(candidate => existsSync(path.join(candidate, 'scripts')));
  return installed.length ? installed : devRoots.filter(candidate => existsSync(path.join(candidate, 'scripts')));
}

function completeRootFirst(roots: string[]): string | null {
  return roots.find(root => findMissingPluginDependencies(root, { includeOptional: true }).length === 0)
    ?? roots.find(root => findMissingPluginDependencies(root).length === 0)
    ?? roots[0] ?? null;
}

export function getPluginRootAbsolutePath(): string | null {
  return completeRootFirst(pluginRoots());
}

function resolvePluginScript(scriptName: string): string | null {
  const root = completeRootFirst(pluginRoots().filter(candidate => existsSync(path.join(candidate, 'scripts', scriptName))));
  return root ? path.join(root, 'scripts', scriptName) : null;
}

export function getMcpServerAbsolutePath(): string | null {
  return resolvePluginScript('mcp-server.cjs');
}

export function getWorkerServiceAbsolutePath(): string | null {
  return resolvePluginScript('worker-service.cjs');
}

export function getHookScriptAbsolutePath(): string | null {
  return resolvePluginScript('hook-runner.cjs');
}

/**
 * The runtime behind a `bun` on PATH, as Bun reports it. A version-manager
 * shim (mise, asdf, proto) is runnable from the installer's shell but not from
 * a host with a minimal PATH, so the shim itself is not baked.
 */
function bunRuntimeOnPath(): string | null {
  try {
    const result = spawnVersionProbe('bun', ['-e', 'process.stdout.write(process.execPath)']);
    const runtime = result.status === 0 ? result.stdout.trim() : '';
    return path.isAbsolute(runtime) && isExecutableFile(runtime) ? runtime : null;
  } catch {
    return null;
  }
}

export function getBunAbsolutePath(commonPaths: string[] = bunCommonPaths()): string {
  const pathResolvedBun = process.platform === 'win32'
    ? lookupWindowsCommand('bun')
    : null;
  const candidates = [
    ...(pathResolvedBun?.toLowerCase().endsWith('.exe') ? [pathResolvedBun] : []),
    ...commonPaths,
  ];

  return candidates.find(isExecutableFile)
    ?? (process.platform === 'win32' ? null : bunRuntimeOnPath())
    ?? 'bun';
}

/**
 * The runtime to write into a tool's settings. Homebrew's process.execPath is inside a folder named
 * by version (Cellar/node/25.8.1_1/bin/node) that the next `brew upgrade` deletes, so when the same
 * name on PATH (node, or bun when the installer runs under Bun) is a link to this same program, that
 * link is written instead.
 */
export function getNodeAbsolutePath(
  execPath: string = process.execPath,
  pathEnv: string = process.env.PATH ?? '',
): string {
  if (process.platform === 'win32') return execPath;
  let real: string;
  try { real = realpathSync(execPath); } catch { return execPath; }
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, path.basename(execPath));
    if (candidate === execPath) continue;
    try {
      if (lstatSync(candidate).isSymbolicLink() && realpathSync(candidate) === real) return candidate;
    } catch { /* not on this PATH entry */ }
  }
  return execPath;
}

/** The first `name` on PATH that is a link (Homebrew's bin/node), so it survives `brew upgrade`. */
function runtimeLinkOnPath(name: string, pathEnv = process.env.PATH ?? ''): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    try { if (lstatSync(candidate).isSymbolicLink() && existsSync(realpathSync(candidate))) return candidate; } catch { /* next */ }
  }
  return null;
}

/** The runtime to write instead of a Homebrew version-folder runtime, or null to leave the command as it is. */
export function stableRuntimeFor(command: unknown): string | null {
  if (typeof command !== 'string') return null;
  const match = command.replace(/\\\\/g, '\\').replace(/\\/g, '/').match(/\/Cellar\/(?:node|bun)\/[^/]+\/bin\/(node|bun)$/);
  if (!match) return null;
  const replacement = existsSync(command) ? getNodeAbsolutePath(command) : runtimeLinkOnPath(match[1]);
  return replacement && replacement !== command ? replacement : null;
}

