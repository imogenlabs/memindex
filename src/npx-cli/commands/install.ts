import { getOrCreateWorkerSecret, verifiedWorkerAuth } from '../../shared/worker-auth.js';
import * as p from '@clack/prompts';
import { styleText } from 'node:util';
import { spawn, spawnSync } from 'child_process';
import { printTelemetryNotice } from './telemetry.js';
import { captureCliEvent } from '../../services/telemetry/cli-telemetry.js';
import { buildSpawnSyncInvocation, lookupWindowsCommand, spawnHidden } from '../../shared/spawn.js';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { readProjectAttribution, replaceOwnedFiles } from '../../shared/owned-file-install.js';
import { copyBundledFiles, syncBundledSkills } from '../../shared/bundled-skills.js';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { loadMemIndexEnv, saveMemIndexEnv } from '../../shared/EnvManager.js';
import { getInstalledPluginPath } from '../../services/integrations/OpenCodeInstaller.js';
import { ensureWorkerStarted, getLastWorkerBootFailure, type WorkerStartResult } from '../../services/worker-spawner.js';
import { formatHostForUrl, resolveWorkerScript, parseWorkerPortValue, InvalidWorkerPortError } from '../../shared/worker-utils.js';
import {
  ensureBun,
  ensureUv,
  installPluginDependencies,
  provisionTreeSitterCli,
  writeInstallMarker,
  isInstallCurrent,
} from '../install/setup-runtime.js';
import { normalizeRuntimeFlag } from './server-runtime-setup.js';
import { checkNoteWriter } from './doctor-note-writer.js';
import { inspectGrokBot } from '../../services/integrations/GrokBotInstaller.js';
import { ErrorSeverity } from '../install/error-taxonomy.js';
import {
  clearLastInstallError,
  createInstallSummary,
  flushSummary,
  installerError,
  InstallAbortError,
  type InstallSummary,
} from '../install/error-reporter.js';
import { PROVIDER_PROMPT_MESSAGE, buildProviderOptions, type PromptProvider } from '../install/provider-choice.js';
import { hostingOfferLines } from '../install/hosting-offer.js';
import { describeInstallChoices, wantsNoPrompts, workerNotReadyMessage } from '../install/agent-install.js';
import { configureWindowsHooks } from '../install/windows-hooks.js';
import { refreshHookArtifacts } from '../install/hook-artifacts.js';
import { migrateInstalledHookCommands } from '../install/migrate-hook-commands.js';
import { claudeHasStatusLine, installClaudeStatusLine } from '../install/status-line.js';
import {
  buildAnthropicMaxLocalSettings,
  buildHostObserverSettings,
  buildPersonalOpenRouterSettings,
} from '../provider-settings.js';

function getSetting<K extends keyof SettingsDefaults>(key: K): SettingsDefaults[K] {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)[key];
}

const isInteractive = process.stdin.isTTY === true && !wantsNoPrompts(process.argv);

const TREE_SITTER_INSTALL_BUDGET_MS = 2 * 60 * 1000;

function detectInstallMethod(): string {
  const agent = process.env.npm_config_user_agent ?? '';
  const name = agent.split('/')[0]?.trim().toLowerCase();
  if (name === 'npm' || name === 'bun' || name === 'pnpm' || name === 'yarn') return name;
  if (process.versions.bun) return 'bun';
  return 'unknown';
}

function readClaudeCodeVersionOutput(): string | undefined {
  const command = process.platform === 'win32'
    ? (lookupWindowsCommand('claude') ?? 'claude.cmd')
    : 'claude';
  const invocation = buildSpawnSyncInvocation(command, ['--version'], {
    timeout: 5000,
    encoding: 'utf-8',
  });
  const result = spawnSync(invocation.command, invocation.args, invocation.options);
  const output = (result.stdout ?? '').trim();
  if (!output) return undefined;
  return output.split(/\s+/)[0].slice(0, 40) || undefined;
}

function detectClaudeCodeVersion(): string | undefined {
  try {
    return readClaudeCodeVersionOutput();
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn('[install] Could not detect Claude Code version:', err);
    return undefined;
  }
}

interface TaskDescriptor {
  title: string;
  task: (message: (msg: string) => void) => Promise<string>;
}

async function runTasks(tasks: TaskDescriptor[]): Promise<void> {
  if (isInteractive) {
    await p.tasks(tasks);
  } else {
    for (const t of tasks) {
      const result = await t.task((msg: string) => console.log(`  ${msg}`));
      console.log(`  ${result}`);
    }
  }
}

function startHeartbeat(message: (msg: string) => void, label: string): () => void {
  message(label);
  if (!isInteractive) return () => {};
  const started = Date.now();
  const timer = setInterval(() => {
    const elapsed = Math.round((Date.now() - started) / 1000);
    message(`${label} ${styleText('dim', `(${elapsed}s — still working)`)}`);
  }, 1000);
  return () => clearInterval(timer);
}

/** On while captureQuietly holds the console: a tool's lines then reach it with errors kept apart, terminal or not. */
let repairCapture = false;

async function bufferConsole<T>(fn: () => Promise<T>): Promise<{ result: T; output: string }> {
  if (!isInteractive || repairCapture) {
    const result = await fn();
    return { result, output: '' };
  }
  let buffer = '';
  const append = (...args: unknown[]) => {
    buffer += args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ') + '\n';
  };
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = append;
  console.error = append;
  console.warn = append;
  try {
    const result = await fn();
    return { result, output: buffer };
  } finally {
    console.log = orig.log;
    console.error = orig.error;
    console.warn = orig.warn;
  }
}

const log = {
  info: (msg: string) => isInteractive ? p.log.info(msg) : console.log(`  ${msg}`),
  success: (msg: string) => isInteractive ? p.log.success(msg) : console.log(`  ${msg}`),
  warn: (msg: string) => isInteractive ? p.log.warn(msg) : console.warn(`  ${msg}`),
  error: (msg: string) => isInteractive ? p.log.error(msg) : console.error(`  ${msg}`),
};
import {
  claudeSettingsPath,
  ensureDirectoryExists,
  installedPluginsPath,
  IS_WINDOWS,
  knownMarketplacesPath,
  marketplaceDirectory,
  npmPackagePluginDirectory,
  npmPackageRootDirectory,
  pluginCacheDirectory,
  pluginsDirectory,
  readPluginVersion,
  writeJsonFileAtomic,
} from '../utils/paths.js';
import { describePrunedVersion, prunePluginCacheSafely } from '../utils/prune-cache.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import {
  forgetClaudeAutoMemoryOwnership,
  recordClaudeAutoMemoryOwnership,
} from '../utils/claude-auto-memory.js';
import { readFlatSettings } from '../utils/settings.js';
import { shutdownWorkerAndWait, type ShutdownBlocker } from '../../services/install/shutdown-helper.js';
import { WORKER_EXIT_WAIT_MS } from '../../services/install/shutdown-budget.js';
import { holdSpawnLock, SPAWN_LOCK_STALE_MS } from '../../shared/worker-spawn-gate.js';
import { readOwnedWorkerPidInfo, type PidInfo } from '../../supervisor/process-registry.js';
import { isWorkerAutostartDisabled } from '../../shared/worker-autostart.js';
import { detectInstalledIDEs } from './ide-detection.js';
import { findOutOfDateTools, repairSettingsInPlace, repairTextInPlace, shortPath, toolForHookFile } from '../install/set-up-integrations.js';
import { getMcpServerAbsolutePath } from '../../services/integrations/install-paths.js';
import { initialIDESelection } from './ide-detection.js';
import { canonicalIntegrationId } from '../../shared/integration-id.js';
import { checkWindowsGitBash } from '../utils/windows-git-bash-preflight.js';
import { stripLegacyMemIndexAlias } from './uninstall.js';
import { removeTree } from '../../shared/safe-remove.js';

function registerMarketplace(): void {
  const knownMarketplaces = readJsonSafe<Record<string, any>>(knownMarketplacesPath(), {});

  knownMarketplaces['memindex'] = {
    source: {
      source: 'directory',
      path: marketplaceDirectory(),
    },
    installLocation: marketplaceDirectory(),
    lastUpdated: new Date().toISOString(),
    autoUpdate: false,
  };

  ensureDirectoryExists(pluginsDirectory());
  writeJsonFileAtomic(knownMarketplacesPath(), knownMarketplaces);
}

function registerPlugin(version: string): void {
  const installedPlugins = readJsonSafe<Record<string, any>>(installedPluginsPath(), {});

  if (!installedPlugins.version) installedPlugins.version = 2;
  if (!installedPlugins.plugins) installedPlugins.plugins = {};

  const cachePath = pluginCacheDirectory(version);
  const now = new Date().toISOString();

  installedPlugins.plugins['memindex@memindex'] = [
    {
      scope: 'user',
      installPath: cachePath,
      version,
      installedAt: now,
      lastUpdated: now,
    },
  ];

  writeJsonFileAtomic(installedPluginsPath(), installedPlugins);
}

function enablePluginInClaudeSettings(): void {
  const settings = readJsonSafe<Record<string, any>>(claudeSettingsPath(), {});

  if (!settings.enabledPlugins) settings.enabledPlugins = {};
  settings.enabledPlugins['memindex@memindex'] = true;

  writeJsonFileAtomic(claudeSettingsPath(), settings);
}

export function disableClaudeAutoMemory(): boolean {
  const settings = readJsonSafe<Record<string, any>>(claudeSettingsPath(), {});
  const env = (settings.env && typeof settings.env === 'object') ? settings.env : {};

  if (env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === '1') {
    return false;
  }

  recordClaudeAutoMemoryOwnership();
  settings.env = { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  try {
    writeJsonFileAtomic(claudeSettingsPath(), settings);
  } catch (error: unknown) {
    // A record without the key would let a later uninstall remove a "1" the
    // user sets by hand afterwards.
    forgetClaudeAutoMemoryOwnership();
    throw error;
  }
  return true;
}

async function offerClaudeStatusLine(options: InstallOptions): Promise<void> {
  try {
    if (options.statusLine === false || (options.update && options.statusLine !== true) || claudeHasStatusLine()) return;
    let accept = options.statusLine === true;
    if (!accept && isInteractive) {
      const answer = await p.confirm({
        message: 'Show whether memory is saving in the Claude Code status line? (it turns red if saving stops)',
        initialValue: true,
      });
      if (p.isCancel(answer)) return;
      accept = answer === true;
    }
    if (!accept) {
      log.info('Claude Code: status line not set. Add it any time with: npx memindex install --status-line');
      return;
    }
    if (installClaudeStatusLine() === 'set') {
      log.success('Claude Code: status line set. It shows "memory: saved N min ago" and turns red when saving stops.');
    }
  } catch (error: unknown) {
    log.warn(`Claude Code: could not set the status line (${error instanceof Error ? error.message : String(error)}).`);
  }
}

type ClaudeAutoMemoryChoice = 'disable' | 'leave-enabled' | 'not-applicable';

async function resolveClaudeAutoMemoryChoice(
  selectedIDEs: string[],
  options: InstallOptions,
): Promise<ClaudeAutoMemoryChoice> {
  if (!selectedIDEs.includes('claude-code')) {
    return 'not-applicable';
  }

  if (options.disableAutoMemory) {
    return 'disable';
  }

  if (options.update) return 'not-applicable';

  if (!isInteractive) {
    return 'leave-enabled';
  }

  const choice = await p.select<'leave-enabled' | 'disable'>({
    message: 'Disable Claude Code auto-memory?',
    options: [
      {
        value: 'leave-enabled',
        label: 'Leave enabled',
        hint: 'Recommended; keeps Claude Code native memory visible on startup.',
      },
      {
        value: 'disable',
        label: 'Disable auto-memory',
        hint: 'Only if you explicitly want memindex to replace native startup memory.',
      },
    ],
    initialValue: 'leave-enabled',
  });

  if (p.isCancel(choice) || typeof choice === 'symbol') {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }

  return choice;
}

export function makeIDETask(ideId: string, summary: InstallSummary, dshProfile?: string, updateRefresh = false, startWorker = true): TaskDescriptor | null {
  const recordFailure = (label: string, output: string) => {
    installerError(ErrorSeverity.FAIL_LOUD_PER_IDE, {
      component: label,
      ide: ideId,
      phase: 'ide-install',
      cause: new Error(label),
      details: output && output.trim().length > 0 ? output.trim().slice(0, 4000) : undefined,
    }, summary);
  };

  switch (ideId) {
    case 'claude-code': {
      return {
        title: 'Claude Code: registering plugin',
        task: async () => {
          try {
            const manifest = JSON.parse(readFileSync(join(marketplaceDirectory(), 'plugin/hooks/hooks.json'), 'utf-8'));
            const groups = manifest.hooks?.PreCompact;
            const installed = Array.isArray(groups) && groups.some(group =>
              Array.isArray(group.hooks) && group.hooks.some((hook: { type?: string; command?: string; async?: boolean }) =>
                hook.type === 'command' && hook.async !== true
                && typeof hook.command === 'string' && hook.command.includes('hook claude-code summarize')));
            if (!installed) throw new Error('Session backup before compaction is unavailable. Run `npx memindex repair`.');
          } catch (error) {
            recordFailure('Claude Code: hook installation failed', error instanceof Error ? error.message : String(error));
            return `Claude Code: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Claude Code: plugin registered ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'cursor': {
      return {
        title: 'Cursor: installing hooks + MCP',
        task: async (message) => {
          message('Loading Cursor installer…');
          const { installCursorHooks, configureCursorMcp } = await import('../../services/integrations/CursorHooksInstaller.js');
          message('Installing Cursor hooks…');
          const { result: cursorResult, output: hooksOutput } = await bufferConsole(() => installCursorHooks('user'));
          if (cursorResult !== 0) {
            recordFailure('Cursor: hook installation failed', hooksOutput);
            return `Cursor: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          message('Configuring Cursor MCP…');
          const { result: mcpResult } = await bufferConsole(async () => configureCursorMcp('user'));
          if (mcpResult === 0) {
            return `Cursor: hooks + MCP installed ${styleText('green', 'OK')}`;
          }
          return `Cursor: hooks installed; MCP setup failed — run \`npx memindex mcp\` ${styleText('yellow', '!')}`;
        },
      };
    }

    case 'grok-bot': {
      return {
        title: 'Grok Bot: installing transcript watch',
        task: async (message) => {
          message('Configuring Grok Bot transcript watch…');
          const { setUpGrokBot, GROK_BOT_STANDING_INSTRUCTION } = await import('../../services/integrations/GrokBotInstaller.js');
          let setup: ReturnType<typeof setUpGrokBot>;
          try {
            setup = setUpGrokBot();
          } catch (err) {
            recordFailure('Grok Bot: transcript watch installation failed', err instanceof Error ? err.message : String(err));
            return `Grok Bot: transcript watch installation failed ${styleText('red', 'FAIL')}`;
          }
          const { watches, unrecordable } = setup;
          if (unrecordable.length === 0) return `Grok Bot: transcript watch installed ${styleText('green', 'OK')}`;
          const cannot = watches.length > 0
            ? `Grok Bot: transcript watch installed for the agents that write transcripts ${styleText('green', 'OK')}\n  ${unrecordable.length} other agent(s) keep chats in a store MemIndex cannot read, so those chats cannot be recorded on this machine.`
            : 'Grok Bot: chats on this Grok Bot cannot be recorded on this machine, so no transcript watch was installed.';
          return `${cannot}\n  The bot can still search memory and save notes with the save_memory tool, which needs no AI provider. Give the bot this standing instruction:\n  "${GROK_BOT_STANDING_INSTRUCTION}"\n  A bot that has not chatted yet can look the same. If it writes transcript files later, run this setup again.`;
        },
      };
    }

    case 'muse-agent': {
      return {
        title: updateRefresh ? 'Muse agent: refreshing worker service' : 'Muse agent: installing transcript watch',
        task: async (message) => {
          if (updateRefresh) {
            message('Refreshing Muse agent worker service…');
            const { refreshMuseAgentSystemdUnit } = await import('../../services/integrations/MuseAgentInstaller.js');
            let outcome: { result: { code: number }; output: string };
            try {
              outcome = await bufferConsole(async () => refreshMuseAgentSystemdUnit());
            } catch (error) {
              outcome = { result: { code: 1 }, output: error instanceof Error ? error.message : String(error) };
            }
            if (outcome.result.code !== 0) {
              recordFailure('Muse agent: worker service refresh failed', outcome.output);
              return `Muse agent: worker service refresh failed ${styleText('red', 'FAIL')}`;
            }
            return `Muse agent: worker service refreshed ${styleText('green', 'OK')}`;
          }
          message('Configuring Muse agent transcript watch…');
          const { installMuseAgent } = await import('../../services/integrations/MuseAgentInstaller.js');
          let outcome: { result: { code: number; restart?: { level: string } }; output: string };
          try {
            outcome = await bufferConsole(async () => installMuseAgent({ systemd: { startWorker } }));
          } catch (error) {
            outcome = { result: { code: 1 }, output: error instanceof Error ? error.message : String(error) };
          }
          const { result, output } = outcome;
          if (result.code !== 0) {
            recordFailure('Muse agent: the worker cannot restart itself on this machine', output);
            return `Muse agent: transcript watch set up, but nothing can restart the worker ${styleText('red', 'FAIL')}\n${output.trim()}`;
          }
          // Restarting only at login is weaker than at boot: show it as a warning, not a plain OK.
          const mark = result.restart?.level === 'login' ? styleText('yellow', '!') : styleText('green', 'OK');
          const details = output.trim();
          return details
            ? `Muse agent: transcript watch installed ${mark}\n${details}`
            : `Muse agent: transcript watch installed ${mark}`;
        },
      };
    }

    case 'grok': {
      return {
        title: 'Grok Build: installing hooks + MCP',
        task: async (message) => {
          message('Installing Grok Build hooks + MCP…');
          const { handleGrokCommand } = await import('../../services/integrations/GrokHooksInstaller.js');
          const { result, output } = await bufferConsole(() => handleGrokCommand('install', []));
          if (result !== 0) {
            recordFailure('Grok Build: hooks + MCP installation failed', output);
            return `Grok Build: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Grok Build: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'kimi': {
      return {
        title: 'Kimi Code: installing hooks + MCP',
        task: async (message) => {
          message('Loading Kimi installer…');
          const { installKimiHooks, configureKimiMcp } = await import('../../services/integrations/KimiHooksInstaller.js');
          message('Installing Kimi hooks…');
          const { result: hooksResult, output: hooksOutput } = await bufferConsole(async () => installKimiHooks());
          if (hooksResult !== 0) {
            recordFailure('Kimi Code: hook installation failed', hooksOutput);
            return `Kimi Code: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          message('Configuring Kimi MCP…');
          const { result: mcpResult } = await bufferConsole(async () => configureKimiMcp());
          if (mcpResult === 0) {
            return `Kimi Code: hooks + MCP installed ${styleText('green', 'OK')}`;
          }
          return `Kimi Code: hooks installed; MCP setup failed — run \`npx memindex kimi install\` ${styleText('yellow', '!')}`;
        },
      };
    }

    case 'devin': {
      return {
        title: 'Devin: installing hooks + MCP',
        task: async (message) => {
          message('Installing Devin hooks + MCP…');
          const { handleDevinCommand } = await import('../../services/integrations/DevinHooksInstaller.js');
          const { result, output } = await bufferConsole(async () => handleDevinCommand('install', []));
          if (result !== 0) {
            recordFailure('Devin: hooks + MCP installation failed', output);
            return `Devin: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Devin: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'muse': {
      return {
        title: 'Muse Code: installing hooks + MCP',
        task: async (message) => {
          message('Loading Muse Code installer…');
          const { installMuseHooks } = await import('../../services/integrations/MuseHooksInstaller.js');
          message('Installing Muse Code hooks + MCP…');
          const { result, output } = await bufferConsole(async () => installMuseHooks());
          if (result !== 0) {
            recordFailure('Muse Code: hooks + MCP installation failed', output);
            return `Muse Code: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Muse Code: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'opencode': {
      return {
        title: 'OpenCode: installing plugin',
        task: async (message) => {
          message('Loading OpenCode installer…');
          const {
            installOpenCodeIntegration,
            installOpenCodePlugin,
            getOpenCodeAgentsMdPath,
            OPENCODE_MCP_REGISTRATION_INCOMPLETE,
            OPENCODE_OLD_CONTEXT_BLOCK_LEFT,
          } = await import('../../services/integrations/OpenCodeInstaller.js');
          if (updateRefresh) {
            const { result, output } = await bufferConsole(async () => installOpenCodePlugin(undefined, { refreshOnly: true }));
            if (result !== 0) recordFailure('OpenCode: plugin refresh failed', output);
            return result === 0 ? 'OpenCode: plugin refreshed' : 'OpenCode: plugin refresh failed';
          }
          message('Installing OpenCode plugin…');
          const { result, output } = await bufferConsole(() => installOpenCodeIntegration());
          if (result === OPENCODE_MCP_REGISTRATION_INCOMPLETE) {
            installerError(ErrorSeverity.WARN_CONTINUE, {
              component: 'opencode',
              phase: 'ide-install',
              cause: new Error('OpenCode plugin installed, but MCP registration is incomplete (mcp-server.cjs not found).'),
              remediation: 'Restore the plugin build, then re-run `npx memindex install --ide=opencode` to register the MCP server.',
              details: output,
            }, summary);
            return `OpenCode: plugin installed; MCP registration incomplete ${styleText('yellow', '!')}`;
          }
          if (result === OPENCODE_OLD_CONTEXT_BLOCK_LEFT) {
            installerError(ErrorSeverity.WARN_CONTINUE, {
              component: 'opencode',
              phase: 'ide-install',
              cause: new Error(`OpenCode plugin installed, but the old memindex memory block in ${getOpenCodeAgentsMdPath()} could not be removed; OpenCode shows it in every project.`),
              remediation: 'Delete the <memindex-context> block from that file (or fix its permissions and re-run `npx memindex install --ide=opencode`).',
              details: output,
            }, summary);
            return `OpenCode: plugin installed; old AGENTS.md memory block left in place ${styleText('yellow', '!')}`;
          }
          if (result !== 0) {
            recordFailure('OpenCode: plugin installation failed', output);
            return `OpenCode: plugin installation failed ${styleText('red', 'FAIL')}`;
          }
          return `OpenCode: plugin installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'hermes': {
      return {
        title: 'Hermes Agent: installing memory provider',
        task: async (message) => {
          message('Loading Hermes installer…');
          const { installHermesIntegration } = await import('../../services/integrations/HermesInstaller.js');
          message('Installing the memory provider plugin…');
          const { result, output } = await bufferConsole(async () => installHermesIntegration());
          if (result !== 0) {
            recordFailure('Hermes Agent: memory provider installation failed', output);
            return `Hermes Agent: memory provider installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Hermes Agent: memory provider installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'pi': {
      return {
        title: 'Pi: installing memory extension',
        task: async () => {
          const { installPiExtension } = await import('../../services/integrations/PiInstaller.js');
          const { result, output } = await bufferConsole(async () => installPiExtension());
          if (result !== 0) {
            recordFailure('Pi: memory extension installation failed', output);
            return 'Pi: extension installation failed';
          }
          return 'Pi: extension files installed; automatic capture is unverified. Pi 0.79.6 provides manual recall only. ' +
            'Check your Pi version and update Pi if needed.';
        },
      };
    }
    case 'dsh': {
      return {
        title: 'DeepSeek Harness: installing native memory',
        task: async () => {
          const { installDeepSeekHarness } = await import('../../services/integrations/DeepSeekHarnessInstaller.js');
          const { result, output } = await bufferConsole(() => installDeepSeekHarness(dshProfile));
          if (result === 2) {
            installerError(ErrorSeverity.WARN_CONTINUE, {
              component: 'dsh', phase: 'ide-install',
              cause: new Error('DeepSeek Harness plugin installed, but transcript capture is incomplete.'),
              remediation: 'Check the transcript config and MEMINDEX_TRANSCRIPTS_ENABLED, then re-run npx memindex install --ide dsh --dsh-profile ' + (dshProfile ?? 'web') + '.',
              details: output,
            }, summary);
            return 'DeepSeek Harness: plugin installed; transcript setup incomplete';
          }
          if (result !== 0) {
            recordFailure('DeepSeek Harness: native memory installation failed', output);
            return 'DeepSeek Harness: installation failed';
          }
          return 'DeepSeek Harness: native memory installed';
        },
      };
    }
    case 'omp': {
      return {
        title: 'OMP: installing hooks',
        task: async (message) => {
          message('Loading OMP installer…');
          const { installOmpHooks } = await import('../../services/integrations/OmpHooksInstaller.js');
          message('Installing OMP hooks…');
          const { result, output } = await bufferConsole(() => installOmpHooks());
          if (result !== 0) {
            recordFailure('OMP: hook installation failed', output);
            return `OMP: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          return `OMP: hooks installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'windsurf': {
      return {
        title: 'Windsurf: installing hooks',
        task: async (message) => {
          message('Loading Windsurf installer…');
          const { installWindsurfHooks } = await import('../../services/integrations/WindsurfHooksInstaller.js');
          message('Installing Windsurf hooks…');
          const { result, output } = await bufferConsole(() => installWindsurfHooks());
          if (result !== 0) {
            recordFailure('Windsurf: hook installation failed', output);
            return `Windsurf: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Windsurf: hooks installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'openclaw': {
      return {
        title: 'OpenClaw: installing plugin',
        task: async (message) => {
          message('Loading OpenClaw installer…');
          const { installOpenClawIntegration } = await import('../../services/integrations/OpenClawInstaller.js');
          message('Copying plugin files…');
          const { result, output } = await bufferConsole(() => installOpenClawIntegration());
          if (result !== 0) {
            recordFailure('OpenClaw: plugin installation failed', output);
            return `OpenClaw: plugin installation failed ${styleText('red', 'FAIL')}`;
          }
          return `OpenClaw: plugin installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 't3code': {
      return {
        title: 'T3 Code: registering native provider plugins',
        task: async (message) => {
          message('Installing hooks and MCP for T3 Code providers…');
          const { installT3Code } = await import('../../services/integrations/T3CodeInstaller.js');
          // On update, only T3 Code's own provider homes that have MemIndex and are out of date.
          const onlyProviders = updateRefresh ? (await import('../install/set-up-integrations.js')).staleT3Providers() : undefined;
          const { result, output } = await bufferConsole(() => installT3Code(marketplaceDirectory(), { onlyProviders, refreshOnly: updateRefresh }));
          if (result !== 0) {
            recordFailure('T3 Code: integration setup failed', output);
            return `T3 Code: integration setup failed ${styleText('red', 'FAIL')}`;
          }
          return `T3 Code: native provider plugins registered ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'codex-cli': {
      return {
        title: 'Codex CLI: registering hooks marketplace',
        task: async (message) => {
          message('Loading Codex CLI installer…');
          const { installCodexCli } = await import('../../services/integrations/CodexCliInstaller.js');
          message('Registering native Codex hooks…');
          const { result, output } = await bufferConsole(() => installCodexCli(marketplaceDirectory()));
          if (result !== 0) {
            recordFailure('Codex CLI: integration setup failed', output);
            return `Codex CLI: integration setup failed ${styleText('red', 'FAIL')}`;
          }
          return `Codex CLI: hooks registered ${styleText('green', 'OK')} — trust them once in interactive ${styleText('bold', 'codex')} or with ${styleText('bold', '/hooks')} (${styleText('bold', 'codex exec')} skips untrusted hooks)`;
        },
      };
    }

    case 'antigravity': {
      return {
        title: 'Antigravity: installing hooks + MCP',
        task: async (message) => {
          message('Loading Antigravity CLI installer…');
          const { installAntigravityCliHooks } = await import('../../services/integrations/AntigravityCliHooksInstaller.js');
          message('Installing Antigravity hooks + MCP…');
          const { result, output } = await bufferConsole(() => installAntigravityCliHooks());
          if (result !== 0) {
            recordFailure('Antigravity: hooks + MCP installation failed', output);
            return `Antigravity: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Antigravity: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'copilot-cli': {
      return {
        title: 'Copilot CLI: installing hooks + MCP',
        task: async (message) => {
          message('Loading MCP installer…');
          const { MCP_IDE_INSTALLERS } = await import('../../services/integrations/McpIntegrations.js');
          const mcpInstaller = MCP_IDE_INSTALLERS['copilot-cli'];
          if (!mcpInstaller) {
            return `Copilot CLI: MCP installer not found ${styleText('yellow', '!')}`;
          }
          message('Installing Copilot CLI hooks…');
          const { installCopilotCliHooks } = await import('../../services/integrations/CopilotCliHooksInstaller.js');
          const { result: hooksResult, output: hooksOutput } = await bufferConsole(async () => installCopilotCliHooks());
          if (hooksResult !== 0) {
            recordFailure('Copilot CLI: hook installation failed', hooksOutput);
            return `Copilot CLI: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          message('Configuring Copilot CLI MCP…');
          const { result: mcpResult, output: mcpOutput } = await bufferConsole(() => mcpInstaller());
          if (mcpResult !== 0) {
            recordFailure('Copilot CLI: MCP integration failed', mcpOutput);
            return `Copilot CLI: hooks installed; MCP integration failed ${styleText('red', 'FAIL')}`;
          }
          return `Copilot CLI: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'goose':
    case 'roo-code':
    case 'warp': {
      const allIDEs = detectInstalledIDEs();
      const ideInfo = allIDEs.find((i) => i.id === ideId);
      const ideLabel = ideInfo?.label ?? ideId;
      return {
        title: `${ideLabel}: installing MCP integration`,
        task: async (message) => {
          message('Loading MCP installer…');
          const { MCP_IDE_INSTALLERS } = await import('../../services/integrations/McpIntegrations.js');
          const mcpInstaller = MCP_IDE_INSTALLERS[ideId];
          if (!mcpInstaller) {
            return `${ideLabel}: MCP installer not found ${styleText('yellow', '!')}`;
          }
          message(`Configuring ${ideLabel} MCP…`);
          const { result, output } = await bufferConsole(() => mcpInstaller());
          if (result !== 0) {
            recordFailure(`${ideLabel}: MCP integration failed`, output);
            return `${ideLabel}: MCP integration failed ${styleText('red', 'FAIL')}`;
          }
          return `${ideLabel}: MCP integration installed ${styleText('green', 'OK')}`;
        },
      };
    }

    default: {
      return null;
    }
  }
}

export interface RepairReport {
  repaired: string[];
  needsYou: { id: string; problem: string; file?: string; fix: string }[];
  notRepaired: { id: string; reason: string; fix?: string }[];
  notCovered: string[];
  /** A note about MemIndex itself, not about one tool. */
  note: string | null;
}

/** A tool's product name, never its internal id. */
export function toolLabel(id: string, ides: { id: string; label: string }[]): string {
  return ides.find(ide => ide.id === id)?.label ?? ({ 'gemini-cli': 'Gemini CLI', dsh: 'DeepSeek Harness', 'claude-code': 'Claude Code' } as Record<string, string>)[id] ?? id;
}

/**
 * The block update prints after it has repaired the other tools: what it did, then what is left for
 * the user, each with its detail on indented lines.
 */
export function describeRepairReport(report: RepairReport, ides: { id: string; label: string }[]): string[] {
  const label = (id: string) => toolLabel(id, ides);
  const lines: string[] = [];
  const count = report.repaired.length;
  if (count) {
    lines.push(`Repaired MemIndex in ${count === 1 ? 'one other tool' : `${count} other tools`}: ${report.repaired.map(label).join(', ')}. ${count === 1 ? 'Restart it if it is open.' : 'Restart them if they are open.'}`);
  }
  for (const item of report.needsYou) {
    lines.push([`Needs you: ${label(item.id)}: ${item.problem}.`, ...(item.file ? [`    File: ${shortPath(item.file)}`] : []), `    ${item.fix}`].join('\n'));
  }
  for (const item of report.notRepaired) {
    const reason = item.reason.length > 200 ? `${item.reason.slice(0, 197)}...` : item.reason;
    lines.push(`Not repaired: ${label(item.id)}: ${reason}.\n    Run: ${item.fix ?? `npx memindex install --ide ${item.id}`}`);
  }
  if (report.notCovered.length) {
    lines.push(`Not covered by update: ${report.notCovered.map(label).join(', ')}.\n    If its memory stops working, run: ${report.notCovered.map(id => `npx memindex install --ide ${id}`).join(', ')}`);
  }
  if (report.note) lines.push(`Note: ${report.note}`);
  return lines;
}

const UPDATED_WITH_SOMETHING_LEFT = 'memindex updated, with something left for you (see above).';

/**
 * What update's closing box says about the other tools: one row naming those it repaired, and
 * whether anything is left for the user, which makes the title "Update Partial".
 */
export function repairBoxRows(report: RepairReport | undefined, ides: { id: string; label: string }[]): { row: string | null; somethingLeft: boolean } {
  if (!report) return { row: null, somethingLeft: false };
  const count = report.repaired.length;
  return {
    row: count ? `Other tools: ${report.repaired.map(id => toolLabel(id, ides)).join(', ')} repaired; restart ${count > 1 ? 'them' : 'it'} if open` : null,
    somethingLeft: report.needsYou.length + report.notRepaired.length > 0,
  };
}

/** Prints the block: the repaired line as information, everything left for the user as a warning. */
export function printRepairReport(report: RepairReport, ides: { id: string; label: string }[], options: { withoutRepaired?: boolean } = {}): void {
  for (const line of describeRepairReport(report, ides)) {
    if (line.startsWith('Repaired MemIndex')) { if (!options.withoutRepaired) log.info(line); }
    else log.warn(line);
  }
}

/** Runs a tool's own setup with console output captured in both terminal modes: quiet on success, retained on failure. */
async function captureQuietly<T>(fn: () => Promise<T>): Promise<{ result: T; output: string; errors: string }> {
  let output = '';
  let errors = '';
  const line = (args: unknown[]) => args.map(a => (typeof a === 'string' ? a : String(a))).join(' ') + '\n';
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = (...args: unknown[]) => { output += line(args); };
  console.warn = (...args: unknown[]) => { output += line(args); };
  console.error = (...args: unknown[]) => { errors += line(args); };
  repairCapture = true;
  try { return { result: await fn(), output, errors }; }
  finally { repairCapture = false; Object.assign(console, orig); }
}

/**
 * The step `npx memindex update` runs after the new release is in place: repair MemIndex in every
 * other tool whose setup no longer works. Search settings are fixed in place; tools that hold a copy
 * of MemIndex re-run their own setup; Codex gets a fresh copy only. A tool counts as repaired only
 * when a file changed or a second look finds it current, and a tool with anything left to do is
 * listed under "Needs you" only. Nothing here fails the update. The report goes to `onReport`, for
 * update's closing box, or is printed here.
 */
export async function repairOutOfDateTools(
  summary: InstallSummary,
  ides: { id: string; label: string }[] = detectInstalledIDEs(),
  hookFilesChanged: string[] = [],
  options: { versionChanged?: boolean; onReport?: (report: RepairReport) => void; refreshedEarlier?: string[] } = {},
): Promise<string[]> {
  void summary;
  const found = findOutOfDateTools();
  const repaired = new Set<string>(hookFilesChanged.map(file => toolForHookFile(file)).filter((id): id is string => id !== null));
  const report: RepairReport = {
    repaired: [],
    needsYou: found.manual.map(item => ({ id: item.id, problem: item.problem, file: item.file, fix: item.fix })),
    notRepaired: [],
    // Update cannot check these, so it names them whenever it put a new version in place.
    notCovered: options.versionChanged ? found.byHand : [],
    note: null,
  };
  const handled = new Set(found.manual.map(item => item.id));
  const cannotChange = 'its MemIndex setting could not be changed';
  for (const id of found.settings) {
    try {
      const { changed, unwritable } = repairSettingsInPlace(id);
      if (changed.length) repaired.add(id);
      for (const file of unwritable) {
        if (!handled.has(id)) report.needsYou.push({ id, problem: 'its settings file cannot be written', file, fix: 'Make it writable, then run npx memindex@latest update.' });
        handled.add(id);
      }
      if (!changed.length && !handled.has(id)) report.notRepaired.push({ id, reason: cannotChange });
    } catch (error) {
      if (!handled.has(id)) report.notRepaired.push({ id, reason: firstLine(error) });
    }
  }
  for (const id of found.text) {
    try {
      if (repairTextInPlace(id)) repaired.add(id);
      else if (!handled.has(id)) report.notRepaired.push({ id, reason: cannotChange });
    } catch (error) {
      if (!handled.has(id)) report.notRepaired.push({ id, reason: firstLine(error) });
    }
  }
  let codexRan = false;
  if (found.setup.includes('codex-cli')) {
    const { commandExists, refreshCodexPluginCopy } = await import('../../services/integrations/CodexCliInstaller.js');
    if (!commandExists('codex')) {
      report.needsYou.push({ id: 'codex-cli', problem: 'not updated, because the codex command is not on this terminal\'s PATH', fix: 'Run update again from a terminal where codex --version works.' });
    } else {
      codexRan = true;
      const failure = refreshCodexPluginCopy();
      if (failure) report.notRepaired.push({ id: 'codex-cli', reason: failure, fix: 'codex plugin add memindex@memindex-local' });
    }
  }
  const toolSummary: InstallSummary = { warnings: [], failedIDEs: [] };
  const setupErrors = new Map<string, string>();
  for (const id of found.setup.filter(tool => tool !== 'codex-cli')) {
    const task = makeIDETask(id, toolSummary, undefined, true);
    if (!task) continue;
    const warningsBefore = toolSummary.warnings.length;
    try {
      const { output, errors } = await captureQuietly(() => task.task(() => {}));
      const warningDetail = toolSummary.warnings.slice(warningsBefore).map(w => (w.message ?? '').trim()).filter(Boolean).join('; ');
      const detail = firstLine(errors || warningDetail || output);
      if (detail && detail !== 'unknown error') setupErrors.set(id, detail);
    } catch (error) {
      setupErrors.set(id, firstLine(error));
    }
  }
  const stillOutOfDate = findOutOfDateTools().setup;
  // Tools update's own step refreshed earlier in this run (OpenCode) count when they are now current.
  for (const id of options.refreshedEarlier ?? []) {
    if ((stillOutOfDate as readonly string[]).includes(id)) report.notRepaired.push({ id, reason: 'its MemIndex setting is still out of date' });
    else repaired.add(id);
  }
  for (const id of found.setup) {
    if (id === 'codex-cli' && !codexRan) continue;
    if (report.notRepaired.some(item => item.id === id)) continue;
    if (stillOutOfDate.includes(id) || toolSummary.failedIDEs.some(failed => failed === id || failed.startsWith(toolLabel(id, ides)))) {
      report.notRepaired.push(id === 'codex-cli'
        ? { id, reason: 'codex plugin add ran, but its copy is still not the installed version', fix: 'codex plugin add memindex@memindex-local' }
        : { id, reason: setupErrors.get(id) ?? 'its MemIndex copy is still out of date' });
    } else {
      repaired.add(id);
    }
  }
  // A tool with anything left to do is listed once, under "Needs you", saying what was done.
  for (const item of report.needsYou) {
    if (repaired.delete(item.id)) item.problem = `partly repaired, but ${item.problem}`;
  }
  for (const item of report.notRepaired) repaired.delete(item.id);
  report.repaired = [...repaired];
  const current = getMcpServerAbsolutePath();
  if (report.repaired.length && current && /[\\/]plugins[\\/]cache[\\/]memindex[\\/]memindex[\\/]/.test(current)) {
    report.note = 'MemIndex runs from a version folder, because its main copy is incomplete. The tools above point there. Run npx memindex@latest update again after the next release.';
  }
  if (options.onReport) options.onReport(report);
  else printRepairReport(report, ides);
  return report.repaired;
}

const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n').map(line => line.trim()).find(Boolean) ?? 'unknown error';

export function resolveUnconfiguredUpdateIDEs(): string[] {
  const selected = ['claude-code'];
  if (existsSync(getInstalledPluginPath())) selected.push('opencode');
  return selected;
}

async function setupIDEs(selectedIDEs: string[], summary: InstallSummary, dshProfile?: string, updateRefresh = false, startWorker = true): Promise<string[]> {
  const tasks: TaskDescriptor[] = [];
  for (const ideId of selectedIDEs) {
    const taskDescriptor = makeIDETask(ideId, summary, dshProfile, updateRefresh, startWorker);
    if (taskDescriptor) tasks.push(taskDescriptor);
  }

  if (tasks.length > 0) {
    await runTasks(tasks);
  }

  if (selectedIDEs.length > 0 && summary.failedIDEs.length === selectedIDEs.length) {
    installerError(ErrorSeverity.ABORT, {
      component: 'all-ides',
      phase: 'ide-install',
      cause: new Error(`All ${selectedIDEs.length} selected IDE integrations failed.`),
    }, summary);
  }

  return summary.failedIDEs;
}

function detectShellConfigFile(): { path: string; shell: 'zsh' | 'bash' | 'fish' } {
  const home = homedir();
  const shellEnv = process.env.SHELL ?? '';

  if (shellEnv.includes('fish')) {
    return { path: join(home, '.config', 'fish', 'config.fish'), shell: 'fish' };
  }
  if (shellEnv.includes('zsh')) {
    return { path: join(home, '.zshrc'), shell: 'zsh' };
  }
  if (process.platform === 'darwin') {
    const bashProfile = join(home, '.bash_profile');
    if (existsSync(bashProfile)) return { path: bashProfile, shell: 'bash' };
  }
  return { path: join(home, '.bashrc'), shell: 'bash' };
}

export function applyClaudeCodePathSetupIfNeeded(): void {
  const home = homedir();
  const claudeBinDir = join(home, '.local', 'bin');
  const claudeBinary = join(claudeBinDir, 'claude');

  if (!existsSync(claudeBinary)) return;

  const currentPath = process.env.PATH ?? '';
  if (currentPath.split(':').some((entry) => entry.replace(/\/+$/, '') === claudeBinDir)) return;

  const { path: configFile, shell } = detectShellConfigFile();
  const binPathLiterals = [claudeBinDir, '$HOME/.local/bin', '${HOME}/.local/bin', '~/.local/bin'];
  const exportLine = shell === 'fish'
    ? `set -gx PATH ${claudeBinDir} $PATH`
    : `export PATH="$HOME/.local/bin:$PATH"`;

  let existing = '';
  if (existsSync(configFile)) {
    try {
      existing = readFileSync(configFile, 'utf-8');
    } catch (error: unknown) {
      log.warn(`Could not read ${configFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    try {
      mkdirSync(dirname(configFile), { recursive: true });
    } catch {
    }
  }

  const activePathEntries = existing.split('\n').filter(line => !line.trimStart().startsWith('#') && /(?:^|\s)(?:export\s+)?PATH=|^\s*set\s+-gx\s+PATH\s/.test(line))
    .flatMap(line => line.replace(/^.*?PATH(?:=|\s+)/, '').split(/[:\s"']+/));
  if (binPathLiterals.some(literal => activePathEntries.some(entry => entry.replace(/\/+$/, '') === literal))) {
    log.info(`Claude Code PATH already configured in ${configFile}`);
  } else {
    try {
      const trailing = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
      const block = `${trailing}\n# Added by memindex installer for Claude Code\n${exportLine}\n`;
      writeFileSync(configFile, existing + block, 'utf-8');
      log.success(`Added Claude Code to PATH in ${configFile}`);
    } catch (error: unknown) {
      log.warn(`Could not update ${configFile}: ${error instanceof Error ? error.message : String(error)}`);
      log.info(`Run manually: echo '${exportLine}' >> ${configFile}`);
      return;
    }
  }

  process.env.PATH = `${claudeBinDir}:${currentPath}`;
}

export function claudeCodeInstallCommand(windows = IS_WINDOWS): string {
  return windows
    ? 'powershell -ExecutionPolicy ByPass -c "irm https://claude.ai/install.ps1 | iex"'
    : 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash';
}

async function installClaudeCode(): Promise<boolean> {
  const command = claudeCodeInstallCommand();
  const installShell = IS_WINDOWS ? (process.env.ComSpec ?? 'cmd.exe') : '/bin/bash';

  const spinner = isInteractive ? p.spinner() : null;
  spinner?.start('Installing Claude Code (this can take a few minutes — downloading the native build)…');

  return new Promise<boolean>((resolve) => {
    let captured = '';
    const child = spawnHidden(command, [], {
      shell: installShell,
      stdio: spinner ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    });

    child.stdout?.on('data', (chunk: Buffer) => { captured += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer) => { captured += chunk.toString(); });

    child.on('error', (error: Error) => {
      spinner?.error('Claude Code install failed');
      if (captured) process.stderr.write(captured);
      log.error(`Claude Code install failed: ${error.message}`);
      log.info('You can install it manually later: https://claude.ai/install.sh');
      resolve(false);
    });

    child.on('exit', (code) => {
      if (code !== 0) {
        spinner?.error('Claude Code install failed');
        if (captured) process.stderr.write(captured);
        log.error(`Claude Code install failed (exit ${code ?? 'unknown'})`);
        log.info('You can install it manually later: https://claude.ai/install.sh');
        resolve(false);
        return;
      }
      spinner?.stop('Claude Code installed');
      if (!IS_WINDOWS) {
        try {
          applyClaudeCodePathSetupIfNeeded();
        } catch (error: unknown) {
          log.warn(`Could not auto-apply PATH setup: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      resolve(true);
    });
  });
}

async function promptForIDESelection(): Promise<string[]> {
  const detectedIDEs = detectInstalledIDEs();
  const detected = detectedIDEs.filter((ide) => ide.detected);

  if (detected.length === 0) {
    log.warn('No supported IDEs detected — pick the one(s) you plan to use.');
  }

  const options = detectedIDEs.map((ide) => {
    return {
      value: ide.id,
      label: ide.label,
      hint: [ide.hint, ide.detected ? '[detected]' : ''].filter(Boolean).join(' ') || undefined,
    };
  });

  const preselected = initialIDESelection(detectedIDEs);

  const result = await p.multiselect({
    message: 'Which agents do you use?',
    options,
    initialValues: preselected,
    required: true,
  });

  if (p.isCancel(result)) {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }

  const selected = result as string[];
  if (selected.includes('claude-code') && !detectedIDEs.find(ide => ide.id === 'claude-code')?.detected) {
    const installHost = await p.confirm({ message: 'Install Claude Code now?', initialValue: true });
    if (p.isCancel(installHost)) { p.cancel('Installation cancelled.'); process.exit(0); }
    if (installHost && !await installClaudeCode()) {
      log.warn('Claude Code installation failed. Choose an agent again, or decline the host installation to set it up later.');
      return promptForIDESelection();
    }
  }
  return selected;
}

export function copyPluginToMarketplace(): void {
  const marketplaceDir = marketplaceDirectory();
  const packageRoot = npmPackageRootDirectory();

  const attribution = readProjectAttribution(packageRoot);
  ensureDirectoryExists(marketplaceDir);

  const allowedTopLevelEntries = [
    '.agents',
    '.claude-plugin',
    '.codex-plugin',
    '.cursor-plugin',
    'integrations',
    'plugin',
    'package-lock.json',
    'dist',
    'README.md',
    'CHANGELOG.md',
  ];

  for (const entry of allowedTopLevelEntries) {
    const sourcePath = join(packageRoot, entry);
    const destPath = join(marketplaceDir, entry);
    if (!existsSync(sourcePath)) continue;

    if (entry === 'plugin' || entry === 'integrations') {
      copyBundledFiles(sourcePath, destPath, getSetting('MEMINDEX_SKILLS_DISABLED'));
      continue;
    }

    if (existsSync(destPath)) {
      removeTree(destPath, marketplaceDir);
    }
    cpSync(sourcePath, destPath, {
      recursive: true,
      force: true,
    });
  }

  replaceOwnedFiles(marketplaceDir, attribution);

  writeTrimmedMarketplacePackageJson(packageRoot, marketplaceDir);
  writeTrimmedMarketplaceManifest(marketplaceDir);
}

export function writeTrimmedMarketplaceManifest(marketplaceDir: string): void {
  const manifestPath = join(marketplaceDir, '.claude-plugin', 'marketplace.json');
  if (!existsSync(manifestPath)) return;

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { plugins?: unknown };
  if (!Array.isArray(manifest.plugins)) return;

  const shipped = manifest.plugins.filter((entry) => {
    const source = (entry as { source?: unknown } | null)?.source;
    return typeof source !== 'string' || !source.startsWith('.') || existsSync(join(marketplaceDir, source));
  });
  if (shipped.length === manifest.plugins.length) return;

  writeJsonFileAtomic(manifestPath, { ...manifest, plugins: shipped });
}

export function writeTrimmedMarketplacePackageJson(packageRoot: string, marketplaceDir: string): void {
  const sourcePath = join(packageRoot, 'package.json');
  if (!existsSync(sourcePath)) return;

  const pkg = JSON.parse(readFileSync(sourcePath, 'utf-8')) as Record<string, unknown>;
  delete pkg.devDependencies;
  delete pkg.trustedDependencies;

  writeJsonFileAtomic(join(marketplaceDir, 'package.json'), pkg);
}

export async function copyPluginToCache(version: string): Promise<void> {
  const sourcePluginDirectory = npmPackagePluginDirectory();
  const cachePath = pluginCacheDirectory(version);

  ensureDirectoryExists(cachePath);
  copyBundledFiles(sourcePluginDirectory, cachePath, getSetting('MEMINDEX_SKILLS_DISABLED'));
  configureWindowsHooks(cachePath);

  try {
    const pruned = await prunePluginCacheSafely({ additionalProtectedVersions: [version] });
    if (pruned.retainedForLiveWorker) {
      log.info('Skipped cache prune: a worker is running but its version could not be read; retaining all versions.');
    } else if (pruned.removed.length > 0) {
      log.info(`Pruned ${pruned.removed.length} stale plugin cache version(s): ${pruned.removed.map(version => describePrunedVersion(version, pruned)).join(', ')}`);
    }
    for (const failure of pruned.failed) {
      log.warn(`Could not prune cache version ${failure.version}: ${failure.reason}`);
    }
  } catch (error: unknown) {
    log.warn(`Skipped cache prune: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function writeMarketplaceInstallMarkers(
  marketplaceDir: string,
  version: string,
  bunVersion: string,
  uvVersion: string,
): void {
  writeInstallMarker(marketplaceDir, version, bunVersion, uvVersion);
  writeInstallMarker(join(marketplaceDir, 'plugin'), version, bunVersion, uvVersion);
}

// The executable marketplace plugin ships its own dependency closure. Installing
// the parent npm manifest instead re-resolves ranges and leaves this plugin
// relying on modules from a different release in the parent node_modules.
async function runNpmInstallInMarketplace(summary: InstallSummary): Promise<void> {
  const pluginDir = join(marketplaceDirectory(), 'plugin');
  const { bunPath } = await ensureBun(summary);
  try {
    await installPluginDependencies(pluginDir, bunPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    installerError(ErrorSeverity.ABORT, {
      component: 'plugin dependencies',
      phase: 'installation',
      cause: new Error(`Could not install the plugin dependencies. ${detail}`),
      remediation: 'Check your connection, then run `npx memindex repair` to retry the dependencies shipped with this release.',
    }, summary);
  }
}

export function mergeSettings(
  updates: Record<string, string>,
  settingsPath: string = USER_SETTINGS_PATH,
): boolean {
  const result = updateSettingsDocument(settingsPath, updates, {}, undefined, { quarantineCorrupt: true });
  if (result.status === 'refused') {
    const reason = result.error instanceof Error ? result.error.message : String(result.error);
    log.error(result.quarantinedTo
      ? `Failed to write settings to ${settingsPath}: ${reason}. Its unreadable previous contents are in ${result.quarantinedTo}.`
      : `Failed to write settings to ${settingsPath}: ${reason}`);
    return false;
  }
  if (result.quarantinedTo) {
    log.warn(`${settingsPath} could not be read, so it was moved to ${result.quarantinedTo} and a fresh settings file was started. Copy back any settings you still need from it.`);
  }
  return true;
}

type ProviderId = 'claude' | 'codex' | 'gemini' | 'openrouter' | 'openai-compatible' | 'host';
type RuntimeId = 'worker' | 'server';

function readPersistedInstallerSettings(): Record<string, unknown> {
  try {
    return readFlatSettings(USER_SETTINGS_PATH) ?? {};
  } catch {
    return {};
  }
}

function readRawStoredAuthMethod(): 'subscription' | 'api-key' | 'gateway' | undefined {
  try {
    const value = readFlatSettings(USER_SETTINGS_PATH)?.MEMINDEX_CLAUDE_AUTH_METHOD;
    if (value === 'subscription' || value === 'api-key' || value === 'gateway') return value;
    return undefined;
  } catch {
    return undefined;
  }
}

function resolveClaudeAuthMethod(): 'subscription' | 'api-key' | 'gateway' {
  const stored = readRawStoredAuthMethod();
  if (stored) return stored;
  const env = loadMemIndexEnv();
  if (env.ANTHROPIC_BASE_URL?.trim()) return 'gateway';
  if (env.ANTHROPIC_API_KEY?.trim()) return 'api-key';
  return 'subscription';
}

const DEFAULT_SERVER_RUNTIME_BASE_URL = 'https://memindex.ai';

function requireSupportedRuntime(selectedIDEs: string[], runtime: RuntimeId): void {
  if (runtime === 'server' && selectedIDEs.some(id => id === 'pi' || id === 'dsh')) {
    log.error('Pi and DeepSeek Harness currently require --runtime worker.');
    process.exit(1);
  }
}

export async function promptRuntime(options: InstallOptions, selectedIDEs: string[]): Promise<RuntimeId> {
  if (options.update && options.runtime === undefined) {
    const stored = readPersistedInstallerSettings().MEMINDEX_RUNTIME;
    const runtime = normalizeRuntimeFlag(typeof stored === 'string' ? stored : 'worker');
    if (runtime !== null) {
      requireSupportedRuntime(selectedIDEs, runtime);
      return runtime;
    }
  }
  if (options.runtime !== undefined) {
    const requested = normalizeRuntimeFlag(options.runtime);
    if (requested === null) {
      log.error(`Unknown --runtime: ${options.runtime}. Allowed: worker, server`);
      process.exit(1);
    }
    requireSupportedRuntime(selectedIDEs, requested);
    if (requested === 'server') {
      await setupServerRuntimeNonInteractive(options);
      return 'server';
    }
    mergeSettings({ MEMINDEX_RUNTIME: 'worker' });
    return 'worker';
  }

  if (!isInteractive) {
    const persistedRuntime = readPersistedInstallerSettings().MEMINDEX_RUNTIME;
    if (persistedRuntime === 'server' || persistedRuntime === 'worker') {
      requireSupportedRuntime(selectedIDEs, persistedRuntime);
      log.info(`Non-interactive run: keeping the configured runtime (${persistedRuntime}).`);
      return persistedRuntime;
    }
    mergeSettings({ MEMINDEX_RUNTIME: 'worker' });
    return 'worker';
  }

  const selected = await p.select<RuntimeId>({
    message: 'Which runtime should memindex start after install?',
    options: [
      { value: 'worker', label: 'Worker', hint: 'stable compatibility path' },
      { value: 'server', label: 'MemIndex hosting', hint: 'your memory on every machine; needs an account key' },
    ],
    initialValue: 'worker',
  });

  if (p.isCancel(selected) || typeof selected === 'symbol') {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }

  requireSupportedRuntime(selectedIDEs, selected);
  if (selected === 'server') {
    await setupServerRuntimeNonInteractive(options);
    return 'server';
  }
  mergeSettings({ MEMINDEX_RUNTIME: selected });
  return selected;
}

async function setupServerRuntimeNonInteractive(options: InstallOptions): Promise<void> {
  const serverBaseUrl = (options.serverUrl ?? '').trim() || DEFAULT_SERVER_RUNTIME_BASE_URL;

  mergeSettings({ MEMINDEX_RUNTIME: 'server', MEMINDEX_SERVER_URL: serverBaseUrl });

  log.info(`MemIndex hosting selected. Your memory is kept at ${serverBaseUrl}.`);
  log.info(
    'Make your account key at memindex.ai/v1/account (it is shown once), then add it and the project id from the same page to ~/.memindex/settings.json '
      + 'as MEMINDEX_SERVER_API_KEY and MEMINDEX_SERVER_PROJECT_ID. '
      + 'To keep a local copy in step on each machine, run: npx memindex sync connect',
  );
  log.info(
    `IDE MCP config target for hosting: http ${serverBaseUrl.replace(/\/+$/, '')}/v1/mcp`,
  );
}

export async function promptProvider(options: InstallOptions): Promise<ProviderId> {
  const initialProvider = (getSetting('MEMINDEX_PROVIDER') as ProviderId) || 'claude';
  const persistedSettings = readPersistedInstallerSettings();

  const useSubscriptionAuth = () => {
    const wrote = mergeSettings(buildAnthropicMaxLocalSettings());
    if (!wrote) {
      p.cancel('Could not save the local Anthropic Max configuration.');
      process.exit(1);
    }
    saveMemIndexEnv({
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_BASE_URL: '',
      ANTHROPIC_AUTH_TOKEN: '',
    });
    log.info('Saved local Anthropic Max configuration.');
    log.info('Configured memindex to use your logged-in Claude SDK account.');
  };

  if (options.providerSource === 'persisted' && options.provider) {
    return options.provider;
  }

  let selectedProvider: ProviderId;
  if (options.provider) {
    selectedProvider = options.provider;
  } else {
    if (!isInteractive) {
      throw new Error('Non-interactive provider validation did not run.');
    }
    options.providerSource = 'prompt';
    const providerResult = await p.select<PromptProvider>({
      message: PROVIDER_PROMPT_MESSAGE,
      options: buildProviderOptions(),
      initialValue: 'claude',
    });
    if (p.isCancel(providerResult)) {
      p.cancel('Installation cancelled.');
      process.exit(1);
    }
    selectedProvider = providerResult;
  }

  if (selectedProvider === 'claude') {
    useSubscriptionAuth();
    return 'claude';
  }

  if (selectedProvider === 'codex') {
    const model = options.model?.trim();
    if (options.model !== undefined && !model) {
      throw new Error('Codex model must not be empty. Omit --model to keep the current Codex model setting.');
    }
    const wrote = mergeSettings({
      MEMINDEX_PROVIDER: 'codex',
      ...(model ? { MEMINDEX_CODEX_MODEL: model } : {}),
    });
    if (!wrote) {
      p.cancel('Could not save the Codex provider configuration.');
      process.exit(1);
    }
    log.info('Configured Codex subscription provider. Run `codex login` before starting the worker.');
    return 'codex';
  }

  if (selectedProvider === 'host') {
    const observerModel = options.ide === 'grok-bot' ? 'grok-bot' : 'cursor';
    const wrote = mergeSettings(buildHostObserverSettings(observerModel, persistedSettings));
    if (!wrote) {
      p.cancel('Could not save the host observer configuration.');
      process.exit(1);
    }
    log.info(`Configured host observer for ${observerModel}.`);
    return 'openrouter';
  }

  if (selectedProvider === 'openai-compatible') {
    throw new Error('The openai-compatible provider is configured in ~/.memindex/settings.json, not by the installer.');
  }

  const providerLabel = selectedProvider === 'gemini' ? 'Gemini' : 'OpenRouter';
  const keyEnvName = selectedProvider === 'gemini'
    ? 'MEMINDEX_GEMINI_API_KEY'
    : 'MEMINDEX_OPENROUTER_API_KEY';

  const existingKey = getSetting(keyEnvName as keyof SettingsDefaults) as string | undefined;
  if (existingKey && existingKey.trim().length > 0) {
    const wrote = mergeSettings({ MEMINDEX_PROVIDER: selectedProvider });
    if (wrote) log.info(`Saved provider=${selectedProvider} to ~/.memindex/settings.json`);
    return selectedProvider;
  }

  if (!isInteractive) {
    throw new Error(`Non-interactive ${providerLabel} configuration is missing a personal API key.`);
  }

  const apiKeyResult = await p.password({
    message: `Paste your ${providerLabel} API key:`,
    mask: '*',
    validate: (v?: string) => (!v || v.trim().length === 0) ? 'API key required' : undefined,
  });

  if (p.isCancel(apiKeyResult)) {
    throw new Error('Installation cancelled.');
  }

  const apiKey = String(apiKeyResult).trim();
  const updates = selectedProvider === 'openrouter'
    ? buildPersonalOpenRouterSettings(
      apiKey,
      SettingsDefaultsManager.getAllDefaults().MEMINDEX_OPENROUTER_MODEL,
    )
    : {
      MEMINDEX_PROVIDER: selectedProvider,
      [keyEnvName]: apiKey,
    };
  const wrote = mergeSettings(updates);
  if (wrote) {
    log.info(`Saved provider=${selectedProvider} to ~/.memindex/settings.json`);
  }
  return selectedProvider;
}

async function promptClaudeModel(options: InstallOptions, interactive = isInteractive): Promise<void> {
  const allowed = new Set([
    'haiku',
    'sonnet',
    'opus',
    'claude-haiku-4-5-20251001',
    'claude-sonnet-5',
    'claude-opus-4-8',
  ]);
  const allowCustomModel = resolveClaudeAuthMethod() === 'gateway';

  if (options.model && !allowCustomModel) {
    if (!allowed.has(options.model)) {
      throw new Error(
        `Unknown Claude model: ${options.model}. Allowed: ${[...allowed].join(', ')}`,
      );
    }
    const wrote = mergeSettings({ MEMINDEX_MODEL: options.model });
    if (wrote) {
      log.info(`Saved Claude model=${options.model} to ~/.memindex/settings.json`);
    }
    return;
  }
  if (options.model && allowCustomModel) {
    const wrote = mergeSettings({ MEMINDEX_MODEL: options.model });
    if (wrote) {
      log.info(`Saved gateway model=${options.model} to ~/.memindex/settings.json`);
    }
    return;
  }

  if (!interactive) return;

  const initialModel = getSetting('MEMINDEX_MODEL');

  if (allowCustomModel) {
    const result = await p.text({
      message: 'Which model should the gateway use?',
      placeholder: 'haiku',
      defaultValue: initialModel || 'haiku',
      validate: (v?: string) => (!v || v.trim().length === 0) ? 'Model required' : undefined,
    });

    if (p.isCancel(result)) {
      p.cancel('Installation cancelled.');
      process.exit(0);
    }

    const selectedModel = String(result).trim();
    const wrote = mergeSettings({ MEMINDEX_MODEL: selectedModel });
    if (wrote) {
      log.info(`Saved gateway model=${selectedModel} to ~/.memindex/settings.json`);
    }
    return;
  }

  const initialValue = allowed.has(initialModel) ? initialModel : 'haiku';
  const choices = [
    { value: 'haiku', label: 'Haiku, newest version (recommended — fast, cheap, great for compression)' },
    { value: 'sonnet', label: 'Sonnet, newest version (balanced quality and cost)' },
    { value: 'opus', label: 'Opus, newest version (highest quality, slowest)' },
  ];
  // A pinned id saved by an older install stays selectable, so rerunning the installer can keep it.
  if (!choices.some((o) => o.value === initialValue)) {
    choices.push({ value: initialValue, label: `${initialValue} (your saved pin; never updates)` });
  }

  const result = await p.select<string>({
    message: 'Which Claude model should memindex use to compress observations?\nThis runs whenever you and Claude touch a file — keep it cheap and fast.',
    options: choices,
    initialValue,
  });

  if (p.isCancel(result)) {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }
  const selectedModel = result as string;

  const wrote = mergeSettings({ MEMINDEX_MODEL: selectedModel });
  if (wrote) {
    log.info(`Saved Claude model=${selectedModel} to ~/.memindex/settings.json`);
  }
}

export interface InstallOptions {
  /** Updates keep configured choices and ask only for missing requirements. */
  update?: boolean;
  ide?: string;
  dshProfile?: string;
  provider?: 'claude' | 'codex' | 'gemini' | 'openrouter' | 'openai-compatible' | 'host';
  providerSource?: 'flag' | 'default' | 'persisted' | 'prompt';
  model?: string;
  noAutoStart?: boolean;
  disableAutoMemory?: boolean;
  statusLine?: boolean;
  runtime?: 'worker' | 'server' | 'server-beta';
  serverUrl?: string;
}

const WORKER_EXIT_WAIT_SECONDS = WORKER_EXIT_WAIT_MS / 1000;

export function workerShutdownFailure(
  blocker: ShutdownBlocker,
  port: number | string,
): { severity: ErrorSeverity; cause: string; remediation: string } {
  switch (blocker.kind) {
    case 'port-held-by-other-process':
      return {
        severity: ErrorSeverity.WARN_CONTINUE,
        cause: `Port ${port} is held by a process that is not a memindex worker (no live memindex worker owns it), so the worker cannot listen there.`,
        remediation: `Stop the process using port ${port}, or set MEMINDEX_WORKER_PORT to a free port in ${USER_SETTINGS_PATH}, then run \`npx memindex start\`.`,
      };
    case 'port-rebound': {
      const owner = blocker.ownerPid === null ? 'another process' : `another memindex worker (PID ${blocker.ownerPid})`;
      return {
        severity: ErrorSeverity.WARN_CONTINUE,
        cause: `The memindex worker stopped, but ${owner} took port ${port} again before the install finished: a hook, the MCP server or a process manager started it, or a leftover process still holds the socket.`,
        remediation: 'When the install finishes, run `npx memindex restart` (or restart the worker with whatever manages it) so it runs the new version.',
      };
    }
    case 'worker-still-running': {
      if (blocker.pid === null) {
        return {
          severity: ErrorSeverity.ABORT,
          cause: `The running memindex worker accepted the shutdown request but was still serving after ${WORKER_EXIT_WAIT_SECONDS} seconds.`,
          remediation: 'Run `npx memindex stop`, verify it exits, rerun the command you were running (`npx memindex update` for an update), then run `npx memindex start` if no worker answers.',
        };
      }
      const killCommand = process.platform === 'win32' ? `taskkill /PID ${blocker.pid} /F` : `kill ${blocker.pid}`;
      return {
        severity: ErrorSeverity.ABORT,
        cause: `The memindex worker (PID ${blocker.pid}) did not stop within ${WORKER_EXIT_WAIT_SECONDS} seconds.`,
        remediation: `Run \`npx memindex stop\`, or end PID ${blocker.pid} (\`${killCommand}\`), rerun the command you were running (\`npx memindex update\` for an update), then run \`npx memindex start\` if no worker answers.`,
      };
    }
  }
}

export interface WorkerStopDeps {
  stopWorker?: typeof shutdownWorkerAndWait;
  readOwnedWorker?: () => PidInfo | null;
  spawnLockWaitMs?: number;
}

const INSTALL_SPAWN_LOCK_WAIT_MS = SPAWN_LOCK_STALE_MS + 5_000;

export async function overwriteWithWorkerStopped(
  port: number | string,
  summary: InstallSummary,
  overwrite: () => Promise<void>,
  deps: WorkerStopDeps = {},
): Promise<void> {
  if (parseWorkerPortValue(port) === null) throw new InvalidWorkerPortError('MEMINDEX_WORKER_PORT must be a whole number from 1 to 65535');
  let releaseSpawnLock = await holdSpawnLock(0);
  if (!releaseSpawnLock) {
    log.info('Waiting for another memindex launcher to finish starting the worker…');
    releaseSpawnLock = await holdSpawnLock(deps.spawnLockWaitMs ?? INSTALL_SPAWN_LOCK_WAIT_MS);
  }
  if (!releaseSpawnLock) {
    installerError(ErrorSeverity.WARN_CONTINUE, {
      component: 'worker-shutdown',
      phase: 'pre-overwrite',
      cause: new Error('Another memindex process held the worker spawn lock, so the plugin files were overwritten without it.'),
      remediation: 'When the install finishes, run `npx memindex restart` so the worker runs the new files.',
    }, summary);
  }
  try {
    await requireWorkerStopped(port, 'pre-overwrite', summary, deps);
    await overwrite();
  } finally {
    releaseSpawnLock?.();
  }
}

function readOwnedWorkerOnPort(port: number | string | null, readOwnedWorker: () => PidInfo | null): PidInfo | null {
  try {
    const owner = readOwnedWorker();
    return owner && (port === null || !owner.port || Number(owner.port) === Number(port)) ? owner : null;
  } catch {
    return null;
  }
}

export async function requireWorkerStopped(
  port: number | string,
  phase: 'pre-overwrite' | 'provider-cutover',
  summary: InstallSummary,
  deps: WorkerStopDeps = {},
): Promise<void> {
  if (parseWorkerPortValue(port) === null) throw new InvalidWorkerPortError('MEMINDEX_WORKER_PORT must be a whole number from 1 to 65535');
  const stopWorker = deps.stopWorker ?? shutdownWorkerAndWait;
  if (isWorkerAutostartDisabled({ MEMINDEX_WORKER_AUTOSTART: getSetting('MEMINDEX_WORKER_AUTOSTART') })) {
    if (phase === 'pre-overwrite') {
      installerError(ErrorSeverity.WARN_CONTINUE, {
        component: 'worker-shutdown',
        phase,
        cause: new Error('MEMINDEX_WORKER_AUTOSTART=false: the worker is managed externally, so the installer did not stop it.'),
        remediation: 'When the install finishes, restart the worker with whatever manages it so it runs the new version.',
      }, summary);
    }
    return;
  }

  const owner = readOwnedWorkerOnPort(null, deps.readOwnedWorker ?? readOwnedWorkerPidInfo);
  const ownedPort = Number(owner?.port);
  if (Number.isInteger(ownedPort) && ownedPort > 0 && ownedPort <= 65535 && ownedPort !== Number(port)) {
    await requireWorkerStopped(ownedPort, phase, summary, { ...deps, readOwnedWorker: () => owner });
  }

  const spinner = isInteractive ? p.spinner() : null;
  const action = phase === 'pre-overwrite'
    ? 'Stopping running worker (so we can overwrite cleanly)…'
    : 'Confirming the old worker is stopped before provider cutover…';
  spinner?.start(action);

  try {
    const result = await stopWorker(port, WORKER_EXIT_WAIT_MS);
    if (!result.stopped) {
      const failure = workerShutdownFailure(result.blocker, port);
      if (failure.severity === ErrorSeverity.ABORT) {
        spinner?.error('Running worker did not stop; refusing to overwrite its live configuration.');
      }
      installerError(failure.severity, {
        component: 'worker-shutdown',
        phase,
        cause: new Error(failure.cause),
        remediation: failure.remediation,
      }, summary);
    }

    // A rebound port means the old worker did exit and something else took its place.
    if (result.workerWasRunning && (result.stopped || result.blocker.kind === 'port-rebound')) summary.workerStopped = true;

    const stopMessage = result.stopped
      ? result.workerWasRunning
        ? 'Stopped running worker before configuration cutover.'
        : 'No worker running — proceeding.'
      : result.blocker.kind === 'port-rebound'
        ? `Stopped the running worker, but port ${port} was taken again — proceeding.`
        : `Port ${port} is held by another process, not a memindex worker — proceeding.`;
    if (spinner) spinner.stop(stopMessage);
    else if (result.workerWasRunning) log.info(stopMessage);
  } catch (error: unknown) {
    if (error instanceof InstallAbortError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (spinner) spinner.error(`Worker shutdown failed: ${message}`);
    const owner = readOwnedWorkerOnPort(port, deps.readOwnedWorker ?? readOwnedWorkerPidInfo);
    if (owner) {
      const failure = workerShutdownFailure({ kind: 'worker-still-running', pid: owner.pid }, port);
      installerError(failure.severity, { component: 'worker-shutdown', phase, cause: error, remediation: failure.remediation }, summary);
      return;
    }
    installerError(ErrorSeverity.WARN_CONTINUE, {
      component: 'worker-shutdown',
      phase,
      cause: error,
      remediation: 'When the install finishes, run `npx memindex restart` so the worker runs the new version.',
    }, summary);
  }
}

export async function startInstalledWorker(
  port: number,
  summary: InstallSummary,
  deps: WorkerStopDeps & {
    resolveScript?: typeof resolveWorkerScript;
    startWorker?: typeof ensureWorkerStarted;
  } = {},
): Promise<WorkerStartResult> {
  const script = (deps.resolveScript ?? resolveWorkerScript)();
  if (!script) throw new Error('Worker not installed. Run npx memindex install.');
  await requireWorkerStopped(port, 'provider-cutover', summary, deps);
  return (deps.startWorker ?? ensureWorkerStarted)(port, script.scriptPath, {
    waitWhileInitializing: true,
    onProgress: message => console.error(message),
  });
}

function holdsKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsKey);
  return typeof value === 'string' && value.trim() !== '';
}

function hasPersonalProviderKey(provider: 'gemini' | 'openrouter', persisted: Record<string, unknown>): boolean {
  const vendor = provider === 'gemini' ? 'GEMINI' : 'OPENROUTER';
  const credentials = loadMemIndexEnv() as Record<string, string | undefined>;
  return [`${vendor}_API_KEY`, `${vendor}_API_KEYS`].some(name =>
    holdsKey(persisted[`MEMINDEX_${name}`])
    || holdsKey(process.env[`MEMINDEX_${name}`])
    || holdsKey(credentials[name]),
  );
}

function isPersistedProvider(value: unknown): value is ProviderId {
  return value === 'claude' || value === 'codex' || value === 'gemini'
    || value === 'openrouter' || value === 'openai-compatible';
}

/** Snapshot saved choices before a settings getter can fill defaults. */
export function prepareUpdateOptions(options: InstallOptions, alreadyInstalled: boolean): void {
  if (!options.update || options.provider) return;
  const provider = readPersistedInstallerSettings().MEMINDEX_PROVIDER;
  if (isPersistedProvider(provider) || (provider === undefined && alreadyInstalled)) {
    options.provider = isPersistedProvider(provider) ? provider : 'claude';
    options.providerSource = 'persisted';
  }
}

/** Repair only a missing key without replacing the saved model, endpoint or sync account. */
export async function completeUpdateProviderSetup(options: InstallOptions): Promise<void> {
  if (!options.update || options.providerSource !== 'persisted' || !options.provider) return;
  const provider = options.provider;
  if (provider !== 'gemini' && provider !== 'openrouter') return;
  if (hasPersonalProviderKey(provider, readPersistedInstallerSettings())) return;
  if (!isInteractive) throw new Error('Provider credentials are missing. Run npx memindex update in an interactive terminal to finish setup.');
  const apiKey = await p.password({
    message: `Paste your ${provider === 'gemini' ? 'Gemini' : 'OpenRouter'} API key:`,
    mask: '*',
    validate: (value?: string) => value?.trim() ? undefined : 'API key required',
  });
  if (p.isCancel(apiKey) || !String(apiKey).trim()) {
    throw new Error('Provider setup cancelled. Your existing provider configuration was kept.');
  }
  const keyName = provider === 'gemini' ? 'MEMINDEX_GEMINI_API_KEY' : 'MEMINDEX_OPENROUTER_API_KEY';
  if (!mergeSettings({ [keyName]: String(apiKey).trim() })) throw new Error('Could not save the missing provider API key.');
}

export function validateNonInteractiveProvider(
  options: InstallOptions,
  summary: InstallSummary,
): void {
  if (isInteractive) return;

  if (!options.provider) {
    const persisted = readPersistedInstallerSettings();
    const persistedProvider = persisted.MEMINDEX_PROVIDER;
    if (
      persistedProvider === 'claude' || persistedProvider === 'codex' || persistedProvider === 'gemini'
      || persistedProvider === 'openrouter' || persistedProvider === 'openai-compatible'
    ) {
      if (persistedProvider === 'gemini' || persistedProvider === 'openrouter') {
        const persistedKeyName = persistedProvider === 'gemini'
          ? 'MEMINDEX_GEMINI_API_KEY'
          : 'MEMINDEX_OPENROUTER_API_KEY';
        if (!hasPersonalProviderKey(persistedProvider, persisted)) {
          installerError(ErrorSeverity.ABORT, {
            component: 'provider-credentials',
            phase: 'non-interactive-validation',
            cause: new Error(`The configured ${persistedProvider} provider has no API key saved or exported, so a non-interactive run cannot keep it.`),
            remediation: `Save ${persistedKeyName} in ~/.memindex/settings.json or export it in the environment, pass --provider claude to switch to your Anthropic plan, or run the installer in an interactive terminal.`,
          }, summary);
        }
      }
      options.provider = persistedProvider;
      options.providerSource = 'persisted';
      log.info(`Non-interactive run: keeping the configured provider (${persistedProvider}).`);
      return;
    }
    options.provider = 'claude';
    options.providerSource = 'default';
    log.info('No --provider given on a non-interactive run: defaulting to your Anthropic plan (local memory).');
  }

  if (options.providerSource === 'persisted' && (options.provider === 'gemini' || options.provider === 'openrouter')
    && hasPersonalProviderKey(options.provider, readPersistedInstallerSettings())) return;
  if (options.provider === 'host') return;
  if (options.provider !== 'gemini' && options.provider !== 'openrouter') return;
  const keyName = options.provider === 'gemini'
    ? 'MEMINDEX_GEMINI_API_KEY'
    : 'MEMINDEX_OPENROUTER_API_KEY';
  const key = String(getSetting(keyName as keyof SettingsDefaults) ?? '').trim();
  if (!key) {
    installerError(ErrorSeverity.ABORT, {
      component: 'provider-credentials',
      phase: 'non-interactive-validation',
      cause: new Error(`${options.provider} requires a preconfigured personal API key when stdin is not interactive.`),
      remediation: `Save ${keyName} first, or run the installer in an interactive terminal so it can ask securely.`,
    }, summary);
  }
}

/**
 * Setup stops the worker to replace its files. If it then fails or is cancelled, start the worker
 * again. Runs while the process exits, so it only launches `memindex start` and cannot wait for it.
 */
export function restartStoppedWorker(summary: InstallSummary, launch: typeof spawn = spawn): void {
  if (!summary.workerStopped) return;
  summary.workerStopped = false;
  try {
    const child = launch(process.execPath, [process.argv[1], 'start'], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    console.error('\n  Setup did not finish, so MemIndex is starting again. Check it with: npx memindex status');
  } catch {
    console.error('\n  Setup did not finish and MemIndex is stopped. Start it with: npx memindex start');
  }
}

export async function runInstallCommand(options: InstallOptions = {}): Promise<void> {
  printTelemetryNotice();
  const summary = createInstallSummary();
  const restartWorker = () => { if (!options.noAutoStart) restartStoppedWorker(summary); };
  // Node ends on a signal without an 'exit' event, so turn both into a normal exit.
  const interrupted = () => process.exit(130);
  const terminated = () => process.exit(143);
  // Prompts leave through process.exit when the person cancels, so this is the one place all exits pass.
  process.once('exit', restartWorker);
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', terminated);
  try {
    await runInstallCommandInner(options, summary);
    clearLastInstallError();
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    if (err instanceof InstallAbortError) {
      await captureCliEvent('install_failed', {
        error_category: err.category.id,
        interactive: isInteractive,
        install_method: detectInstallMethod(),
        claude_code_version: detectClaudeCodeVersion(),
      }, { person: true });
      flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.error(`  ${line}`)));
      const headline = `Installation Aborted: ${err.category.id}`;
      if (isInteractive) {
        p.log.error(headline);
        p.log.error(err.message);
        p.log.error(err.remediation);
        p.outro(styleText('red', 'memindex installation aborted.'));
      } else {
        console.error(`\n  ${headline}`);
        console.error(`  ${err.remediation}`);
        console.error(`  ${err.message}`);
      }
      process.exit(1);
    }
    restartWorker();
    throw error;
  } finally {
    process.off('exit', restartWorker);
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', terminated);
  }
}

async function runInstallCommandInner(options: InstallOptions, summary: InstallSummary): Promise<void> {
  if (options.ide && options.runtime !== undefined) {
    const requested = normalizeRuntimeFlag(options.runtime);
    if (requested !== null) requireSupportedRuntime([canonicalIntegrationId(options.ide)], requested);
  }

  if (parseWorkerPortValue(getSetting('MEMINDEX_WORKER_PORT')) === null) {
    throw new InvalidWorkerPortError('MEMINDEX_WORKER_PORT must be a whole number from 1 to 65535');
  }
  const installStartedAt = Date.now();
  const version = readPluginVersion();
  const marketplaceDir = marketplaceDirectory();
  const alreadyInstalled = existsSync(join(marketplaceDir, 'plugin', '.claude-plugin', 'plugin.json'));
  prepareUpdateOptions(options, alreadyInstalled);
  validateNonInteractiveProvider(options, summary);
  let installedBunVersion: string | undefined;
  let installedUvVersion: string | undefined;

  if (isInteractive) {
    p.intro(styleText(['bgCyan', 'black'], options.update ? ' memindex update ' : ' Welcome to MemIndex '));
  } else {
    console.log(options.update ? 'memindex update' : 'memindex install');
  }

  let existingVersion: string | undefined;
  if (alreadyInstalled) {
    try {
      const existingPluginJson = JSON.parse(
        readFileSync(join(marketplaceDir, 'plugin', '.claude-plugin', 'plugin.json'), 'utf-8'),
      );
      existingVersion = existingPluginJson.version ?? undefined;
    } catch (error: unknown) {
      console.warn('[install] Failed to read existing plugin version:', error instanceof Error ? error.message : String(error));
    }
  }

  const dot = styleText('dim', '·');
  const segments = [`${styleText('bold', 'memindex')} ${styleText('cyan', `v${version}`)}`];
  if (existingVersion && existingVersion !== version) {
    segments.push(`installed ${styleText('yellow', `v${existingVersion}`)}`);
  } else if (existingVersion) {
    segments.push(styleText('dim', 'reinstall'));
  }
  log.info(segments.join(` ${dot} `));

  if (IS_WINDOWS) {
    const gitBash = checkWindowsGitBash();
    if (!gitBash.ok) {
      log.warn(gitBash.detail);
    }
  }

  if (alreadyInstalled && !options.update) {
    if (isInteractive) {
      const shouldContinue = await p.confirm({
        message: 'Overwrite existing installation?',
        initialValue: true,
      });

      if (p.isCancel(shouldContinue) || !shouldContinue) {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
    }
  }

  // Shell aliases shadow the installed launcher. Cancelled reinstalls leave them alone.
  stripLegacyMemIndexAlias();

  let selectedIDEs: string[];
  let updateRefresh = false;
  if (options.ide) {
    const ideId = canonicalIntegrationId(options.ide);
    selectedIDEs = [ideId];
    const allIDEs = detectInstalledIDEs();
    const match = allIDEs.find((i) => i.id === ideId);
    if (!match) {
      log.error(`Unknown IDE: ${options.ide}`);
      log.info(`Available IDEs: ${allIDEs.map((i) => i.id).join(', ')}`);
      process.exit(1);
    }
  } else if (options.update && (alreadyInstalled || options.providerSource === 'persisted')) {
    // With no recorded agents, refresh the shared plugin, any OpenCode copy and out-of-date tools.
    selectedIDEs = resolveUnconfiguredUpdateIDEs();
    updateRefresh = true;
  } else if (isInteractive) {
    selectedIDEs = await promptForIDESelection();
  } else {
    selectedIDEs = ['claude-code'];
  }

  const selectedRuntime = await promptRuntime(options, selectedIDEs);

  let workerStartResult: WorkerStartResult = 'dead';
  let startedWorkerPort: number | undefined;
  let marketplaceDependenciesInstalled = false;
  const needsMarketplace = selectedIDEs.length > 0;

  {
    const tasks: TaskDescriptor[] = [
      {
        title: 'Caching plugin version',
        task: async (message) => {
          message(`Caching v${version}...`);
          await copyPluginToCache(version);
          return `Plugin cached (v${version}) ${styleText('green', 'OK')}`;
        },
      },
      {
        title: 'Registering marketplace',
        task: async () => {
          registerMarketplace();
          return `Marketplace registered ${styleText('green', 'OK')}`;
        },
      },
      {
        title: 'Registering plugin',
        task: async () => {
          registerPlugin(version);
          return `Plugin registered ${styleText('green', 'OK')}`;
        },
      },
      {
        title: 'Enabling plugin in Claude settings',
        task: async () => {
          if (options.update && alreadyInstalled) return 'Keeping Claude Code plugin preferences';
          enablePluginInClaudeSettings();
          return `Plugin enabled ${styleText('green', 'OK')}`;
        },
      },
      {
        title: 'Setting up runtime (first install can take ~30s)',
        task: async (message) => {
          message('Checking Bun…');
          const { version: bunVersion } = await ensureBun(summary);
          message('Checking uv…');
          const { version: uvVersion } = await ensureUv(summary);
          installedBunVersion = bunVersion;
          installedUvVersion = uvVersion;
          const cacheDir = pluginCacheDirectory(version);
          if (!isInstallCurrent(cacheDir, version)) {
            const { bunPath } = await ensureBun();
            const stopHeartbeat = startHeartbeat(message, 'Installing plugin dependencies (bun install)…');
            try {
              await installPluginDependencies(cacheDir, bunPath);
            } finally {
              stopHeartbeat();
            }
            writeInstallMarker(cacheDir, version, bunVersion, uvVersion);
          }
          const stopTreeSitterHeartbeat = startHeartbeat(message, 'Checking the tree-sitter CLI…');
          try {
            await provisionTreeSitterCli(cacheDir, ErrorSeverity.WARN_CONTINUE, summary, TREE_SITTER_INSTALL_BUDGET_MS);
          } finally {
            stopTreeSitterHeartbeat();
          }
          if (needsMarketplace) {
            const stopMarketplaceHeartbeat = startHeartbeat(message, 'Installing the dependencies shipped with this release…');
            try {
              await runNpmInstallInMarketplace(summary);
              marketplaceDependenciesInstalled = true;
            } finally {
              stopMarketplaceHeartbeat();
            }
            writeInstallMarker(join(marketplaceDirectory(), 'plugin'), version, bunVersion, uvVersion);
          }
          return `Runtime ready (Bun ${bunVersion}, uv ${uvVersion}) ${styleText('green', 'OK')}`;
        },
      },
    ];

    if (needsMarketplace) {
      tasks.unshift({
        title: 'Copying plugin files to marketplace',
        task: async (message) => {
          message('Copying to marketplace directory...');
          copyPluginToMarketplace();
          return `Plugin files copied ${styleText('green', 'OK')}`;
        },
      });
      tasks.push({
        title: 'Installing marketplace dependencies',
        task: async (message) => {
          const stopHeartbeat = startHeartbeat(message, 'Installing the dependencies shipped with this release…');
          try {
            if (!marketplaceDependenciesInstalled) await runNpmInstallInMarketplace(summary);
            writeMarketplaceInstallMarkers(
              marketplaceDirectory(),
              version,
              installedBunVersion ?? 'unknown',
              installedUvVersion ?? 'unknown',
            );
          } finally {
            stopHeartbeat();
          }
          return `Dependencies installed ${styleText('green', 'OK')}`;
        },
      });
    }

    if (needsMarketplace) {
      await overwriteWithWorkerStopped(getSetting('MEMINDEX_WORKER_PORT'), summary, () => runTasks(tasks));
    } else {
      await runTasks(tasks);
    }
  }

  const hookFilesChanged = migrateInstalledHookCommands({
    hookScriptPath: join(needsMarketplace ? join(marketplaceDir, 'plugin') : pluginCacheDirectory(version), 'scripts', 'hook-runner.cjs'),
  });

  // OpenCode's search setting is refreshed by its own update step below; note whether it needed it.
  const refreshedEarlier = updateRefresh && selectedIDEs.includes('opencode') && findOutOfDateTools().setup.includes('opencode') ? ['opencode'] : [];
  const failedIDEs = await setupIDEs(selectedIDEs, summary, options.dshProfile, updateRefresh,
    options.noAutoStart !== true && selectedRuntime !== 'server');
  // After the new release is in place, so tools are compared with it (Codex's copy above all).
  const repairReports: RepairReport[] = [];
  if (updateRefresh) {
    await repairOutOfDateTools(summary, detectInstalledIDEs(), hookFilesChanged, {
      versionChanged: existingVersion !== version,
      refreshedEarlier,
      onReport: report => { repairReports.push(report); },
    });
  }

  const codexSelected = selectedIDEs.includes('codex-cli');
  const existingCodex = alreadyInstalled && existsSync(join(homedir(), '.codex', 'config.toml'));
  if ((codexSelected && !failedIDEs.includes('codex-cli')) || (!codexSelected && existingCodex)) {
    const { offerCodexHookTrust } = await import('./codex.js');
    await offerCodexHookTrust({
      interactive: isInteractive, yes: wantsNoPrompts(process.argv), onlyIfPresent: !codexSelected,
    }, { report: log.info });
  }

  if (selectedIDEs.includes('claude-code') && selectedRuntime === 'worker') {
    await offerClaudeStatusLine(options);
  }

  let autoMemoryStatus: 'disabled' | 'already-disabled' | 'left-enabled' | 'failed' | null = null;
  const autoMemoryChoice = await resolveClaudeAutoMemoryChoice(selectedIDEs, options);
  if (autoMemoryChoice === 'disable') {
    try {
      const wrote = disableClaudeAutoMemory();
      autoMemoryStatus = wrote ? 'disabled' : 'already-disabled';
      if (wrote) {
        log.success('Claude Code: auto-memory disabled (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1).');
      } else {
        log.info('Claude Code: auto-memory already disabled, leaving settings.json untouched.');
      }
    } catch (error: unknown) {
      autoMemoryStatus = 'failed';
      const err = error instanceof Error ? error : new Error(String(error));
      installerError(ErrorSeverity.WARN_CONTINUE, {
        component: 'auto-memory',
        phase: 'post-ide',
        cause: err,
      }, summary);
    }
  } else if (autoMemoryChoice === 'leave-enabled') {
    autoMemoryStatus = 'left-enabled';
    log.info('Claude Code: leaving native auto-memory enabled unless you explicitly opt in to disabling it.');
  }

  await completeUpdateProviderSetup(options);
  const selectedProvider = await promptProvider(options);
  const cloudSyncConfigured = [
    getSetting('MEMINDEX_CLOUD_SYNC_TOKEN'),
    getSetting('MEMINDEX_CLOUD_SYNC_USER_ID'),
    getSetting('MEMINDEX_CLOUD_SYNC_HUB_URL'),
  ].every((value) => typeof value === 'string' && value.trim().length > 0);
  if (selectedProvider === 'claude') {
    await promptClaudeModel(options, isInteractive && !(options.update && options.providerSource === 'persisted'));
  }

  const autoStartSkipped = options.noAutoStart === true || selectedRuntime === 'server';
  if (autoStartSkipped) summary.workerStopped = false;

  if (!isInteractive) {
    for (const line of describeInstallChoices({
      ides: selectedIDEs,
      provider: selectedProvider,
      providerSource: options.providerSource,
      runtime: selectedRuntime,
      model: selectedProvider === 'claude' ? getSetting('MEMINDEX_MODEL') : undefined,
      autoStart: !autoStartSkipped,
    })) log.info(line);
  }

  await runTasks([
    {
      title: selectedRuntime === 'server' ? 'Starting server daemon' : 'Starting worker daemon',
      task: async (message) => {
        if (selectedRuntime === 'server') {
          return `Server runtime selected — start it with ${styleText('bold', 'npx memindex server start')} ${styleText('dim', '(or via Docker compose)')}`;
        }
        if (autoStartSkipped) {
          return 'Skipped (--no-auto-start)';
        }
        let port = Number(getSetting('MEMINDEX_WORKER_PORT'));
        workerStartResult = await startInstalledWorker(port, summary);
        summary.workerStopped = false;
        port = Number(getSetting('MEMINDEX_WORKER_PORT'));
        startedWorkerPort = port;
        switch (workerStartResult) {
          case 'ready':
            return `Worker ready at http://${formatHostForUrl(getSetting('MEMINDEX_WORKER_HOST'))}:${port} ${styleText('green', 'OK')}`;
          case 'warming':
            return `Worker starting on port ${port} — finishing in background ${styleText('yellow', '⏳')}`;
          case 'dead': {
            const startFailure = getLastWorkerBootFailure()?.split('\n')[0];
            return `Worker did not start${startFailure ? ` (${startFailure})` : ''} — try \`npx memindex start\` manually ${styleText('yellow', '!')}`;
          }
        }
      },
    },
  ]);

  const repairReport = repairReports[0];
  const repairBox = repairBoxRows(repairReport, detectInstalledIDEs());
  const toolsLeft = repairBox.somethingLeft;
  const hasFailures = summary.failedIDEs.length > 0 || toolsLeft;
  const installStatus = options.update
    ? hasFailures ? 'Update Partial' : 'Update Complete'
    : hasFailures ? 'Installation Partial' : 'Installation Complete';
  const summaryLines = [
    `Version:     ${styleText('cyan', version)}`,
    `Plugin dir:  ${styleText('cyan', marketplaceDir)}`,
    `IDEs:        ${styleText('cyan', selectedIDEs.join(', '))}`,
  ];
  summaryLines.push(`Cloud sync:  ${styleText('cyan', cloudSyncConfigured ? 'ON' : 'OFF (local)')}`);
  if (autoMemoryStatus === 'disabled') {
    summaryLines.push(`Auto-memory: ${styleText('cyan', 'disabled')} (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1)`);
  } else if (autoMemoryStatus === 'already-disabled') {
    summaryLines.push(`Auto-memory: ${styleText('cyan', 'already disabled')} (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1)`);
  } else if (autoMemoryStatus === 'left-enabled') {
    summaryLines.push(`Auto-memory: ${styleText('cyan', 'left enabled')} (native Claude Code memory preserved)`);
  } else if (autoMemoryStatus === 'failed') {
    summaryLines.push(`Auto-memory: ${styleText('red', 'write failed')} (see warning above)`);
  }
  if (failedIDEs.length > 0) {
    summaryLines.push(`Failed:      ${styleText('red', failedIDEs.join(', '))}`);
  }
  if (repairBox.row) summaryLines.push(repairBox.row);

  if (isInteractive) {
    p.note(summaryLines.join('\n'), installStatus);
  } else {
    console.log(`\n  ${installStatus}`);
    summaryLines.forEach(l => console.log(`  ${l}`));
  }

  if (repairReport) printRepairReport(repairReport, detectInstalledIDEs(), { withoutRepaired: true });
  flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.log(`  ${line}`)));

  const workerHost = getSetting('MEMINDEX_WORKER_HOST');
  const workerUrlHost = formatHostForUrl(workerHost);
  const workerPort = getSetting('MEMINDEX_WORKER_PORT');

  const actualPort = startedWorkerPort ?? workerPort;
  const finalWorkerState = workerStartResult as WorkerStartResult;
  const workerReady = finalWorkerState === 'ready';
  if (!autoStartSkipped) {
    // Cloud-sync settings were present when the worker booted, so
    // one cheap read of /api/sync/status confirms sync is really configured.
    // Purely informational and fail-soft — a warming worker legitimately
    // can't answer yet, and the state is always visible via the cloud-sync skill.
    if (cloudSyncConfigured && workerReady) {
      try {
        const syncUrl = `http://${workerUrlHost}:${actualPort}/api/sync/status`;
        const syncResponse = await fetch(syncUrl, await verifiedWorkerAuth(syncUrl, {
          signal: AbortSignal.timeout(3000),
        }));
        if (syncResponse.ok) {
          const sync = await syncResponse.json() as { configured?: boolean };
          if (sync && sync.configured === false) {
            log.warn('Cloud sync: worker has not picked up the sync settings yet — it will on its next restart.');
          } else {
            log.success('Cloud sync: configured — the worker is reporting sync status.');
          }
        }
      } catch {
        // [ANTI-PATTERN IGNORED]: this read-through is purely informational; a worker still warming up legitimately can't answer, and sync state stays visible via the cloud-sync skill.
      }
    }
  }

  const workerAlive = finalWorkerState !== 'dead';
  const runtimeLabel = selectedRuntime === 'server' ? 'Server' : 'Worker';
  const runtimeStartCommand = selectedRuntime === 'server' ? 'npx memindex server start' : 'npx memindex start';
  if (selectedRuntime === 'worker') getOrCreateWorkerSecret();
  const workerBaseUrl = `http://${workerUrlHost}:${actualPort}`;
  const workerHeadline = autoStartSkipped
    ? `${styleText('yellow', '!')} ${runtimeLabel} autostart skipped — start it manually with ${styleText('bold', runtimeStartCommand)}`
    : workerReady
      ? `${styleText('green', '✓')} ${runtimeLabel} running`
      : `${styleText('yellow', '⏳')} ${runtimeLabel} starting — preparing your memory`;
  const nextStepsHeadline = autoStartSkipped || workerAlive
    ? workerHeadline
    : `${styleText('yellow', '!')} Worker did not start. Run ${styleText('bold', 'npx memindex doctor')} to see why.`;
  const openViewerCommand = styleText('bold', 'npx memindex viewer');
  const firstSuccessOpener = autoStartSkipped
    ? `once the worker is running, run ${openViewerCommand}`
    : `run ${openViewerCommand}`;
  const hostingLines = hostingOfferLines(getSetting('MEMINDEX_HOSTING_OFFER'));
  const hostingOfferNote = hostingLines.length > 0 ? ['', ...hostingLines] : [];
  const grokBotNotesOnly = selectedIDEs.length === 1 && selectedIDEs[0] === 'grok-bot' && (() => {
    const { watchable, unrecordable } = inspectGrokBot();
    return unrecordable > 0 && watchable === 0;
  })();
  const nextSteps = options.update ? [nextStepsHeadline] : [
    nextStepsHeadline,
    ``,
    ...(grokBotNotesOnly
      ? [
          `${styleText('bold', 'Chats are not recorded here.')} Memory grows when the Grok Bot calls the save_memory tool.`,
          `To see what it saved, ${firstSuccessOpener}.`,
        ]
      : [
          `${styleText('bold', 'Start working.')} Memory builds passively from your first prompt — observations stream in as Claude reads, edits, and runs commands.`,
          `To watch them live, ${firstSuccessOpener}.`,
          ``,
          `Memory injection starts on your second session in a project.`,
        ]),
    cloudSyncConfigured
      ? 'Memory syncs to the sync hub you configured.'
      : `Your memory stays in ${styleText('cyan', '~/.memindex')} on this machine. Only the AI provider you chose sees your observations, to compress them.`,
    ...hostingOfferNote,
    ``,
    `${styleText('dim', 'How it works: /how-it-works')}`,
  ];

  const noteWriterProblem = await checkNoteWriter({ configurationOnly: true }).catch(() => null);
  const finishedLine = `memindex ${options.update ? 'updated' : 'installed'}${noteWriterProblem ? ', but it cannot write notes yet. See the warning above.' : ' successfully!'}`;

  if (isInteractive) {
    p.note(nextSteps.join('\n'), 'Next Steps');
    console.log(`\n  View memory: ${styleText('underline', workerBaseUrl)}  (open it signed in: npx memindex viewer)\n`);
    if (noteWriterProblem) log.warn(noteWriterProblem);
    if (failedIDEs.length > 0) {
      p.outro(styleText('yellow', 'memindex installed with some IDE setup failures.'));
    } else if (toolsLeft) {
      p.outro(styleText('yellow', UPDATED_WITH_SOMETHING_LEFT));
    } else {
      p.outro(styleText(noteWriterProblem ? 'yellow' : 'green', finishedLine));
    }
  } else {
    console.log('\n  Next Steps');
    nextSteps.forEach(l => console.log(`  ${l}`));
    console.log(`\n  View memory: ${workerBaseUrl}  (open it signed in: npx memindex viewer)\n`);
    const workerMissing = !autoStartSkipped && !workerAlive;
    if (workerMissing) {
      for (const line of workerNotReadyMessage(runtimeStartCommand)) console.error(`  ${line}`);
      process.exitCode = 1;
    }
    if (noteWriterProblem) console.log(`\n  WARNING: ${noteWriterProblem}`);
    if (failedIDEs.length > 0) {
      console.log('\nmemindex installed with some IDE setup failures.');
      process.exitCode = 1;
    } else if (workerMissing) {
      console.log('\nmemindex installed, but the worker is not running.');
    } else if (toolsLeft) {
      console.log(`\n${UPDATED_WITH_SOMETHING_LEFT}`);
    } else {
      console.log(`\n${finishedLine}`);
    }
  }

  await captureCliEvent('install_completed', {
    ide: selectedIDEs.join(','),
    provider: selectedProvider,
    provider_source: options.providerSource ?? 'prompt',
    runtime_mode: selectedRuntime,
    is_update: alreadyInstalled,
    outcome: failedIDEs.length > 0 ? 'partial' : 'ok',
    duration_ms: Date.now() - installStartedAt,
    interactive: isInteractive,
    install_method: detectInstallMethod(),
    bun_version: installedBunVersion,
    uv_version: installedUvVersion,
    claude_code_version: detectClaudeCodeVersion(),
  }, { person: true });
}

async function runRepairCommandInner(summary: InstallSummary): Promise<void> {
  const version = readPluginVersion();
  const cacheDir = pluginCacheDirectory(version);
  const marketplaceDir = marketplaceDirectory();
  let bunVersion = 'unknown';
  let uvVersion = 'unknown';

  if (isInteractive) {
    p.intro(styleText(['bgCyan', 'black'], ' memindex repair '));
  } else {
    console.log('memindex repair');
  }
  log.info(`Version: ${styleText('cyan', version)}`);

  await runTasks([
    {
      title: 'Setting up runtime',
      task: async (message) => {
        message('Checking Bun…');
        const bun = await ensureBun(summary);
        bunVersion = bun.version;
        message('Checking uv…');
        const uv = await ensureUv(summary);
        uvVersion = uv.version;
        if (!existsSync(join(cacheDir, 'package.json'))) {
          message('Cache missing — repopulating from npm package…');
          await copyPluginToCache(version);
        }
        syncBundledSkills(npmPackagePluginDirectory(), cacheDir, getSetting('MEMINDEX_SKILLS_DISABLED'));
        if (process.platform === 'win32') {
          // Existing caches need the new launcher too; repair usually skips copying them.
          cpSync(join(npmPackagePluginDirectory(), 'scripts/windows-hook-launcher.cjs'),
            join(cacheDir, 'scripts/windows-hook-launcher.cjs'));
          configureWindowsHooks(cacheDir);
        }
        message('Reinstalling plugin dependencies…');
        const { bunPath } = bun;
        await installPluginDependencies(cacheDir, bunPath);
        message('Provisioning the tree-sitter CLI…');
        await provisionTreeSitterCli(cacheDir, ErrorSeverity.ABORT, summary);
        refreshHookArtifacts(npmPackagePluginDirectory(), cacheDir);
        configureWindowsHooks(cacheDir);
        writeInstallMarker(cacheDir, version, bunVersion, uvVersion);
        registerPlugin(version);
        return `Runtime ready (Bun ${bunVersion}, uv ${uvVersion}) ${styleText('green', 'OK')}`;
      },
    },
    {
      title: 'Repairing marketplace runtime',
      task: async (message) => {
        message('Repopulating marketplace root from npm package…');
        copyPluginToMarketplace();
        message('Reinstalling marketplace dependencies…');
        const stopHeartbeat = startHeartbeat(message, 'Installing the dependencies shipped with this release…');
        try {
          await runNpmInstallInMarketplace(summary);
          writeMarketplaceInstallMarkers(marketplaceDir, version, bunVersion, uvVersion);
        } finally {
          stopHeartbeat();
        }
        return `Marketplace runtime ready ${styleText('green', 'OK')}`;
      },
    },
  ]);

  migrateInstalledHookCommands({ hookScriptPath: join(marketplaceDir, 'plugin', 'scripts', 'hook-runner.cjs') });

  flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.log(`  ${line}`)));

  if (isInteractive) {
    p.outro(styleText('green', 'memindex repair complete.'));
  } else {
    console.log('memindex repair complete.');
  }
}

export async function runRepairCommand(): Promise<void> {
  const summary = createInstallSummary();
  try {
    await runRepairCommandInner(summary);
    clearLastInstallError();
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    if (err instanceof InstallAbortError) {
      flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.error(`  ${line}`)));
      const headline = `Repair Aborted: ${err.category.id}`;
      if (isInteractive) {
        p.log.error(headline);
        p.log.error(err.message);
        p.log.error(err.remediation);
        p.outro(styleText('red', 'memindex repair aborted.'));
      } else {
        console.error(`\n  ${headline}`);
        console.error(`  ${err.remediation}`);
        console.error(`  ${err.message}`);
      }
      process.exit(1);
    }
    throw error;
  }
}
