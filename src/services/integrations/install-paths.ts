import path from 'path';
import { homedir } from 'os';
import { existsSync } from 'fs';
import { MARKETPLACE_ROOT, devSourceFromCwdEnabled } from '../../shared/paths.js';
import { lookupWindowsCommand } from '../../shared/spawn.js';
import { resolvePluginRoot, sortPluginRootsByVersion } from '../../shared/worker-script-resolution.js';
import { findMissingPluginDependencies } from '../../shared/plugin-dependency-closure.js';

export const PLUGIN_NOT_INSTALLED_HINT = 'MemIndex is not installed yet. Run: npx memindex install';

// A checkout in the current folder is only a source with MEMINDEX_DEV_HOOK_SOURCE=1, and always
// after the installed copy: an installer must never save a cloned repository's script as a hook.
function devCheckoutRoots(): string[] {
  return devSourceFromCwdEnabled() ? [path.join(process.cwd(), 'plugin'), process.cwd()] : [];
}

function firstExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function pluginRoots(): string[] {
  const resolved = resolvePluginRoot()?.root;
  const devRoots = devCheckoutRoots();
  const candidates = [
    process.env.CLAUDE_PLUGIN_ROOT,
    process.env.PLUGIN_ROOT,
    resolved && !devRoots.includes(resolved) ? resolved : undefined,
    path.join(MARKETPLACE_ROOT, 'plugin'),
  ].filter((value): value is string => Boolean(value));

  const installed = [...new Set(candidates.map(candidate => {
    const absolute = path.resolve(candidate);
    return existsSync(path.join(absolute, 'plugin', 'scripts')) ? path.join(absolute, 'plugin') : absolute;
  }))].filter(candidate => existsSync(path.join(candidate, 'scripts')));
  return sortPluginRootsByVersion(installed.length ? installed : devRoots.filter(candidate => existsSync(path.join(candidate, 'scripts'))));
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

export function getBunAbsolutePath(): string {
  const pathResolvedBun = process.platform === 'win32'
    ? lookupWindowsCommand('bun')
    : null;
  const candidates = [
    ...(pathResolvedBun?.toLowerCase().endsWith('.exe') ? [pathResolvedBun] : []),
    path.join(homedir(), '.bun', 'bin', 'bun'),
    '/usr/local/bin/bun',
    '/usr/bin/bun',
    ...(process.platform === 'win32'
      ? [
          path.join(homedir(), '.bun', 'bin', 'bun.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'bun', 'bun.exe'),
        ]
      : []),
  ];

  return firstExisting(candidates) ?? 'bun';
}

export function getNodeAbsolutePath(): string {
  return process.execPath;
}
