import path from 'path';
import { homedir } from 'os';
import { existsSync } from 'fs';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';
import { lookupWindowsCommand } from '../../shared/spawn.js';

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
    path.join(process.cwd(), 'plugin'),
    process.cwd(),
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
    path.join(process.cwd(), 'plugin', 'scripts', scriptName),
  ];
  return firstExisting(candidates);
}

export function getMcpServerAbsolutePath(): string | null {
  return resolvePluginScript('mcp-server.cjs');
}

export function getWorkerServiceAbsolutePath(): string | null {
  return resolvePluginScript('worker-service.cjs');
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
