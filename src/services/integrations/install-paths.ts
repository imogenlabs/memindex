import path from 'path';
import { homedir } from 'os';
import { existsSync } from 'fs';
import { MARKETPLACE_ROOT, devSourceFromCwdEnabled } from '../../shared/paths.js';
import { lookupWindowsCommand } from '../../shared/spawn.js';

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

export function getPluginRootAbsolutePath(): string | null {
  const candidates = [
    process.env.CLAUDE_PLUGIN_ROOT,
    process.env.PLUGIN_ROOT,
    path.join(MARKETPLACE_ROOT, 'plugin'),
    ...devCheckoutRoots(),
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    const absolute = path.resolve(candidate);
    if (existsSync(path.join(absolute, 'scripts'))) {
      return absolute;
    }
  }
  return null;
}

function resolvePluginScript(scriptName: string): string | null {
  const root = getPluginRootAbsolutePath();
  const candidates = [
    root ? path.join(root, 'scripts', scriptName) : '',
    path.join(MARKETPLACE_ROOT, 'plugin', 'scripts', scriptName),
    ...devCheckoutRoots().map((root) => path.join(root, 'scripts', scriptName)),
  ];
  return firstExisting(candidates);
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
