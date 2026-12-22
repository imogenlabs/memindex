import { execFileSync } from 'child_process';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, join } from 'path';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { paths, USER_SETTINGS_PATH } from '../../shared/paths.js';
import { getCredential } from '../../shared/EnvManager.js';
import { buildKeyPool } from '../../shared/api-key-pool.js';
import { resolveOpenAICompatPreset } from '../../shared/openai-compat-presets.js';
import { isLocalEndpointUrl } from '../../shared/local-endpoint-url.js';
import { hasClaudeCredentials } from '../../shared/claude-fallback-readiness.js';
import { readStaleMarker } from '../../shared/oauth-token.js';
import { isObserverEnabled } from '../../shared/note-writer-switches.js';
import { normalizeRuntimeFlag } from './server-runtime-setup.js';
import { WORKER_STARTER_FILE } from '../../services/integrations/WorkerAutorestart.js';
import { resolveSystemdUserUnitPath } from '../../services/integrations/MuseAgentInstaller.js';
import { findClaudeExecutable, stopClaudeProbes } from '../../shared/find-claude-executable.js';
import { isObserverUnhealthy, readObserverHealth, type ObserverHealthState } from '../../shared/observer-health.js';
import type { DependencyStatus } from '../../shared/dependency-health.js';
import { hasCodexChatGptLogin } from '../../services/worker/CodexAppServerClient.js';
import { GROK_BOT_STANDING_INSTRUCTION, inspectGrokBot } from '../../services/integrations/GrokBotInstaller.js';
import { DEFAULT_CONFIG_PATH, expandHomePath } from '../../services/transcripts/config.js';
import { readJsonFileWithBom } from '../../shared/atomic-json.js';
import { detectInstalledIDEs } from './ide-detection.js';
import { detectSetUpIntegrations } from '../install/set-up-integrations.js';
import type { CheckResult } from './doctor.js';

const PROVIDERS = ['claude', 'gemini', 'openrouter', 'codex', 'openai-compatible'] as const;
type Provider = typeof PROVIDERS[number];

export interface NoteWriterFacts {
  configured: string;
  quotaFallback: string;
  claude: { hasCredentials: boolean; staleLoginReason?: string; cliProblem?: string };
  gemini: { hasKey: boolean };
  openrouter: { hasKey: boolean };
  openaiCompatible: { label: string; hasUrl: boolean; hasModel: boolean; needsKey: boolean; hasKey: boolean };
  codex: { found: boolean; path: string; hasChatGptLogin: boolean };
  lastFailure: Pick<ObserverHealthState, 'lastErrorMessage' | 'lastErrorAction' | 'lastErrorProvider' | 'consecutiveFailures'> | null;
  /** No tool on this machine records chats, so there is nothing for a note writer to turn into notes. */
  nothingRecorded?: boolean;
}

const NAME = 'Note writer';

function fallsBackToClaude(reason: string, claude: NoteWriterFacts['claude']): { problem?: string; note: string } {
  const claudeProblem = claudeProblemOf(claude);
  return claudeProblem
    ? { problem: `${reason}, so MemIndex would use Claude, which cannot work either: ${claudeProblem}`, note: '' }
    : { note: `${reason}, so MemIndex uses Claude instead` };
}

function claudeProblemOf(claude: NoteWriterFacts['claude']): string | undefined {
  if (claude.staleLoginReason) {
    return `${claude.staleLoginReason}. Run /login in Claude Code to sign in again, or put a long-lived token from \`claude setup-token\` in ~/.memindex/.env as CLAUDE_CODE_OAUTH_TOKEN`;
  }
  if (!claude.hasCredentials) {
    const signIn = 'no Claude login or API key was found. Run /login in Claude Code, or set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) in ~/.memindex/.env';
    return claude.cliProblem ? `${signIn}. Also, ${claude.cliProblem}` : signIn;
  }
  if (claude.cliProblem) return claude.cliProblem;
  return undefined;
}

function codexProblemOf(codex: NoteWriterFacts['codex']): string | undefined {
  if (!codex.found) return `the Codex CLI was not found (looked for "${codex.path}"). Install it and run \`codex login\`, or set MEMINDEX_CODEX_PATH`;
  if (!codex.hasChatGptLogin) return 'no usable ChatGPT sign-in was found for Codex. Run `codex login` as the same user that runs MemIndex; an API key alone cannot use your ChatGPT subscription';
  return undefined;
}

export function judgeQuotaFallback(facts: NoteWriterFacts): CheckResult | null {
  if (facts.quotaFallback !== 'codex' || facts.configured === 'codex') return null;
  const problem = codexProblemOf(facts.codex);
  return {
    name: 'Quota fallback',
    status: problem ? 'warn' : 'ok',
    required: false,
    detail: problem ? `Codex cannot take over when the note writer reaches its limit: ${problem}` : 'Codex is ready to use the existing ChatGPT sign-in when the note writer reaches its limit',
  };
}

export function judgeNoteWriter(facts: NoteWriterFacts): CheckResult {
  if (facts.nothingRecorded) {
    return { name: NAME, status: 'ok', required: false, detail: 'not needed: no tool on this machine records chats. A Grok Bot saves notes itself with the save_memory tool, which needs no AI provider' };
  }
  const named = (PROVIDERS as readonly string[]).includes(facts.configured) ? facts.configured as Provider : null;
  if (named === null) {
    return {
      name: NAME,
      status: 'fail',
      required: true,
      detail: `MEMINDEX_PROVIDER is "${facts.configured}", which is not a note writer. Use one of: ${PROVIDERS.join(', ')}`,
    };
  }

  let problem: string | undefined;
  let note = '';
  let using: Provider = named;

  switch (named) {
    case 'claude':
      problem = claudeProblemOf(facts.claude);
      break;
    case 'gemini':
      if (!facts.gemini.hasKey) {
        using = 'claude';
        ({ problem, note } = fallsBackToClaude('Gemini is selected but has no API key (set MEMINDEX_GEMINI_API_KEY)', facts.claude));
      }
      break;
    case 'openrouter':
      if (!facts.openrouter.hasKey) {
        using = 'claude';
        ({ problem, note } = fallsBackToClaude('OpenRouter is selected but has no API key (set MEMINDEX_OPENROUTER_API_KEY)', facts.claude));
      }
      break;
    case 'openai-compatible': {
      const gateway = facts.openaiCompatible;
      if (!gateway.hasUrl || !gateway.hasModel || (gateway.needsKey && !gateway.hasKey)) {
        using = 'claude';
        const missing = !gateway.hasUrl
          ? 'has no base URL (set MEMINDEX_OPENAI_COMPAT_PRESET or MEMINDEX_OPENAI_COMPAT_BASE_URL)'
          : !gateway.hasModel
            ? 'has no model (set MEMINDEX_OPENAI_COMPAT_MODEL)'
            : 'has no API key (set MEMINDEX_OPENAI_COMPAT_API_KEY)';
        ({ problem, note } = fallsBackToClaude(`The OpenAI-compatible writer (${gateway.label}) ${missing}`, facts.claude));
      }
      break;
    }
    case 'codex':
      problem = codexProblemOf(facts.codex);
      break;
  }

  if (problem) {
    return { name: NAME, status: 'fail', required: true, detail: `cannot write notes: ${problem}` };
  }

  const failure = facts.lastFailure;
  if (failure && failure.lastErrorMessage && (failure.lastErrorProvider === null || failure.lastErrorProvider === using)) {
    const action = failure.lastErrorAction ? ` — ${failure.lastErrorAction}` : '';
    const times = failure.consecutiveFailures === 1 ? 'once' : `${failure.consecutiveFailures} times in a row`;
    return {
      name: NAME,
      status: 'fail',
      required: true,
      detail: `${using} is set up, but it failed ${times} and notes are not being saved: ${failure.lastErrorMessage}${action}`,
    };
  }

  return { name: NAME, status: 'ok', required: false, detail: `${using}${note ? ` (${note})` : ''}` };
}

/**
 * The one warning setup and `status` print when chats are recorded but nothing turns them into notes,
 * or null when notes are being written, are paused on purpose, or are written by a server.
 */
export function noteWriterWarning(facts: NoteWriterFacts): string | null {
  const check = judgeNoteWriter(facts);
  if (check.status !== 'fail') return null;
  const reason = check.detail.replace(/^cannot write notes: /, '').replace(/\.$/, '');
  return `Chats are recorded, but no notes are being written from them: ${reason}. Then check it with: npx memindex doctor`;
}

/** The doctor line for a Grok Bot whose chats MemIndex cannot read; null when every agent can be recorded. */
export function judgeGrokBot(found: { watchable: number; unrecordable: number }): CheckResult | null {
  if (found.unrecordable === 0) return null;
  const scope = found.watchable === 0
    ? 'Chats on this Grok Bot cannot be recorded on this machine: it keeps them in a store MemIndex cannot read'
    : `${found.unrecordable} Grok Bot agent(s) keep chats in a store MemIndex cannot read, so those chats cannot be recorded on this machine`;
  return {
    name: 'Grok Bot',
    status: 'warn',
    required: false,
    detail: `${scope}. The bot can still search memory and save notes with the save_memory tool. Give it this standing instruction: "${GROK_BOT_STANDING_INSTRUCTION}"`,
  };
}

export interface RecordingFacts {
  grokBot: { watchable: number; unrecordable: number };
  otherToolsSetUp: number;
  otherToolsInstalled: number;
  otherWatches: number;
}

/**
 * True only when Grok Bot is all there is: its chats cannot be recorded, none of its agents can be,
 * and no other tool is set up, installed or watched here. Any doubt keeps the note writer check on.
 */
export function nothingRecordsChats(facts: RecordingFacts): boolean {
  return facts.grokBot.unrecordable > 0 && facts.grokBot.watchable === 0
    && facts.otherToolsSetUp === 0 && facts.otherToolsInstalled === 0 && facts.otherWatches === 0;
}

function gatherNothingRecordsChats(): boolean {
  try {
    const configPath = expandHomePath(DEFAULT_CONFIG_PATH);
    const config = existsSync(configPath) ? readJsonFileWithBom<{ watches?: { name?: string }[] }>(configPath) : {};
    return nothingRecordsChats({
      grokBot: inspectGrokBot(),
      otherToolsSetUp: detectSetUpIntegrations().length,
      otherToolsInstalled: detectInstalledIDEs().filter((ide) => ide.id !== 'grok-bot' && ide.detected).length,
      otherWatches: (config.watches ?? []).filter((watch) => watch.name !== 'grok-bot').length,
    });
  } catch {
    return false;
  }
}

const NOTE_WRITER_CHECK_LIMIT_MS = 5_000;

/**
 * `configurationOnly` leaves out past failures: setup may just have fixed what caused them.
 * A check that does not finish in time says nothing, so a stuck Claude command cannot hold up setup or `status`.
 */
export async function checkNoteWriter(options: { configurationOnly?: boolean; limitMs?: number } = {}): Promise<string | null> {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  if (!isObserverEnabled(settings) || normalizeRuntimeFlag(settings.MEMINDEX_RUNTIME) === 'server') return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), options.limitMs ?? NOTE_WRITER_CHECK_LIMIT_MS); });
  try {
    const facts = await Promise.race([gatherNoteWriterFacts(), expired]);
    if (facts === null) {
      stopClaudeProbes();
      return null;
    }
    return noteWriterWarning(options.configurationOnly ? { ...facts, lastFailure: null } : facts);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Setup's start script and systemd unit give the worker this file, so this command does not have its variables.
 * Nothing else loads it: without one of the two, a token in it never reaches the worker.
 */
function workerEnvFileHasClaudeToken(): boolean {
  if (!existsSync(join(paths.dataDir(), WORKER_STARTER_FILE)) && !existsSync(resolveSystemdUserUnitPath())) return false;
  try {
    return /^[ \t]*(?:export[ \t]+)?CLAUDE_CODE_OAUTH_TOKEN=["']?[^\s"'#]/m.test(readFileSync(join(homedir(), '.memindex', 'worker.env'), 'utf-8'));
  } catch {
    return false;
  }
}

async function claudeCliProblem(): Promise<string | undefined> {
  if (!existsSync(USER_SETTINGS_PATH)) return undefined;
  try {
    await findClaudeExecutable('SDK');
    return undefined;
  } catch {
    return 'the Claude Code command was not found or cannot be launched. Install it, update it with `claude update`, or set CLAUDE_CODE_PATH';
  }
}

function onPath(command: string): boolean {
  if (isAbsolute(command)) {
    try {
      accessSync(command, constants.X_OK);
      return statSync(command).isFile();
    } catch {
      return false;
    }
  }
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [command], { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export async function gatherNoteWriterFacts(): Promise<NoteWriterFacts> {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  const configured = String(settings.MEMINDEX_PROVIDER || 'claude').trim();
  const quotaFallback = String(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER || 'claude').trim();
  const needsCodex = configured === 'codex' || quotaFallback === 'codex';

  const keyed = (primary: string, list: string, credential: string, listCredential: string): boolean =>
    buildKeyPool(primary || getCredential(credential as 'GEMINI_API_KEY') || '', list || getCredential(listCredential as 'GEMINI_API_KEYS') || '').length > 0;

  const preset = resolveOpenAICompatPreset(settings.MEMINDEX_OPENAI_COMPAT_PRESET);
  const baseUrl = (settings.MEMINDEX_OPENAI_COMPAT_BASE_URL ?? '').trim();
  const codexPath = settings.MEMINDEX_CODEX_PATH?.trim() || 'codex';
  const claudeCredentials = hasClaudeCredentials() || workerEnvFileHasClaudeToken();
  const stale = readStaleMarker();
  const cliProblem = configured !== 'codex' ? await claudeCliProblem() : undefined;
  const health = readObserverHealth();

  return {
    configured,
    quotaFallback,
    claude: {
      hasCredentials: claudeCredentials,
      ...(stale ? { staleLoginReason: stale } : {}),
      ...(cliProblem ? { cliProblem } : {}),
    },
    gemini: { hasKey: keyed(settings.MEMINDEX_GEMINI_API_KEY, settings.MEMINDEX_GEMINI_API_KEYS, 'GEMINI_API_KEY', 'GEMINI_API_KEYS') },
    openrouter: { hasKey: keyed(settings.MEMINDEX_OPENROUTER_API_KEY, settings.MEMINDEX_OPENROUTER_API_KEYS, 'OPENROUTER_API_KEY', 'OPENROUTER_API_KEYS') },
    openaiCompatible: {
      label: preset.label,
      hasUrl: Boolean(baseUrl || preset.baseUrl),
      hasModel: Boolean((settings.MEMINDEX_OPENAI_COMPAT_MODEL ?? '').trim() || preset.defaultModel),
      needsKey: baseUrl ? !isLocalEndpointUrl(baseUrl) : preset.requiresApiKey,
      hasKey: keyed(settings.MEMINDEX_OPENAI_COMPAT_API_KEY, settings.MEMINDEX_OPENAI_COMPAT_API_KEYS, 'OPENAI_COMPAT_API_KEY', 'OPENAI_COMPAT_API_KEYS'),
    },
    codex: { found: needsCodex ? onPath(codexPath) : true, path: codexPath, hasChatGptLogin: needsCodex ? hasCodexChatGptLogin() : false },
    nothingRecorded: gatherNothingRecordsChats(),
    lastFailure: isObserverUnhealthy(health)
      ? {
          lastErrorMessage: health.lastErrorMessage,
          lastErrorAction: health.lastErrorAction ?? null,
          lastErrorProvider: health.lastErrorProvider,
          consecutiveFailures: health.consecutiveFailures,
        }
      : null,
  };
}

export interface WorkerDependencyFacts {
  bunVersion: string | null;
  uvVersion: string | null;
  needsUv: boolean;
  treeSitterUsable: boolean | null;
  dataDir: string;
  dataDirWritable: boolean;
  workerReachable: boolean;
  reportedByWorker: DependencyStatus[] | null;
}

export function isWritableDirectory(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function judgeWorkerDependencies(facts: WorkerDependencyFacts): CheckResult {
  const parts: string[] = [];
  const problems: string[] = [];

  if (facts.bunVersion) parts.push(`Bun v${facts.bunVersion.replace(/^v/, '')}`);
  else problems.push('Bun is missing (install: https://bun.sh)');

  if (facts.uvVersion) parts.push(/^uv\b/.test(facts.uvVersion) ? facts.uvVersion : `uv ${facts.uvVersion}`);
  else if (facts.needsUv) problems.push('uv is missing, so search by meaning is off until it is installed');

  if (facts.treeSitterUsable === true) parts.push('tree-sitter CLI');
  else if (facts.treeSitterUsable === false) problems.push('the tree-sitter CLI is missing or unusable (`npx memindex repair`)');

  if (facts.dataDirWritable) parts.push(`data folder ${facts.dataDir} is writable`);
  else problems.push(`the data folder ${facts.dataDir} is missing or not writable`);

  if (facts.reportedByWorker === null) {
    parts.push(facts.workerReachable
      ? 'the worker responded, but its own report is unavailable'
      : 'worker is not running, so its own report is unavailable');
  } else if (facts.reportedByWorker.length === 0) {
    parts.push('the worker reports nothing wrong');
  } else {
    for (const status of facts.reportedByWorker) {
      problems.push(`${status.dependency}: ${status.message}${status.remediation ? ` — ${status.remediation}` : ''}`);
    }
  }

  return {
    name: 'Worker dependencies',
    status: problems.length > 0 ? 'warn' : 'ok',
    required: false,
    detail: [...parts, ...problems.map(problem => `PROBLEM: ${problem}`)].join('; '),
  };
}
