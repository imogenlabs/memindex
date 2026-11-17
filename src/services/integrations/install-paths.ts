import path from 'path';
import { homedir } from 'os';
import { existsSync } from 'fs';
import { MARKETPLACE_ROOT, devSourceFromCwdEnabled } from '../../shared/paths.js';
import { lookupWindowsCommand } from '../../shared/spawn.js';
import { cacheWorkerScriptCandidates, pluginRootOfWorkerScript, sortPluginRootsByVersion } from '../../shared/worker-script-resolution.js';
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
  const candidates = [
    ...sortPluginRootsByVersion(cacheWorkerScriptCandidates().map(candidate => pluginRootOfWorkerScript(candidate.scriptPath))),
    path.join(MARKETPLACE_ROOT, 'plugin'),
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
