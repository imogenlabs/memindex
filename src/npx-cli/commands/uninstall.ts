import * as p from '@clack/prompts';
import { launcherPaths, switchLauncherOff } from './codex-launcher.js';
import { styleText } from 'node:util';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, posix } from 'path';
import {
  claudeSettingsPath,
  installedPluginsPath,
  isPluginInstalled,
  knownMarketplacesPath,
  marketplaceDirectory,
  pluginsDirectory,
  writeJsonFileAtomic,
} from '../utils/paths.js';
import { writeFileAtomic } from '../../shared/atomic-json.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { logger } from '../../utils/logger.js';
import {
  clearClaudeAutoMemoryOverride,
  forgetClaudeAutoMemoryOwnership,
  ownsClaudeAutoMemoryOverride,
} from '../utils/claude-auto-memory.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, resolveDataDir } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { shutdownWorkerAndWait, type ShutdownResult } from '../../services/install/shutdown-helper.js';
import { getWorkerPort } from '../../shared/worker-utils.js';
import {
  normalizeRuntimeFlag,
  SERVER_RUNTIME_SETTINGS_KEYS,
  type InstallRuntimeId,
} from './server-runtime-setup.js';
import { captureCliEvent } from '../../services/telemetry/cli-telemetry.js';
import { removeTree } from '../../shared/safe-remove.js';

function readSelectedRuntime(): InstallRuntimeId {
  try {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    return normalizeRuntimeFlag(settings.MEMINDEX_RUNTIME) ?? 'worker';
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn('[uninstall] Could not read selected runtime from settings, defaulting to worker:', err);
    return 'worker';
  }
}

export function clearServerRuntimeSettings(
  keys: readonly string[],
  settingsPath: string = USER_SETTINGS_PATH,
): boolean {
  if (!existsSync(settingsPath)) return true;
  const result = updateSettingsDocument(settingsPath, {}, {}, document => {
    for (const key of keys) delete document[key];
  });
  if (result.status === 'refused') {
    console.warn('[uninstall] Could not write settings during server runtime cleanup:', result.error instanceof Error ? result.error.message : String(result.error));
    return false;
  }
  return true;
}

function removeMarketplaceDirectory(): boolean {
  const marketplaceDir = marketplaceDirectory();
  if (existsSync(marketplaceDir)) {
    removeTree(marketplaceDir, dirname(marketplaceDir));
    return true;
  }
  return false;
}

function removeCacheDirectory(): boolean {
  const cacheDirectory = join(pluginsDirectory(), 'cache', 'memindex', 'memindex');
  if (existsSync(cacheDirectory)) {
    removeTree(cacheDirectory, dirname(cacheDirectory));
    return true;
  }
  return false;
}

function removeFromKnownMarketplaces(): void {
  const knownMarketplaces = readJsonSafe<Record<string, any>>(knownMarketplacesPath(), {});
  if (knownMarketplaces['memindex']) {
    delete knownMarketplaces['memindex'];
    writeJsonFileAtomic(knownMarketplacesPath(), knownMarketplaces);
  }
}

function removeFromInstalledPlugins(): void {
  const installedPlugins = readJsonSafe<Record<string, any>>(installedPluginsPath(), {});
  if (installedPlugins.plugins?.['memindex@memindex']) {
    delete installedPlugins.plugins['memindex@memindex'];
    writeJsonFileAtomic(installedPluginsPath(), installedPlugins);
  }
}

const LEGACY_ALIAS_LINE_REGEX = /^\s*alias\s+memindex\s*=/;

function legacyAliasCandidateFiles(home: string): string[] {
  return [
    join(home, '.bashrc'),
    join(home, '.zshrc'),
    join(home, 'Documents', 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
  ];
}

/** Read-only alias discovery for doctor; multiline definitions require manual removal. */
export interface LegacyMemIndexAliasFile {
  filePath: string;
  spansMultipleLines: boolean;
}

export function findLegacyMemIndexAlias(home: string = homedir()): LegacyMemIndexAliasFile[] {
  const found: LegacyMemIndexAliasFile[] = [];
  for (const filePath of legacyAliasCandidateFiles(home)) {
    if (!existsSync(filePath)) continue;
    try {
      const lines = readFileSync(filePath, 'utf-8').split('\n');
      const aliasIndexes = legacyAliasLineIndexes(lines);
      if (aliasIndexes.length === 0) continue;
      found.push({
        filePath,
        spansMultipleLines: aliasIndexes.some((index) => aliasDefinitionSpansMultipleLines(lines, index)),
      });
    } catch {
      continue;
    }
  }
  return found;
}

function legacyAliasLineIndexes(lines: string[]): number[] {
  return lines.flatMap((line, index) => (LEGACY_ALIAS_LINE_REGEX.test(line) ? [index] : []));
}

/**
 * Whether the alias definition starting at `lines[start]` spans more than
 * that one physical line: a quote opened in the value that does not close
 * on the same line, or a trailing line-continuation backslash. Deleting
 * only the opening line of such a definition would leave its remaining
 * lines and closing quote behind and break the user's next shell, so the
 * strip below leaves any file carrying one untouched instead.
 */
function aliasDefinitionSpansMultipleLines(lines: string[], start: number): boolean {
  const line = lines[start];
  const valueStart = line.indexOf('=');
  const value = valueStart >= 0 ? line.slice(valueStart + 1) : line;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;
  for (const ch of value) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingleQuote) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDoubleQuote) inSingleQuote = !inSingleQuote;
    else if (ch === '"' && !inSingleQuote) inDoubleQuote = !inDoubleQuote;
  }
  if (inSingleQuote || inDoubleQuote) return true;
  let trailingBackslashes = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) trailingBackslashes++;
  return trailingBackslashes % 2 === 1;
}

export function stripLegacyMemIndexAlias(home: string = homedir()): void {
  const candidateFiles = legacyAliasCandidateFiles(home);

  const aliasLineRegex = LEGACY_ALIAS_LINE_REGEX;

  for (const filePath of candidateFiles) {
    if (!existsSync(filePath)) continue;
    let content: string;
    try {
      content = readFileSync(filePath, 'utf-8');
    } catch (error: unknown) {
      console.warn(`[memindex] Could not read ${filePath}:`, error instanceof Error ? error.message : String(error));
      continue;
    }
    const lines = content.split('\n');
    const aliasIndexes = legacyAliasLineIndexes(lines);
    if (aliasIndexes.length === 0) continue;
    if (aliasIndexes.some((index) => aliasDefinitionSpansMultipleLines(lines, index))) {
      console.warn(`[memindex] Legacy memindex alias in ${filePath} spans multiple lines; leaving the file untouched — remove the alias manually, then open a new shell.`);
      continue;
    }
    const filtered = lines.filter((line) => !aliasLineRegex.test(line));
    try {
      // The user's own shell rc: a crash mid-write must leave the previous
      // contents, never a truncated file, so write through the shared helper.
      writeFileAtomic(filePath, filtered.join('\n'));
      console.error(`Removed legacy memindex alias from ${filePath}`);
    } catch (error: unknown) {
      console.warn(`[memindex] Could not rewrite ${filePath}:`, error instanceof Error ? error.message : String(error));
    }
  }
}

/**
 * Removes memindex's entries from ~/.claude/settings.json. Returns a notice
 * for the uninstall output when a CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 was left in
 * place because memindex has no record of setting it, otherwise undefined.
 */
export function removeFromClaudeSettings(): string | undefined {
  const settings = readJsonSafe<Record<string, any>>(claudeSettingsPath(), {});
  let dirty = false;

  if (settings.enabledPlugins?.['memindex@memindex'] !== undefined) {
    delete settings.enabledPlugins['memindex@memindex'];
    dirty = true;
  }

  const ownsAutoMemoryOverride = ownsClaudeAutoMemoryOverride();
  const clearedOverride = ownsAutoMemoryOverride && clearClaudeAutoMemoryOverride(settings);
  if (clearedOverride) dirty = true;

  if (dirty) {
    writeJsonFileAtomic(claudeSettingsPath(), settings);
  }
  if (ownsAutoMemoryOverride) {
    try {
      forgetClaudeAutoMemoryOwnership();
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      logger.warn('SETTINGS', 'Uninstall could not clear MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED ownership record', { reason });
      const prefix = clearedOverride
        ? `Removed CLAUDE_CODE_DISABLE_AUTO_MEMORY from ${claudeSettingsPath()}, but could not`
        : 'Could not';
      return `${prefix} clear auto-memory ownership for ${claudeSettingsPath()} from MemIndex settings (${reason}). Remove this path from MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED_PATHS (and remove both MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED_PATHS and MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED if no other profiles remain).`;
    }
    return undefined;
  }
  // Installs made before the ownership record existed wrote this key with no
  // record, so an unowned "1" may still be ours. Leave it, but say so: a silent
  // leftover would keep Claude Code's auto-memory off after uninstall.
  if (settings.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY !== '1') return undefined;
  const notice = `Left CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 in ${claudeSettingsPath()}: memindex has no record of setting it. Delete it to turn Claude Code auto-memory back on.`;
  logger.warn('SETTINGS', 'Uninstall left an unowned CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 in place', { path: claudeSettingsPath() });
  return notice;
}

/** Exported for tests; `home` is injectable so tests never touch the real home directory. */
export function removeStrayMemIndexPaths(home: string = homedir()): number {
  let removedCount = 0;

  const npxRoot = join(home, '.npm', '_npx');
  if (existsSync(npxRoot)) {
    let hashDirs: string[] = [];
    try {
      hashDirs = readdirSync(npxRoot);
    } catch (error: unknown) {
      console.warn(`[uninstall] Could not read ${npxRoot}:`, error instanceof Error ? error.message : String(error));
    }
    for (const hashDir of hashDirs) {
      const candidate = join(npxRoot, hashDir, 'node_modules', 'memindex');
      if (!existsSync(candidate)) continue;
      try {
        removeTree(candidate, npxRoot);
        removedCount++;
      } catch (error: unknown) {
        console.warn(`[uninstall] Could not remove ${candidate}:`, error instanceof Error ? error.message : String(error));
      }
    }
  }

  const cacheRoot = join(home, '.cache', 'claude-cli-nodejs');
  if (existsSync(cacheRoot)) {
    let projectDirs: string[] = [];
    try {
      projectDirs = readdirSync(cacheRoot);
    } catch (error: unknown) {
      console.warn(`[uninstall] Could not read ${cacheRoot}:`, error instanceof Error ? error.message : String(error));
    }
    for (const projectDir of projectDirs) {
      const projectPath = join(cacheRoot, projectDir);
      let logEntries: string[] = [];
      try {
        logEntries = readdirSync(projectPath);
      } catch (error: unknown) {
        console.warn(`[uninstall] Could not read ${projectPath}:`, error instanceof Error ? error.message : String(error));
        continue;
      }
      for (const entry of logEntries) {
        if (!entry.startsWith('mcp-logs-plugin-memindex-')) continue;
        const logPath = join(projectPath, entry);
        try {
          removeTree(logPath, projectPath);
          removedCount++;
        } catch (error: unknown) {
          console.warn(`[uninstall] Could not remove ${logPath}:`, error instanceof Error ? error.message : String(error));
        }
      }
    }
  }

  const pluginDataDir = join(pluginsDirectory(), 'data', 'memindex-memindex');
  if (existsSync(pluginDataDir)) {
    try {
      removeTree(pluginDataDir, dirname(pluginDataDir));
      removedCount++;
    } catch (error: unknown) {
      console.warn(`[uninstall] Could not remove ${pluginDataDir}:`, error instanceof Error ? error.message : String(error));
    }
  }

  return removedCount;
}

export function uninstallShutdownNotice(result: ShutdownResult): { level: 'info' | 'warn'; message: string } | null {
  if (result.stopped) return result.workerWasRunning ? { level: 'info', message: 'Worker service stopped.' } : null;
  switch (result.blocker.kind) {
    case 'port-held-by-other-process':
      return { level: 'info', message: 'The worker port is held by another process, not a memindex worker; nothing to stop.' };
    case 'port-rebound': {
      const owner = result.blocker.ownerPid === null ? 'another process' : `another memindex worker (PID ${result.blocker.ownerPid})`;
      return { level: 'warn', message: `Worker service stopped, but ${owner} took its port again; continuing uninstall cleanup.` };
    }
    case 'worker-still-running':
      return { level: 'warn', message: `Worker service (PID ${result.blocker.pid}) did not confirm shutdown; continuing uninstall cleanup.` };
  }
}

/** PowerShell ends a single-quoted string at any of these; doubling one keeps it. */
const POWERSHELL_SINGLE_QUOTES = /['‘’‚‛]/g;

/**
 * Where the data directory that uninstall keeps is, and a command that removes
 * it. The directory honors MEMINDEX_DATA_DIR. Windows shells have no
 * `rm -rf`: PowerShell reads `-rf` as an unknown parameter and cmd has no `rm`.
 * Windows gets a PowerShell command with the path in single quotes, where
 * PowerShell expands nothing. Wrapping it in `powershell -c "…"` would let the
 * shell it is pasted into expand `$name` or `$(…)` in the path, and a
 * `…\$archive` directory would then remove its parent. Exported for tests.
 */
export function preservedDataDirectoryHint(
  dataDirectory: string = resolveDataDir(),
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): { location: string; removeCommand: string; shell: 'PowerShell' | 'sh' } {
  if (platform === 'win32') {
    const quoted = `'${dataDirectory.replace(POWERSHELL_SINGLE_QUOTES, (quote) => quote + quote)}'`;
    return { location: dataDirectory, removeCommand: `Remove-Item -LiteralPath ${quoted} -Recurse -Force`, shell: 'PowerShell' };
  }
  if (dataDirectory === posix.join(home, '.memindex')) {
    return { location: '~/.memindex', removeCommand: 'rm -rf ~/.memindex', shell: 'sh' };
  }
  // `--` because a relative MEMINDEX_DATA_DIR such as `-memory` would otherwise be read as options.
  return { location: dataDirectory, removeCommand: `rm -rf -- '${dataDirectory.replaceAll("'", "'\\''")}'`, shell: 'sh' };
}

export async function removeCursorIntegration(): Promise<number> {
  const { hasCursorIntegration, uninstallCursorHooks } = await import('../../services/integrations/CursorHooksInstaller.js');
  if (!hasCursorIntegration('user')) {
    console.log('  Cursor hooks + MCP not installed; nothing to remove.');
    return 0;
  }
  return uninstallCursorHooks('user');
}

export async function runUninstallCommand(): Promise<void> {
  p.intro(styleText(['bgRed', 'white'], ' memindex uninstall '));

  if (!isPluginInstalled()) {
    p.log.warn('memindex does not appear to be installed.');

    if (process.stdin.isTTY) {
      const shouldCleanup = await p.confirm({
        message: 'Clean up any remaining registration data anyway?',
        initialValue: false,
      });

      if (p.isCancel(shouldCleanup) || !shouldCleanup) {
        p.outro('Nothing to do.');
        return;
      }
    } else {
      p.outro('Nothing to do.');
      return;
    }
  } else if (process.stdin.isTTY) {
    const shouldContinue = await p.confirm({
      message: 'Are you sure you want to uninstall memindex?',
      initialValue: false,
    });

    if (p.isCancel(shouldContinue) || !shouldContinue) {
      p.cancel('Uninstall cancelled.');
      return;
    }
  }

  try {
    const workerPort = getWorkerPort();
    const notice = uninstallShutdownNotice(await shutdownWorkerAndWait(workerPort, 10000));
    if (notice?.level === 'warn') p.log.warn(notice.message);
    else if (notice) p.log.info(notice.message);
  } catch (error: unknown) {
    console.warn('[uninstall] Worker shutdown attempt failed:', error instanceof Error ? error.message : String(error));
  }

  const selectedRuntime = readSelectedRuntime();
  if (selectedRuntime === 'server') {
    if (existsSync(join(marketplaceDirectory(), 'docker-compose.yml'))) {
      p.log.info(
        'Server runtime detected. Tear down the bundled stack with '
          + '`docker compose down -v --remove-orphans` (stops + removes pg + redis/valkey).',
      );
    } else {
      p.log.info('Server runtime detected (externally managed stack — leaving Docker/pg/redis untouched).');
    }
    if (clearServerRuntimeSettings(SERVER_RUNTIME_SETTINGS_KEYS)) {
      p.log.info('Server runtime settings cleared from ~/.memindex/settings.json.');
    } else {
      p.log.error('Could not clear server runtime settings from ~/.memindex/settings.json. Repair the file and rerun uninstall.');
    }
  }

  let deepSeekHarnessCleanupFailed = false;
  try {
    const { uninstallDeepSeekHarness } = await import('../../services/integrations/DeepSeekHarnessInstaller.js');
    deepSeekHarnessCleanupFailed = await uninstallDeepSeekHarness() !== 0;
  } catch (error) {
    deepSeekHarnessCleanupFailed = true;
    p.log.error('DeepSeek Harness cleanup failed: ' + String(error));
  }
  if (deepSeekHarnessCleanupFailed) {
    p.log.error('DeepSeek Harness cleanup failed. Its plugin record and the marketplace directory were kept; repair DSH and re-run uninstall to finish. Other integrations are still removed.');
    process.exitCode = 1;
  }

  await p.tasks([
    {
      title: 'Removing marketplace directory',
      task: async () => {
        if (deepSeekHarnessCleanupFailed) {
          return `Marketplace directory kept for DeepSeek Harness ${styleText('yellow', '!')}`;
        }
        const removed = removeMarketplaceDirectory();
        return removed
          ? `Marketplace directory removed ${styleText('green', 'OK')}`
          : `Marketplace directory not found ${styleText('dim', 'skipped')}`;
      },
    },
    {
      title: 'Removing cache directory',
      task: async () => {
        const removed = removeCacheDirectory();
        return removed
          ? `Cache directory removed ${styleText('green', 'OK')}`
          : `Cache directory not found ${styleText('dim', 'skipped')}`;
      },
    },
    {
      title: 'Removing marketplace registration',
      task: async () => {
        removeFromKnownMarketplaces();
        return `Marketplace registration removed ${styleText('green', 'OK')}`;
      },
    },
    {
      title: 'Removing plugin registration',
      task: async () => {
        removeFromInstalledPlugins();
        return `Plugin registration removed ${styleText('green', 'OK')}`;
      },
    },
    {
      title: 'Removing from Claude settings',
      task: async () => {
        const autoMemoryNotice = removeFromClaudeSettings();
        return autoMemoryNotice
          ? `Claude settings updated. ${autoMemoryNotice} ${styleText('yellow', 'WARN')}`
          : `Claude settings updated ${styleText('green', 'OK')}`;
      },
    },
    {
      title: 'Removing legacy memindex shell alias',
      task: async () => {
        stripLegacyMemIndexAlias();
        return `Legacy alias check complete ${styleText('green', 'OK')}`;
      },
    },
    {
      title: 'Removing the codex launcher',
      task: async () => {
        const removed = switchLauncherOff(launcherPaths());
        return `${removed ? 'Codex launcher removed' : 'No codex launcher'} ${styleText('green', 'OK')}`;
      },
    },
    {
      title: 'Removing stray memindex caches and logs',
      task: async () => {
        const removed = removeStrayMemIndexPaths();
        return removed > 0
          ? `Stray paths removed: ${removed} ${styleText('green', 'OK')}`
          : `No stray paths found ${styleText('dim', 'skipped')}`;
      },
    },
  ]);

  const ideCleanups: Array<{ label: string; fn: () => Promise<number> | number }> = [
    { label: 'T3 Code provider plugins', fn: async () => {
      const { uninstallT3Code } = await import('../../services/integrations/T3CodeInstaller.js');
      return uninstallT3Code();
    }},
    { label: 'Pi memory', fn: async () => {
      const { uninstallPiExtension } = await import('../../services/integrations/PiInstaller.js');
      return uninstallPiExtension();
    }},
    { label: 'Cursor hooks + MCP', fn: removeCursorIntegration },
    { label: 'Windsurf hooks', fn: async () => {
      const { uninstallWindsurfHooks } = await import('../../services/integrations/WindsurfHooksInstaller.js');
      return uninstallWindsurfHooks();
    }},
    { label: 'Warp MCP server', fn: async () => {
      const { uninstallWarpMcpIntegration } = await import('../../services/integrations/McpIntegrations.js');
      return uninstallWarpMcpIntegration();
    }},
    { label: 'OpenCode plugin', fn: async () => {
      const { uninstallOpenCodePlugin } = await import('../../services/integrations/OpenCodeInstaller.js');
      return uninstallOpenCodePlugin();
    }},
    { label: 'OpenClaw plugin', fn: async () => {
      const { uninstallOpenClawPlugin } = await import('../../services/integrations/OpenClawInstaller.js');
      return uninstallOpenClawPlugin();
    }},
    { label: 'Codex CLI', fn: async () => {
      const { uninstallCodexCli } = await import('../../services/integrations/CodexCliInstaller.js');
      return uninstallCodexCli();
    }},
    { label: 'Antigravity CLI hooks + MCP', fn: async () => {
      const { uninstallAntigravityCliHooks } = await import('../../services/integrations/AntigravityCliHooksInstaller.js');
      return uninstallAntigravityCliHooks();
    }},
    { label: 'Gemini CLI capture hooks', fn: async () => {
      const { uninstallGeminiHooks } = await import('../../services/integrations/GeminiHooksInstaller.js');
      return uninstallGeminiHooks();
    }},
    { label: 'Kimi Code hooks + MCP', fn: async () => {
      const { uninstallKimiHooks } = await import('../../services/integrations/KimiHooksInstaller.js');
      return uninstallKimiHooks();
    }},
    { label: 'Copilot CLI hooks', fn: async () => {
      const { uninstallCopilotCliHooks } = await import('../../services/integrations/CopilotCliHooksInstaller.js');
      return uninstallCopilotCliHooks();
    }},
    { label: 'Copilot CLI MCP server', fn: async () => {
      const { uninstallCopilotCliMcpIntegration } = await import('../../services/integrations/McpIntegrations.js');
      return uninstallCopilotCliMcpIntegration();
    }},
    { label: 'Devin hooks + MCP', fn: async () => {
      const { uninstallDevinHooks } = await import('../../services/integrations/DevinHooksInstaller.js');
      return uninstallDevinHooks();
    } },
    { label: 'Muse Code hooks + MCP', fn: async () => {
      const { uninstallMuseHooks } = await import('../../services/integrations/MuseHooksInstaller.js');
      return uninstallMuseHooks();
    }},
    { label: 'Grok Build hooks + MCP', fn: async () => {
      const { uninstallGrokHooks } = await import('../../services/integrations/GrokHooksInstaller.js');
      return uninstallGrokHooks();
    }},
    { label: 'OMP hooks', fn: async () => {
      const { uninstallOmpHooks } = await import('../../services/integrations/OmpHooksInstaller.js');
      return uninstallOmpHooks();
    }},
    { label: 'Hermes Agent memory provider', fn: async () => {
      const { uninstallHermesIntegration } = await import('../../services/integrations/HermesInstaller.js');
      return uninstallHermesIntegration();
    }},
  ];

  for (const { label, fn } of ideCleanups) {
    try {
      const result = await fn();
      if (result === 0) {
        p.log.info(`${label}: removed.`);
      }
    } catch (error: unknown) {
      console.warn(`[uninstall] ${label} cleanup failed:`, error instanceof Error ? error.message : String(error));
    }
  }

  const dataDirectory = preservedDataDirectoryHint();
  p.note(
    [
      `Your data directory at ${styleText('cyan', dataDirectory.location)} was preserved.`,
      dataDirectory.shell === 'PowerShell'
        ? `To remove it manually, in PowerShell: ${dataDirectory.removeCommand}`
        : `To remove it manually: ${dataDirectory.removeCommand}`,
    ].join('\n'),
    'Note',
  );

  await captureCliEvent('uninstall_completed', {}, { person: true });

  p.outro(deepSeekHarnessCleanupFailed
    ? styleText('yellow', 'memindex has been uninstalled, except for DeepSeek Harness.')
    : styleText('green', 'memindex has been uninstalled.'));
}
