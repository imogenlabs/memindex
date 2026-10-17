import * as p from '@clack/prompts';
import { styleText } from 'node:util';
import { randomUUID } from 'crypto';
import { spawnSync } from 'child_process';
import { loadTelemetryConfig, saveTelemetryConfig } from '../../services/telemetry/consent.js';
import { captureCliEvent } from '../../services/telemetry/cli-telemetry.js';
import { buildSpawnSyncInvocation, lookupWindowsCommand, spawnHidden } from '../../shared/spawn.js';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { readProjectAttribution, replaceOwnedFiles } from '../../shared/owned-file-install.js';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { loadMemIndexEnv, saveMemIndexEnv } from '../../shared/EnvManager.js';
import { ensureWorkerStarted, type WorkerStartResult } from '../../services/worker-spawner.js';
import { formatHostForUrl } from '../../shared/worker-utils.js';
import {
  ensureBun,
  ensureUv,
  installPluginDependencies,
  provisionTreeSitterCli,
  writeInstallMarker,
  isInstallCurrent,
  getBunPath,
} from '../install/setup-runtime.js';
import { playBanner } from '../banner.js';
import { normalizeRuntimeFlag } from './server-runtime-setup.js';
import { ErrorSeverity } from '../install/error-taxonomy.js';
import {
  createInstallSummary,
  flushSummary,
  installerError,
  InstallAbortError,
  type InstallSummary,
} from '../install/error-reporter.js';
import { extractEresolveBlock, isEresolve, npmErrorCode, runNpmStrict } from '../install/npm-install-helper.js';
import { PROVIDER_PROMPT_MESSAGE, buildProviderOptions, type PromptProvider } from '../install/provider-choice.js';
import { hasRetiredHostedSettings, retiredHostedSetupIsSelected, RETIRED_HOSTED_NOTICE } from '../../shared/retired-hosted-memory.js';
import { hostingOfferLines } from '../install/hosting-offer.js';
import { offerExistingMemoryImport } from '../install/existing-memory-offer.js';
import { defaultOldPluginDataDir } from '../../services/import/old-plugin-location.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import {
  buildAnthropicMaxLocalSettings,
  buildHostObserverSettings,
  buildNonInteractiveOpenRouterSettings,
  buildPersonalOpenRouterSettings,
} from '../provider-settings.js';

function getSetting<K extends keyof SettingsDefaults>(key: K): SettingsDefaults[K] {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)[key];
}

const isInteractive = process.stdin.isTTY === true;

/** How long `install` waits for the tree-sitter CLI download before warning and moving on. */
const TREE_SITTER_INSTALL_BUDGET_MS = 2 * 60 * 1000;

/**
 * Which package manager launched this CLI (npx / bunx / pnpm / yarn), parsed
 * from npm_config_user_agent ("npm/10.8.2 node/v22.14.0 darwin arm64 ...").
 * Bounded enum for telemetry — never raw user-agent content.
 */
function detectInstallMethod(): string {
  const agent = process.env.npm_config_user_agent ?? '';
  const name = agent.split('/')[0]?.trim().toLowerCase();
  if (name === 'npm' || name === 'bun' || name === 'pnpm' || name === 'yarn') return name;
  if (process.versions.bun) return 'bun';
  return 'unknown';
}

/**
 * Claude Code CLI version, best effort. Hook/plugin behavior differs across
 * Claude Code releases, so this is key for diagnosing installs whose worker
 * never starts. Missing binary or timeout → undefined (dropped by scrubber).
 */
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
  // "2.0.14 (Claude Code)" → "2.0.14"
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

/**
 * Tick a task's spinner message with elapsed seconds. The multi-minute
 * dependency installs used to sit on one static message (and previously a
 * blocked event loop), which read as a stalled install. Returns a stop
 * function for a finally block. Non-interactive runs get the label once —
 * a per-second console.log line would spam CI logs.
 */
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

async function bufferConsole<T>(fn: () => Promise<T>): Promise<{ result: T; output: string }> {
  if (!isInteractive) {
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
import { prunePluginCacheSafely } from '../utils/prune-cache.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { readFlatSettings } from '../utils/settings.js';
import { shutdownWorkerAndWait, type ShutdownBlocker } from '../../services/install/shutdown-helper.js';
import { holdSpawnLock, SPAWN_LOCK_STALE_MS } from '../../shared/worker-spawn-gate.js';
import { readOwnedWorkerPidInfo, type PidInfo } from '../../supervisor/process-registry.js';
import { isWorkerAutostartDisabled } from '../../shared/worker-autostart.js';
import { detectInstalledIDEs } from './ide-detection.js';
import { initialIDESelection } from './ide-detection.js';
import { canonicalIntegrationId } from '../../shared/integration-id.js';
import { checkWindowsGitBash } from '../utils/windows-git-bash-preflight.js';
import { removeTree } from '../../shared/safe-remove.js';

function registerMarketplace(): void {
  const knownMarketplaces = readJsonSafe<Record<string, any>>(knownMarketplacesPath(), {});

  // The source repository is private, so Claude Code reads the copy this
  // installer just wrote instead of pulling from GitHub. Updates arrive through
  // `npx memindex@latest update`, which installs the newest npm release.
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

/**
 * Disable Claude Code's built-in auto-memory by setting CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
 * in ~/.claude/settings.json `env` block. memindex provides its own persistent memory
 * via plugin hooks; the built-in MEMORY.md system creates shadow state outside the user's
 * control and competes with memindex for context window tokens.
 *
 * Per anthropics/claude-code#23544, the env var is the only supported toggle.
 *
 * Idempotent: only writes when not already set, preserves existing env vars and other
 * settings keys, and merges atomically. Returns true when a write happened (for the
 * caller to surface in the install summary).
 */
export function disableClaudeAutoMemory(): boolean {
  const settings = readJsonSafe<Record<string, any>>(claudeSettingsPath(), {});
  const env = (settings.env && typeof settings.env === 'object') ? settings.env : {};

  if (env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === '1') {
    return false;
  }

  settings.env = { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  writeJsonFileAtomic(claudeSettingsPath(), settings);
  return true;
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

  // @clack/prompts 1.8: isCancel narrows to unique CANCEL_SYMBOL, not generic symbol.
  if (p.isCancel(choice) || typeof choice === 'symbol') {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }

  return choice;
}

export function makeIDETask(ideId: string, summary: InstallSummary, dshProfile?: string): TaskDescriptor | null {
  const recordFailure = (label: string, output: string) => {
    // Route every per-IDE failure through the central decision point. A single
    // IDE failure is FAIL_LOUD_PER_IDE (partial install); the summary headline
    // and exit code reflect it. The stderr is preserved verbatim in `details`.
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
        task: async () => `Claude Code: plugin registered ${styleText('green', 'OK')}`,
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
          const { installGrokBotIntegration } = await import('../../services/integrations/GrokBotInstaller.js');
          const { result, output } = await bufferConsole(async () => installGrokBotIntegration());
          if (result !== 0) {
            recordFailure('Grok Bot: transcript watch installation failed', output);
            return `Grok Bot: transcript watch installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Grok Bot: transcript watch installed ${styleText('green', 'OK')}`;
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

    case 'opencode': {
      return {
        title: 'OpenCode: installing plugin',
        task: async (message) => {
          message('Loading OpenCode installer…');
          const {
            installOpenCodeIntegration,
            getOpenCodeAgentsMdPath,
            OPENCODE_MCP_REGISTRATION_INCOMPLETE,
            OPENCODE_OLD_CONTEXT_BLOCK_LEFT,
          } = await import('../../services/integrations/OpenCodeInstaller.js');
          message('Installing OpenCode plugin…');
          const { result, output } = await bufferConsole(() => installOpenCodeIntegration());
          if (result === OPENCODE_MCP_REGISTRATION_INCOMPLETE) {
            // The plugin is installed; only the MCP entry is missing. That is a
            // partial install, not a failed IDE: record a WARN_CONTINUE warning
            // (exit 0) and keep the integration's captured output so its
            // remediation reaches the user after the spinners.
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
            // Installed, but the stale memory block an older install wrote into
            // the global AGENTS.md is still there: a warning with the remedy.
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
          const { result, output } = await bufferConsole(() => installT3Code(marketplaceDirectory()));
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
          return `Codex CLI: hooks marketplace registered ${styleText('green', 'OK')}`;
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

    case 'copilot-cli':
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

async function setupIDEs(selectedIDEs: string[], summary: InstallSummary, dshProfile?: string): Promise<string[]> {
  const tasks: TaskDescriptor[] = [];
  for (const ideId of selectedIDEs) {
    const taskDescriptor = makeIDETask(ideId, summary, dshProfile);
    if (taskDescriptor) tasks.push(taskDescriptor);
  }

  if (tasks.length > 0) {
    await runTasks(tasks);
  }

  // FAIL_LOUD_PER_IDE failures were recorded on the summary; if EVERY selected
  // IDE failed, escalate to an ABORT (all-ides-failed) — a fully failed install
  // must not print "Installation Complete".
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

function applyClaudeCodePathSetupIfNeeded(): void {
  const home = homedir();
  const claudeBinDir = join(home, '.local', 'bin');
  const claudeBinary = join(claudeBinDir, 'claude');

  if (!existsSync(claudeBinary)) return;

  const currentPath = process.env.PATH ?? '';
  const pathEntries = currentPath.split(':');
  if (pathEntries.includes(claudeBinDir)) return;

  const { path: configFile, shell } = detectShellConfigFile();
  const binPathLiteral = '$HOME/.local/bin';
  const exportLine = shell === 'fish'
    ? `set -gx PATH ${claudeBinDir} $PATH`
    : `export PATH="${binPathLiteral}:$PATH"`;

  let existing = '';
  if (existsSync(configFile)) {
    try {
      existing = readFileSync(configFile, 'utf-8');
    } catch (error: unknown) {
      // [ANTI-PATTERN IGNORED]: the failure is already surfaced to the user via the interactive-aware log.warn wrapper below (p.log.warn in a TTY, console.warn otherwise); a raw console call here would double-print.
      log.warn(`Could not read ${configFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    try {
      mkdirSync(dirname(configFile), { recursive: true });
    } catch {
      // Best-effort directory creation.
    }
  }

  if (existing.includes(claudeBinDir) || existing.includes(binPathLiteral)) {
    log.info(`Claude Code PATH already configured in ${configFile}`);
  } else {
    try {
      const trailing = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
      const block = `${trailing}\n# Added by memindex installer for Claude Code\n${exportLine}\n`;
      writeFileSync(configFile, existing + block, 'utf-8');
      log.success(`Added Claude Code to PATH in ${configFile}`);
    } catch (error: unknown) {
      // [ANTI-PATTERN IGNORED]: the failure is already surfaced to the user via the interactive-aware log.warn wrapper below (p.log.warn in a TTY, console.warn otherwise), together with the manual remediation command.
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
          // [ANTI-PATTERN IGNORED]: the failure is already surfaced to the user via the interactive-aware log.warn wrapper below (p.log.warn in a TTY, console.warn otherwise); PATH setup is best-effort after a successful install.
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
    const detectedTag = ide.detected ? ' [detected]' : '';
    return {
      value: ide.id,
      label: ide.label,
      hint: `${ide.hint}${detectedTag}`,
    };
  });

  // Prefer the agents already installed; Claude Code is the fallback when none are detected.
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

function copyPluginToMarketplace(): void {
  const marketplaceDir = marketplaceDirectory();
  const packageRoot = npmPackageRootDirectory();

  const attribution = readProjectAttribution(packageRoot);
  ensureDirectoryExists(marketplaceDir);

  const allowedTopLevelEntries = [
    '.agents',
    '.claude-plugin',
    '.codex-plugin',
    '.cursor-plugin',
    'memindex-cursor',
    'memindex-grok-bot',
    'plugin',
    'package-lock.json',
    'openclaw',
    'omp',
    'hermes',
    'pi',
    'dsh',
    'dist',
    'README.md',
    'CHANGELOG.md',
  ];

  for (const entry of allowedTopLevelEntries) {
    const sourcePath = join(packageRoot, entry);
    const destPath = join(marketplaceDir, entry);
    if (!existsSync(sourcePath)) continue;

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

/**
 * Keep only the marketplace entries whose local `source` shipped.
 *
 * The repo's root .claude-plugin/marketplace.json can list a plugin whose
 * folder the npm package does not ship. Copied verbatim, the manifest would
 * advertise a plugin whose source is missing from the marketplace directory,
 * so drop every entry whose relative source path does not exist there.
 * Non-path sources (a GitHub repo object) are kept as-is.
 */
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

  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, plugins: shipped }, null, 2)}\n`);
}

/**
 * Write a runtime-only package.json into the marketplace directory.
 *
 * The root package.json declares ~40 dev-only tree-sitter grammars whose peer
 * ranges conflict (@derekstride/tree-sitter-sql wants tree-sitter@^0.21.0 while
 * @tree-sitter-grammars/tree-sitter-lua wants tree-sitter@^0.22.4). Copying it
 * verbatim makes `npm install --omit=dev` still resolve those dev edges and
 * abort with ERESOLVE (#3636). A consumer install needs only the two live
 * runtime deps, so we strip devDependencies and trustedDependencies before npm
 * ever sees the graph.
 */
export function writeTrimmedMarketplacePackageJson(packageRoot: string, marketplaceDir: string): void {
  const sourcePath = join(packageRoot, 'package.json');
  if (!existsSync(sourcePath)) return;

  const pkg = JSON.parse(readFileSync(sourcePath, 'utf-8')) as Record<string, unknown>;
  delete pkg.devDependencies;
  delete pkg.trustedDependencies;

  writeFileSync(join(marketplaceDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
}

async function copyPluginToCache(version: string): Promise<void> {
  const sourcePluginDirectory = npmPackagePluginDirectory();
  const cachePath = pluginCacheDirectory(version);

  removeTree(cachePath, dirname(cachePath));
  ensureDirectoryExists(cachePath);
  cpSync(sourcePluginDirectory, cachePath, { recursive: true, force: true });

  // Prune superseded versions now that the new one has landed. Without this the
  // cache grew one directory per release forever, and every retained directory
  // stayed a runnable old-version worker source (#4105). The safe prune keeps
  // the just-written version plus N-1 and protects any live worker's version —
  // the repair path reaches here without stopping the worker, so a running
  // older worker must never lose its source directory. It also keeps the
  // newest version whose dependencies are complete: the one just copied has
  // none until "Setting up runtime" installs them, and that step can fail.
  // Pruning is housekeeping: it runs inside runTasks, before the provider
  // step, so any failure (a corrupt installed_plugins.json, say) only warns.
  try {
    const pruned = await prunePluginCacheSafely({ additionalProtectedVersions: [version] });
    if (pruned.retainedForLiveWorker) {
      log.info('Skipped cache prune: a worker is running but its version could not be read; retaining all versions.');
    } else if (pruned.removed.length > 0) {
      log.info(`Pruned ${pruned.removed.length} stale plugin cache version(s): ${pruned.removed.join(', ')}`);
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
  // Hooks execute from marketplace/plugin, and Codex caches only that nested
  // directory. Keep the runtime marker beside the package.json the hook reads
  // so SessionStart does not report a completed install as missing.
  writeInstallMarker(join(marketplaceDir, 'plugin'), version, bunVersion, uvVersion);
}

/**
 * Install marketplace dependencies, strict-first.
 *
 * Phase 4 of plans/04-installer-transparency.md: the old code ALWAYS passed
 * `--legacy-peer-deps`, papering over any real peer conflict unconditionally.
 * Now we run strict first and only fall back to `--legacy-peer-deps` on a
 * confirmed ERESOLVE token, announced loudly. `--ignore-scripts` is the default
 * (v12.6.2 lesson: a transitive postinstall can hang the install).
 */
async function runNpmInstallInMarketplace(summary: InstallSummary): Promise<void> {
  const marketplaceDir = marketplaceDirectory();
  const packageJsonPath = join(marketplaceDir, 'package.json');

  if (!existsSync(packageJsonPath)) return;

  const baseFlags = ['install', '--omit=dev', '--ignore-scripts'];
  const strictResult = await runNpmStrict(marketplaceDir, baseFlags);
  if (strictResult.code === 0) return;

  if (strictResult.timedOut) {
    installerError(ErrorSeverity.ABORT, {
      component: 'marketplace-npm-install',
      phase: 'marketplace-deps',
      cause: new Error('npm install timed out'),
      details: strictResult.stderr.slice(0, 4000),
    }, summary);
  }

  if (!isEresolve(strictResult.stderr)) {
    // A strict failure with no ERESOLVE is a real bug — never retry, ABORT.
    // npm's own error code goes in the cause so the taxonomy can name the fix.
    const npmCode = npmErrorCode(strictResult.stderr);
    installerError(ErrorSeverity.ABORT, {
      component: 'marketplace-npm-install',
      phase: 'marketplace-deps',
      cause: new Error(`npm install failed (exit ${strictResult.code})${npmCode ? `: ${npmCode}` : ''}`),
      details: strictResult.stderr.slice(0, 4000),
    }, summary);
  }

  // Confirmed ERESOLVE — log loudly, attempt one fallback with --legacy-peer-deps.
  log.warn('npm reported an ERESOLVE peer-dependency conflict in marketplace deps; retrying once with --legacy-peer-deps.');
  log.warn(extractEresolveBlock(strictResult.stderr));

  const legacyResult = await runNpmStrict(marketplaceDir, [...baseFlags, '--legacy-peer-deps']);
  if (legacyResult.code === 0) {
    summary.warnings.push({
      component: 'marketplace-npm-install',
      message: 'tree-sitter peer-dep ERESOLVE was resolved with the --legacy-peer-deps fallback. Benign for the marketplace install; re-evaluate when tree-sitter peer ranges change.',
      remediation: 'No action required.',
    });
    return;
  }

  installerError(ErrorSeverity.ABORT, {
    component: 'marketplace-npm-install',
    phase: 'marketplace-deps',
    cause: new Error(`npm install --legacy-peer-deps still failed (exit ${legacyResult.code}): ERESOLVE`),
    details: legacyResult.stderr.slice(0, 4000),
  }, summary);
}

/**
 * Merge installer settings into settings.json through the shared settings
 * document boundary. The whole document is kept (a Claude-Code-style `env`
 * wrapper and its root peers survive). An unreadable file is no longer reset
 * to `{}`: it is moved aside to `settings.json.corrupt-<epoch-ms>` (the user's
 * bytes are kept) and a fresh document is written, so a corrupt file can never
 * stop setup or drop a saved key. Returns false only when the
 * write itself fails; the worker and hooks refuse-and-report instead. The
 * boundary writes settings.json owner-only from the first byte (it can carry
 * provider API keys and the sync token).
 */
export function mergeSettings(
  updates: Record<string, string>,
  settingsPath: string = USER_SETTINGS_PATH,
): boolean {
  const result = updateSettingsDocument(settingsPath, updates, {}, undefined, { quarantineCorrupt: true });
  if (result.status === 'refused') {
    const reason = result.error instanceof Error ? result.error.message : String(result.error);
    // A quarantined file is moved back when the fresh write fails; quarantinedTo
    // survives only if even that move failed, so say where the bytes are.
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
// Phase 1d: Persisted DB literals (`server_beta_schema_migrations`, job_type
// enums, `server-beta-worker` lockedBy marker) are intentionally preserved in
// the source code; runtime-selector dual-accepts both `'server'` and
// `'server-beta'` settings values, but the installer writes the new canonical
// form `'server'` going forward (settings keys: MEMINDEX_SERVER_{URL,
// API_KEY,PROJECT_ID}).
type RuntimeId = 'worker' | 'server';

/** Read only persisted values: environment secrets must never be copied to disk. */
function readPersistedInstallerSettings(): Record<string, unknown> {
  try {
    return readFlatSettings(USER_SETTINGS_PATH) ?? {};
  } catch {
    // settings.json is optional and may be hand-edited; provider prompts retain
    // their normal recovery paths when it cannot be read.
    return {};
  }
}

function readRawStoredAuthMethod(): 'subscription' | 'api-key' | 'gateway' | undefined {
  try {
    const value = readFlatSettings(USER_SETTINGS_PATH)?.MEMINDEX_CLAUDE_AUTH_METHOD;
    if (value === 'subscription' || value === 'api-key' || value === 'gateway') return value;
    return undefined;
  } catch {
    // [ANTI-PATTERN IGNORED]: settings.json is optional and may be absent or hand-edited into invalid JSON; falling back to env-based auth detection in resolveClaudeAuthMethod is the designed recovery.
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

const DEFAULT_SERVER_RUNTIME_BASE_URL = 'http://127.0.0.1:38877';

function requireSupportedRuntime(selectedIDEs: string[], runtime: RuntimeId): void {
  if (runtime === 'server' && selectedIDEs.some(id => id === 'pi' || id === 'dsh')) {
    log.error('Pi and DeepSeek Harness currently require --runtime worker.');
    process.exit(1);
  }
}

async function promptRuntime(options: InstallOptions, selectedIDEs: string[]): Promise<RuntimeId> {
  // #2543 — non-interactive runtime selection via `--runtime`. When the flag is
  // present we never prompt and never fall back to the worker path: we resolve
  // the requested runtime deterministically and, for the server runtime, plan +
  // execute the server-specific setup (Docker stack, key gen, IDE MCP config).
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
    mergeSettings({ MEMINDEX_RUNTIME: 'worker' });
    return 'worker';
  }

  const selected = await p.select<RuntimeId>({
    message: 'Which runtime should memindex start after install?',
    options: [
      { value: 'worker', label: 'Worker', hint: 'stable compatibility path' },
      { value: 'server', label: 'Server (beta)', hint: 'REST V1, API keys, team-ready storage' },
    ],
    initialValue: 'worker',
  });

  // @clack/prompts 1.8: isCancel narrows to unique CANCEL_SYMBOL, not generic symbol.
  if (p.isCancel(selected) || typeof selected === 'symbol') {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }

  requireSupportedRuntime(selectedIDEs, selected);
  mergeSettings({
    MEMINDEX_RUNTIME: selected,
  });

  if (selected === 'server') {
    await maybeBootstrapServerApiKey();
  }
  return selected;
}

// #2543 — set up the server runtime non-interactively. Docker stack bring-up
// is config-only here (we log the command an operator must run / a CI
// provisioner executes); key generation reuses the same bootstrap path as the
// interactive flow (createServerApiKey via server-bootstrap), and the IDE MCP
// config target is recorded in settings so hooks resolve the server runtime.
async function setupServerRuntimeNonInteractive(options: InstallOptions): Promise<void> {
  const serverBaseUrl = (options.serverUrl ?? '').trim() || DEFAULT_SERVER_RUNTIME_BASE_URL;

  mergeSettings({ MEMINDEX_RUNTIME: 'server', MEMINDEX_SERVER_URL: serverBaseUrl });

  log.info(
    'Server runtime selected. Bring up the bundled stack with '
      + '`docker compose up -d postgres valkey memindex-server memindex-worker` '
      + `(pg + redis/valkey). The server listens at ${serverBaseUrl}.`,
  );

  // The server mounts its MCP endpoint at `<baseUrl>/mcp` over HTTP (vs. the
  // worker's stdio transport); trailing slashes are trimmed so we never emit
  // `http://host//mcp`.
  log.info(
    `IDE MCP config target for the server runtime: http ${serverBaseUrl.replace(/\/+$/, '')}/mcp`,
  );

  await maybeBootstrapServerApiKey();
}

async function maybeBootstrapServerApiKey(): Promise<void> {
  // Only attempt if Postgres is configured. Without DATABASE_URL we cannot
  // reach the api_keys table — the operator must configure the server first
  // and rerun `memindex server keys rotate`.
  if (!process.env.MEMINDEX_SERVER_DATABASE_URL) {
    log.warn(
      'Skipping local hook API key bootstrap: MEMINDEX_SERVER_DATABASE_URL is not set. '
        + 'Run `npx memindex server keys rotate` after configuring Postgres to provision a key.',
    );
    return;
  }
  try {
    await bootstrapAndPersistServerApiKey();
  } catch (error: unknown) {
    // [ANTI-PATTERN IGNORED]: the failure is already surfaced to the user via the interactive-aware log.warn wrapper below (p.log.warn in a TTY, console.warn otherwise), including the manual remediation command.
    log.warn(
      `Failed to bootstrap server API key: ${error instanceof Error ? error.message : String(error)}. `
        + 'Hooks will fall back to the worker until you run `npx memindex server keys rotate`.',
    );
  }
}

async function bootstrapAndPersistServerApiKey(): Promise<void> {
  const { bootstrapServerApiKey, revokeServerApiKey, persistServerSettings } = await import(
    '../../services/hooks/server-bootstrap.js'
  );
  const result = await bootstrapServerApiKey();
  const persisted = persistServerSettings(USER_SETTINGS_PATH, {
    apiKey: result.rawKey,
    projectId: result.projectId,
  });
  if (persisted) {
    log.info(
      `Provisioned local hook API key (project=${result.projectId.slice(0, 8)}…). `
        + 'Settings saved with mode 0600.',
    );
    return;
  }
  // The key exists server-side but no hook can use it: revoke it rather than
  // leave an orphaned live credential, and say how to recover.
  await revokeServerApiKey(result.apiKeyId).catch((error: unknown) => {
    log.warn(`Could not revoke the unpersisted server API key: ${error instanceof Error ? error.message : String(error)}`);
  });
  log.warn('Server API key was provisioned but settings.json could not be updated. Repair or restore ~/.memindex/settings.json and rerun the installer.');
}

/** Exported for tests: the provider step of `install` and `update`. */
export async function promptProvider(options: InstallOptions): Promise<ProviderId> {
  const initialProvider = (getSetting('MEMINDEX_PROVIDER') as ProviderId) || 'claude';
  const persistedSettings = readPersistedInstallerSettings();

  const persistClaudeProvider = (authMethod?: 'subscription' | 'api-key' | 'gateway') => {
    const resolvedAuthMethod = authMethod ?? resolveClaudeAuthMethod();
    const wrote = mergeSettings({
      MEMINDEX_PROVIDER: 'claude',
      MEMINDEX_CLAUDE_AUTH_METHOD: resolvedAuthMethod,
    });
    if (wrote) log.info('Saved Claude Agent SDK configuration to ~/.memindex/settings.json');
  };

  const useSubscriptionAuth = () => {
    const wrote = mergeSettings(buildAnthropicMaxLocalSettings(persistedSettings));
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

  // A provider reused from settings on a non-interactive run is already fully
  // configured. Re-running the claude branch would call useSubscriptionAuth(),
  // which blanks the cloud-sync credentials, so a persisted setup must survive
  // a non-TTY `npx memindex update` untouched.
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
    if (retiredHostedSetupIsSelected(persistedSettings)) log.warn(RETIRED_HOSTED_NOTICE);
    const providerResult = await p.select<PromptProvider>({
      message: PROVIDER_PROMPT_MESSAGE,
      options: buildProviderOptions(),
      initialValue: 'claude',
    });
    // @clack/prompts 1.8: isCancel narrows to unique CANCEL_SYMBOL, not generic symbol.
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
    // Only a persisted configuration carries this provider, and it returned
    // above. The installer has no setup flow for it: the endpoint, model and
    // key are set in ~/.memindex/settings.json.
    throw new Error('The openai-compatible provider is configured in ~/.memindex/settings.json, not by the installer.');
  }

  const providerLabel = selectedProvider === 'gemini' ? 'Gemini' : 'OpenRouter';
  const keyEnvName = selectedProvider === 'gemini'
    ? 'MEMINDEX_GEMINI_API_KEY'
    : 'MEMINDEX_OPENROUTER_API_KEY';

  const existingKey = getSetting(keyEnvName as keyof SettingsDefaults) as string | undefined;
  const existingKeyIsRetired = selectedProvider === 'openrouter'
    && hasRetiredHostedSettings({
      MEMINDEX_OPENROUTER_BASE_URL: getSetting('MEMINDEX_OPENROUTER_BASE_URL'),
      MEMINDEX_OPENROUTER_API_KEY: existingKey,
    });
  if (existingKey && existingKey.trim().length > 0 && !existingKeyIsRetired) {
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
    log.warn(`API key prompt cancelled — falling back to Claude provider.`);
    persistClaudeProvider();
    return 'claude';
  }

  const apiKey = String(apiKeyResult).trim();
  const updates = selectedProvider === 'openrouter'
    ? buildPersonalOpenRouterSettings(
      apiKey,
      readPersistedInstallerSettings(),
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

async function promptClaudeModel(options: InstallOptions): Promise<void> {
  const allowed = new Set([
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

  if (!isInteractive) return;

  const initialModel = getSetting('MEMINDEX_MODEL');

  if (allowCustomModel) {
    const result = await p.text({
      message: 'Which model should the gateway use?',
      placeholder: 'claude-haiku-4-5-20251001',
      defaultValue: initialModel || 'claude-haiku-4-5-20251001',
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

  const initialValue = allowed.has(initialModel) ? initialModel : 'claude-haiku-4-5-20251001';

  const result = await p.select<string>({
    message: 'Which Claude model should memindex use to compress observations?\nThis runs whenever you and Claude touch a file — keep it cheap and fast.',
    options: [
      { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5 (recommended — fast, cheap, great for compression)' },
      { value: 'claude-sonnet-5', label: 'Sonnet 5 (balanced quality and cost)' },
      { value: 'claude-opus-4-8', label: 'Opus 4.8 (highest quality, slowest)' },
    ],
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

/**
 * Final step of the install flow: offer telemetry, off unless they say yes
 * (AMEM-24). Skipped entirely when no MEMINDEX_TELEMETRY_KEY is set, because
 * MemIndex ships no analytics key and nothing could be sent. Asked ONCE — a telemetry.json with a recorded
 * enabled decision means the user already chose, and we never re-nag. An
 * installId-only config (written by the worker's ID bootstrap) does NOT count
 * as a decision. Respects DO_NOT_TRACK (skip entirely: they already answered),
 * CI, and non-TTY. See docs/public/telemetry.mdx for what is/isn't collected.
 */
async function promptTelemetryOptIn(): Promise<void> {
  if (!isInteractive) return;
  if (process.env.CI) return;
  if (!process.env.MEMINDEX_TELEMETRY_KEY) return;
  const dnt = process.env.DO_NOT_TRACK;
  if (dnt !== undefined && dnt !== '' && dnt !== '0' && dnt !== 'false') return;
  const existing = loadTelemetryConfig();
  if (existing?.enabled !== undefined) return;

  p.log.message(styleText('dim', 
    'Anonymous install ID only — no prompts, file paths, code, or project names, ever.\n'
    + 'Details: https://memindex.ai · Change anytime: memindex telemetry disable',
  ));
  const consent = await p.confirm({
    message: 'Share anonymized usage data? It is off unless you say yes.',
    initialValue: false,
  });
  if (p.isCancel(consent)) return;

  saveTelemetryConfig({
    enabled: consent === true,
    installId: existing?.installId || randomUUID(),
    decidedAt: new Date().toISOString(),
  });
  log.success(consent ? 'Thanks! Anonymized usage sharing is on.' : 'No problem — telemetry is off.');
}

export interface InstallOptions {
  ide?: string;
  dshProfile?: string;
  /**
   * `openai-compatible` is never a flag value: it is only ever kept from
   * settings.json by a non-interactive run (`providerSource: 'persisted'`).
   */
  provider?: 'claude' | 'codex' | 'gemini' | 'openrouter' | 'openai-compatible' | 'host';
  /**
   * How `provider` was decided. `flag` for an explicit `--provider`, `default` when a fresh
   * non-interactive run fell back to claude, `persisted` when a non-interactive
   * run reused the provider already in settings, `prompt` for the interactive
   * select. Reported on install_completed as `provider_source`.
   */
  providerSource?: 'flag' | 'default' | 'persisted' | 'prompt';
  model?: string;
  noAutoStart?: boolean;
  disableAutoMemory?: boolean;
  // #2543 — non-interactive runtime selection. `server` is the operator-facing
  // alias for the canonical `server-beta` runtime id.
  runtime?: 'worker' | 'server' | 'server-beta';
  // Base URL the server runtime (and the injected IDE MCP config) targets.
  serverUrl?: string;
}

/**
 * How the installer reacts when the worker port is not free. This runs before
 * the provider step, which the install must still reach, so it aborts only
 * when a live memindex worker demonstrably holds the port: the verified owner
 * of the PID file, the worker the stop targeted, is still alive. Its in-memory
 * configuration would outlive the overwrite. A port some other process holds,
 * or one taken again after that worker exited, only warns. Exported for tests.
 */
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
        // Identified only by its /api/health answers: never name that PID in
        // a kill command (it may belong to a container, or be reused).
        return {
          severity: ErrorSeverity.ABORT,
          cause: 'The running memindex worker accepted the shutdown request but was still serving after 10 seconds.',
          remediation: 'Run `npx memindex stop`, verify it exits, then run `npx memindex install` again.',
        };
      }
      // The PID was verified as ours (PID file plus start token) at the
      // deadline, so naming it cannot point the user at an unrelated process.
      const killCommand = process.platform === 'win32' ? `taskkill /PID ${blocker.pid} /F` : `kill ${blocker.pid}`;
      return {
        severity: ErrorSeverity.ABORT,
        cause: `The memindex worker (PID ${blocker.pid}) did not stop within 10 seconds.`,
        remediation: `Run \`npx memindex stop\`, or end PID ${blocker.pid} (\`${killCommand}\`), then run \`npx memindex install\` again.`,
      };
    }
  }
}

/** Evidence sources for the installer's worker stop, injectable so tests never touch a real worker. */
export interface WorkerStopDeps {
  stopWorker?: typeof shutdownWorkerAndWait;
  /** The live, verified PID-file owner, or null. */
  readOwnedWorker?: () => PidInfo | null;
  /** How long to wait for the spawn lock; defaults to the lock's staleness window. */
  spawnLockWaitMs?: number;
}

/**
 * How long the installer waits for the spawn lock: a launcher normally holds
 * it for seconds, and any lock not refreshed within the staleness window can
 * be broken, so waiting that long gets it from a stuck or crashed holder too.
 */
const INSTALL_SPAWN_LOCK_WAIT_MS = SPAWN_LOCK_STALE_MS + 5_000;

/**
 * Stop the running worker, then overwrite the plugin files, holding the spawn
 * lock from before the stop until the overwrite is done. Without it a hook or
 * the MCP server could lazily start a worker from half-copied files the moment
 * the old one exited; the stop then found the port taken again. Exported for
 * tests.
 */
export async function overwriteWithWorkerStopped(
  port: number | string,
  summary: InstallSummary,
  overwrite: () => Promise<void>,
  deps: WorkerStopDeps = {},
): Promise<void> {
  let releaseSpawnLock = await holdSpawnLock(0);
  if (!releaseSpawnLock) {
    log.info('Waiting for another memindex launcher to finish starting the worker…');
    releaseSpawnLock = await holdSpawnLock(deps.spawnLockWaitMs ?? INSTALL_SPAWN_LOCK_WAIT_MS);
  }
  if (!releaseSpawnLock) {
    // Only a holder that keeps refreshing the lock (another install running
    // now) gets here. Aborting is not an option here, so overwrite
    // and say how to recover if a worker started from the half-copied files.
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

/** The verified PID-file owner on `port`, or null; never throws. */
function readOwnedWorkerOnPort(port: number | string, readOwnedWorker: () => PidInfo | null): PidInfo | null {
  try {
    const owner = readOwnedWorker();
    return owner && (!owner.port || Number(owner.port) === Number(port)) ? owner : null;
  } catch {
    return null;
  }
}

/** Exported for tests. */
export async function requireWorkerStopped(
  port: number | string,
  phase: 'pre-overwrite' | 'provider-cutover',
  summary: InstallSummary,
  deps: WorkerStopDeps = {},
): Promise<void> {
  const stopWorker = deps.stopWorker ?? shutdownWorkerAndWait;
  // MEMINDEX_WORKER_AUTOSTART=false: the worker is managed externally
  // (#2828). memindex never stops, kills or recycles it, and its manager
  // would restart it the moment it exited, so leave it running and say once
  // how to load the new version.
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

  const spinner = isInteractive ? p.spinner() : null;
  const action = phase === 'pre-overwrite'
    ? 'Stopping running worker (so we can overwrite cleanly)…'
    : 'Confirming the old worker is stopped before provider cutover…';
  spinner?.start(action);

  try {
    const result = await stopWorker(port, 10000);
    if (!result.stopped) {
      const failure = workerShutdownFailure(result.blocker, port);
      if (failure.severity === ErrorSeverity.ABORT) {
        spinner?.error('Running worker did not stop; refusing to overwrite its live configuration.');
      }
      // ABORT throws; WARN_CONTINUE records the warning for the end-of-install summary.
      installerError(failure.severity, {
        component: 'worker-shutdown',
        phase,
        cause: new Error(failure.cause),
        remediation: failure.remediation,
      }, summary);
    }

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
    // The stop itself failed, so decide from the ownership record alone: a
    // live, verified worker on this port must not have its files overwritten;
    // with none, nothing shows a memindex worker holds the port, and the
    // install must still reach the provider step.
    const owner = readOwnedWorkerOnPort(port, deps.readOwnedWorker ?? readOwnedWorkerPidInfo);
    if (owner) {
      const failure = workerShutdownFailure({ kind: 'worker-still-running', pid: owner.pid }, port);
      // ABORT: throws.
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

function holdsKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsKey);
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Whether a personal Gemini or OpenRouter setup holds a key the worker can use.
 * The worker reads the single key and the rotation pool (which may hold every
 * key, with the single key left empty) from settings.json, the environment and
 * ~/.memindex/.env, so each of those counts. Read for validation only: an
 * exported or .env key is never copied to disk.
 */
function hasPersonalProviderKey(provider: 'gemini' | 'openrouter', persisted: Record<string, unknown>): boolean {
  const vendor = provider === 'gemini' ? 'GEMINI' : 'OPENROUTER';
  const credentials = loadMemIndexEnv() as Record<string, string | undefined>;
  return [`${vendor}_API_KEY`, `${vendor}_API_KEYS`].some(name =>
    holdsKey(persisted[`MEMINDEX_${name}`])
    || holdsKey(process.env[`MEMINDEX_${name}`])
    || holdsKey(credentials[name]),
  );
}

/** Exported for the non-interactive contract tests; not part of the CLI surface. */
export function validateNonInteractiveProvider(
  options: InstallOptions,
  summary: InstallSummary,
): void {
  if (isInteractive) return;

  if (!options.provider) {
    // No `--provider` on a non-TTY run. Aborting here taught agents to re-run
    // with `--provider claude`, which reached the same place with more friction,
    // so the missing flag now resolves instead of failing.
    //
    // A persisted provider wins: `npx memindex update` calls this path with no
    // options, and defaulting an existing setup to claude would run
    // useSubscriptionAuth() and wipe cloud sync. A persisted personal
    // provider still needs a non-empty key, or the install would report success
    // with a worker that cannot talk to its provider. A setup that points at
    // upstream's hosted memory service is not kept: the worker will not use it,
    // so the install says so and asks for a provider instead of reporting
    // success over a worker that cannot compress anything.
    const persisted = readPersistedInstallerSettings();
    const persistedProvider = persisted.MEMINDEX_PROVIDER;
    // What the worker would actually use: an exported value wins over the file.
    const inEffect = (name: string) => process.env[name] ?? persisted[name];
    if (persistedProvider === 'openrouter' && hasRetiredHostedSettings({
      MEMINDEX_OPENROUTER_BASE_URL: inEffect('MEMINDEX_OPENROUTER_BASE_URL'),
      MEMINDEX_OPENROUTER_API_KEY: inEffect('MEMINDEX_OPENROUTER_API_KEY'),
    })) {
      installerError(ErrorSeverity.ABORT, {
        component: 'provider-credentials',
        phase: 'non-interactive-validation',
        cause: new Error('The saved openrouter provider points at a hosted memory service that MemIndex does not use.'),
        remediation: RETIRED_HOSTED_NOTICE,
      }, summary);
    }
    if (
      persistedProvider === 'claude' || persistedProvider === 'codex' || persistedProvider === 'gemini'
      || persistedProvider === 'openrouter' || persistedProvider === 'openai-compatible'
    ) {
      // Codex, like claude, authenticates through a local login rather than a
      // saved key, and openai-compatible may point at a local server that takes
      // no key at all, so there is nothing to validate before keeping them.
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

  if (options.provider === 'host') return;
  if (options.provider !== 'gemini' && options.provider !== 'openrouter') return;
  const keyName = options.provider === 'gemini'
    ? 'MEMINDEX_GEMINI_API_KEY'
    : 'MEMINDEX_OPENROUTER_API_KEY';
  const key = String(getSetting(keyName as keyof SettingsDefaults) ?? '').trim();
  const keyIsRetired = options.provider === 'openrouter'
    && hasRetiredHostedSettings({
      MEMINDEX_OPENROUTER_BASE_URL: getSetting('MEMINDEX_OPENROUTER_BASE_URL'),
      MEMINDEX_OPENROUTER_API_KEY: key,
    });
  if (!key || keyIsRetired) {
    installerError(ErrorSeverity.ABORT, {
      component: 'provider-credentials',
      phase: 'non-interactive-validation',
      cause: new Error(`${options.provider} requires a preconfigured personal API key when stdin is not interactive.`),
      remediation: keyIsRetired
        ? RETIRED_HOSTED_NOTICE
        : `Save ${keyName} first, or run the installer in an interactive terminal so it can ask securely.`,
    }, summary);
  }
}

/**
 * Run `memindex import` with the plugin just installed, so the import goes
 * through the worker started a moment ago. Output goes straight to the screen.
 */
function runImportFromInstaller(version: string): boolean {
  const bunPath = getBunPath();
  const marketplaceScriptPath = join(marketplaceDirectory(), 'plugin', 'scripts', 'worker-service.cjs');
  const scriptPath = existsSync(marketplaceScriptPath)
    ? marketplaceScriptPath
    : join(pluginCacheDirectory(version), 'scripts', 'worker-service.cjs');
  if (!bunPath || !existsSync(scriptPath)) return false;
  const result = spawnSync(bunPath, [scriptPath, 'import'], {
    stdio: 'inherit',
    cwd: dirname(dirname(scriptPath)),
    env: sanitizeEnv(process.env),
    windowsHide: true,
  });
  return result.status === 0;
}

export async function runInstallCommand(options: InstallOptions = {}): Promise<void> {
  const summary = createInstallSummary();
  try {
    await runInstallCommandInner(options, summary);
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    if (err instanceof InstallAbortError) {
      // err.category.id is OUR taxonomy id (error-taxonomy.ts), never a message.
      await captureCliEvent('install_failed', {
        error_category: err.category.id,
        interactive: isInteractive,
        install_method: detectInstallMethod(),
        claude_code_version: detectClaudeCodeVersion(),
      }, { person: true });
      // Flush whatever warnings accrued before the abort, then print the
      // remediation headline and exit non-zero. ABORT must never reach the
      // "Installation Complete" path.
      flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.error(`  ${line}`)));
      const headline = `Installation Aborted: ${err.category.id}`;
      if (isInteractive) {
        p.log.error(headline);
        p.log.error(err.remediation);
        p.outro(styleText('red', 'memindex installation aborted.'));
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

async function runInstallCommandInner(options: InstallOptions, summary: InstallSummary): Promise<void> {
  // Explicit host/runtime incompatibility must refuse before provider getters,
  // runtime settings persistence, or server API-key bootstrap.
  if (options.ide && options.runtime !== undefined) {
    const requested = normalizeRuntimeFlag(options.runtime);
    if (requested !== null) requireSupportedRuntime([canonicalIntegrationId(options.ide)], requested);
  }

  const installStartedAt = Date.now();
  const version = readPluginVersion();
  validateNonInteractiveProvider(options, summary);
  // Captured by the runtime-setup task below; reported on install_completed
  // so funnel dropoff can be sliced by toolchain versions.
  let installedBunVersion: string | undefined;
  let installedUvVersion: string | undefined;

  if (isInteractive) {
    await playBanner();
    p.intro(styleText(['bgCyan', 'black'], ' memindex install '));
  } else {
    console.log('memindex install');
  }
  const marketplaceDir = marketplaceDirectory();
  const alreadyInstalled = existsSync(join(marketplaceDir, 'plugin', '.claude-plugin', 'plugin.json'));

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

  // All memindex hooks run via `"shell": "bash"`; on Windows, Claude Code
  // resolves that through Git for Windows with no WSL fallback. Surfacing it
  // here — rather than letting the first hook throw an unbranded error — is
  // a warning, not a hard stop: the operator may install Git for Windows
  // after this run and hooks will start working without a reinstall.
  if (IS_WINDOWS) {
    const gitBash = checkWindowsGitBash();
    if (!gitBash.ok) {
      log.warn(gitBash.detail);
    }
  }

  if (alreadyInstalled) {
    if (process.stdin.isTTY) {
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

  let selectedIDEs: string[];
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
  } else if (process.stdin.isTTY) {
    selectedIDEs = await promptForIDESelection();
  } else {
    selectedIDEs = ['claude-code'];
  }

  const selectedRuntime = await promptRuntime(options, selectedIDEs);

  let workerStartResult: WorkerStartResult = 'dead';
  // Claude Code consumes the marketplace plugin system directly, so any selection
  // (claude-code or otherwise) needs the marketplace + plugin registration steps.
  // The only time we'd skip is a hypothetical no-IDE install, which the prompt above
  // doesn't allow today.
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
          // Installs run with lifecycle scripts suppressed, so tree-sitter-cli's
          // own download never ran (#2910). This runs before the provider
          // step, so a failure only warns and a stalled download is cut off at
          // TREE_SITTER_INSTALL_BUDGET_MS; `npx memindex repair` retries it
          // with the full dependency timeout.
          const stopTreeSitterHeartbeat = startHeartbeat(message, 'Checking the tree-sitter CLI…');
          try {
            await provisionTreeSitterCli(cacheDir, ErrorSeverity.WARN_CONTINUE, summary, TREE_SITTER_INSTALL_BUDGET_MS);
          } finally {
            stopTreeSitterHeartbeat();
          }
          writeInstallMarker(join(marketplaceDirectory(), 'plugin'), version, bunVersion, uvVersion);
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
          // runNpmInstallInMarketplace throws InstallAbortError on a real
          // failure (non-ERESOLVE, or ERESOLVE that --legacy-peer-deps could
          // not fix). We deliberately do NOT swallow it here — the top-level
          // handler turns it into "Installation Aborted" + exit 1.
          const stopHeartbeat = startHeartbeat(message, 'Running npm install…');
          try {
            await runNpmInstallInMarketplace(summary);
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

  const failedIDEs = await setupIDEs(selectedIDEs, summary, options.dshProfile);

  // Optionally disable Claude Code's built-in auto-memory (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1)
  // when the user explicitly opts in, either through the interactive prompt or
  // via --disable-auto-memory. memindex's hook-based memory is the intended
  // source of cross-session context, but we no longer mutate settings.json silently.
  // Four-state so the summary can distinguish "wrote", "already set", "left enabled",
  // and "failed". A boolean would conflate the error path with a deliberate no-op.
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
      // Don't fail the install over this — WARN_CONTINUE via the central handler.
      autoMemoryStatus = 'failed';
      const err = error instanceof Error ? error : new Error(String(error));
      // [ANTI-PATTERN IGNORED]: recorded via installerError(WARN_CONTINUE) and flushed after the spinners; a direct console call would be clobbered by the clack UI.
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

  const selectedProvider = await promptProvider(options);
  const cloudSyncConfigured = [
    getSetting('MEMINDEX_CLOUD_SYNC_TOKEN'),
    getSetting('MEMINDEX_CLOUD_SYNC_USER_ID'),
    getSetting('MEMINDEX_CLOUD_SYNC_HUB_URL'),
  ].every((value) => typeof value === 'string' && value.trim().length > 0);
  if (selectedProvider === 'claude') {
    await promptClaudeModel(options);
  }

  // The server runtime is brought up via its own stack (Docker pg+redis +
  // `memindex server start`), NOT the worker-service spawner. Skip the
  // worker-only autostart entirely so the server runtime never invokes the
  // worker path (#2543).
  const autoStartSkipped = !isInteractive || options.noAutoStart || selectedRuntime === 'server';

  await runTasks([
    {
      title: selectedRuntime === 'server' ? 'Starting server daemon' : 'Starting worker daemon',
      task: async (message) => {
        if (selectedRuntime === 'server') {
          return `Server runtime selected — start it with ${styleText('bold', 'npx memindex server start')} ${styleText('dim', '(or via Docker compose)')}`;
        }
        if (autoStartSkipped) {
          return isInteractive
            ? `Skipped (--no-auto-start)`
            : `Skipped (non-TTY)`;
        }
        const port = Number(getSetting('MEMINDEX_WORKER_PORT'));
        const marketplaceScriptPath = join(marketplaceDirectory(), 'plugin', 'scripts', 'worker-service.cjs');
        const cacheScriptPath = join(pluginCacheDirectory(version), 'scripts', 'worker-service.cjs');
        const scriptPath = existsSync(marketplaceScriptPath) ? marketplaceScriptPath : cacheScriptPath;
        // selectedRuntime is narrowed to 'worker' here: the server case
        // returned above and never reaches the worker-service spawner.
        message(`Spawning worker on port ${port}...`);
        // Stop any worker that came up during install with the previous
        // provider so the RAM queue cannot mix old/new settings. Runtime
        // POST /api/settings still must not recycle a healthy worker.
        await requireWorkerStopped(port, 'provider-cutover', summary);
        workerStartResult = await ensureWorkerStarted(port, scriptPath);
        switch (workerStartResult) {
          case 'ready':
            return `Worker ready at http://localhost:${port} ${styleText('green', 'OK')}`;
          case 'warming':
            return `Worker starting on port ${port} — finishing in background ${styleText('yellow', '⏳')}`;
          case 'dead':
            return `Worker did not start — try \`npx memindex start\` manually ${styleText('yellow', '!')}`;
        }
      },
    },
  ]);

  // "Installation Complete" only when no ABORT fired (we'd have thrown) AND no
  // IDE failed. Any failed IDE => "Installation Partial". Reads summary.failedIDEs
  // (which captures failures that happen AFTER bufferConsole returns), not a
  // stale local count.
  const hasFailures = summary.failedIDEs.length > 0;
  const installStatus = hasFailures ? 'Installation Partial' : 'Installation Complete';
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

  if (isInteractive) {
    p.note(summaryLines.join('\n'), installStatus);
  } else {
    console.log(`\n  ${installStatus}`);
    summaryLines.forEach(l => console.log(`  ${l}`));
  }

  // Flush all WARN_CONTINUE / FAIL_LOUD_PER_IDE warnings + remediation AFTER the
  // spinners and summary note (a live print would be clobbered by clack).
  flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.log(`  ${line}`)));

  const workerHost = getSetting('MEMINDEX_WORKER_HOST');
  const workerUrlHost = formatHostForUrl(workerHost);
  const workerPort = getSetting('MEMINDEX_WORKER_PORT');

  let actualPort: number | string = workerPort;
  let workerReady = false;
  // Don't poll the worker or imply it's "still starting" when autostart was
  // intentionally skipped (--no-auto-start, or non-interactive default). The
  // user knows they have to start it themselves; lying about a starting worker
  // is misleading.
  if (!autoStartSkipped) {
    const healthSpinner = isInteractive ? p.spinner() : null;
    healthSpinner?.start(`Verifying worker on port ${workerPort}…`);
    try {
      const healthResponse = await fetch(`http://${workerUrlHost}:${workerPort}/api/health`, {
        signal: AbortSignal.timeout(3000),
      });
      if (healthResponse.ok) {
        workerReady = true;
        try {
          const body = await healthResponse.json() as { port?: number | string };
          if (body && (typeof body.port === 'number' || typeof body.port === 'string')) {
            actualPort = body.port;
          }
        } catch {
          // Health endpoint returned non-JSON — keep using the requested port.
        }
      }
      healthSpinner?.stop(
        workerReady
          ? `Worker ready at http://localhost:${actualPort}`
          : `Worker reachable but not ready on port ${workerPort}`,
      );
    } catch {
      healthSpinner?.stop(`Worker not yet responding on port ${workerPort} (still starting)`);
    }

    // Cloud-sync settings were present when the worker booted, so
    // one cheap read of /api/sync/status confirms sync is really configured.
    // Purely informational and fail-soft — a warming worker legitimately
    // can't answer yet, and the state is always visible via the cloud-sync skill.
    if (cloudSyncConfigured && workerReady) {
      try {
        const syncResponse = await fetch(`http://${workerUrlHost}:${actualPort}/api/sync/status`, {
          signal: AbortSignal.timeout(3000),
        });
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

  if (selectedRuntime === 'worker') {
    await offerExistingMemoryImport({
      oldDataDir: defaultOldPluginDataDir(),
      memindexDataDir: dirname(USER_SETTINGS_PATH),
      interactive: isInteractive,
      confirm: async (message) => {
        const answer = await p.confirm({ message, initialValue: true });
        return p.isCancel(answer) ? false : answer;
      },
      runImport: () => runImportFromInstaller(version),
      say: (message) => log.info(message),
    });
  }

  const finalWorkerState = workerStartResult as WorkerStartResult;
  const workerAlive = finalWorkerState !== 'dead' || workerReady;
  const runtimeLabel = selectedRuntime === 'server' ? 'Server' : 'Worker';
  const runtimeStartCommand = selectedRuntime === 'server' ? 'npx memindex server start' : 'npx memindex start';
  const workerBaseUrl = `http://${workerUrlHost}:${actualPort}`;
  const configuredWorkerBaseUrl = `http://${workerUrlHost}:${workerPort}`;
  const workerHeadline = autoStartSkipped
    ? `${styleText('yellow', '!')} ${runtimeLabel} autostart skipped — start it manually with ${styleText('bold', runtimeStartCommand)}`
    : workerReady || finalWorkerState === 'ready'
      ? `${styleText('green', '✓')} ${runtimeLabel} running at ${styleText('underline', workerBaseUrl)}`
      : `${styleText('yellow', '⏳')} ${runtimeLabel} starting at ${styleText('underline', workerBaseUrl)} — give it ~30s, then refresh`;
  const nextStepsHeadline = autoStartSkipped || workerAlive
    ? workerHeadline
    : `${styleText('yellow', '!')} Worker not yet ready on port ${styleText('cyan', String(workerPort))} -- still starting up; check ${styleText('bold', 'memindex status')} later, or start manually: ${styleText('bold', 'npx memindex start')}`;
  const firstSuccessOpener = autoStartSkipped
    ? `once the worker is running, keep ${styleText('underline', configuredWorkerBaseUrl)} open in a browser`
    : workerAlive
      ? 'keep that URL open in a browser'
      : `keep ${styleText('underline', configuredWorkerBaseUrl)} open in a browser`;
  // Last screen of the funnel: it should read as an invitation to start, not a
  // manual. Everything here has to earn its line.
  //
  // Cut deliberately: the WELCOME_HINT_ENABLED env var (opting out of a hint
  // they have not seen yet), the uninstall warning (uninstall trivia on the
  // install screen), and the A/B "two paths" framing that dressed up "just
  // start working" as a decision the user has to make.
  const hostingLines = hostingOfferLines(getSetting('MEMINDEX_HOSTING_OFFER'));
  const hostingOfferNote = hostingLines.length > 0 ? ['', ...hostingLines] : [];
  const nextSteps = [
    nextStepsHeadline,
    ``,
    `${styleText('bold', 'Start working.')} Memory builds passively from your first prompt — observations stream in as Claude reads, edits, and runs commands.`,
    `To watch them live, ${firstSuccessOpener}.`,
    ``,
    `Memory injection starts on your second session in a project.`,
    cloudSyncConfigured
      ? 'Memory syncs to the sync hub you configured.'
      : `Your memory stays in ${styleText('cyan', '~/.memindex')} on this machine. Only the AI provider you chose sees your observations, to compress them (telemetry is separate, and off unless you say yes: npx memindex telemetry).`,
    ...hostingOfferNote,
    ``,
    `${styleText('dim', `Optional: ${'/learn-codebase'} ingests a whole repo up front (~5 min)   ·   How it works: /how-it-works`)}`,
  ];

  if (isInteractive) {
    p.note(nextSteps.join('\n'), 'Next Steps');
    // Deliberately the last interaction of the flow: consent is asked after
    // the product is installed and working, never as a gate in front of it.
    await promptTelemetryOptIn();
    if (failedIDEs.length > 0) {
      p.outro(styleText('yellow', 'memindex installed with some IDE setup failures.'));
    } else {
      p.outro(styleText('green', 'memindex installed successfully!'));
    }
  } else {
    console.log('\n  Next Steps');
    nextSteps.forEach(l => console.log(`  ${l}`));
    if (failedIDEs.length > 0) {
      console.log('\nmemindex installed with some IDE setup failures.');
      process.exitCode = 1;
    } else {
      console.log('\nmemindex installed successfully!');
    }
  }

  // After promptTelemetryOptIn so a just-made consent choice is honored.
  // ide/provider/runtime_mode/install_method are installer enums, the
  // *_version values are tool version strings — never user data.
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
        // Repair must regenerate the cache if it was wiped (e.g. user ran
        // `rm -rf ~/.claude/plugins/cache`). Without this, bun install would
        // fail immediately with no package.json to install against.
        if (!existsSync(join(cacheDir, 'package.json'))) {
          message('Cache missing — repopulating from npm package…');
          await copyPluginToCache(version);
        }
        message('Reinstalling plugin dependencies…');
        const { bunPath } = bun;
        await installPluginDependencies(cacheDir, bunPath);
        message('Provisioning the tree-sitter CLI…');
        await provisionTreeSitterCli(cacheDir, ErrorSeverity.ABORT, summary);
        writeInstallMarker(cacheDir, version, bunVersion, uvVersion);
        return `Runtime ready (Bun ${bunVersion}, uv ${uvVersion}) ${styleText('green', 'OK')}`;
      },
    },
    {
      title: 'Repairing marketplace runtime',
      task: async (message) => {
        message('Repopulating marketplace root from npm package…');
        copyPluginToMarketplace();
        message('Reinstalling marketplace dependencies…');
        const stopHeartbeat = startHeartbeat(message, 'Running npm install…');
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
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    if (err instanceof InstallAbortError) {
      flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.error(`  ${line}`)));
      const headline = `Repair Aborted: ${err.category.id}`;
      if (isInteractive) {
        p.log.error(headline);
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
