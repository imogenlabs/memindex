import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import type { ActiveSession, ConversationMessage, PendingMessageWithId } from '../worker-types.js';
import { OpenAICompatibleProvider, type ProviderQueryResult } from './OpenAICompatibleProvider.js';
import {
  CODEX_ISOLATION_UNATTESTED_CODE,
  CODEX_MALFORMED_OUTPUT_CODE,
  CODEX_NO_AGENT_MESSAGE_CODE,
  CODEX_SETUP_REQUIRED_CODE,
  type CodexAppServerTurnResult,
} from './CodexAppServerClient.js';
import { CodexAppServerPool, boundedInteger } from './CodexAppServerPool.js';
import { ClassifiedProviderError, CODEX_COOLDOWN_REFUSAL_CODE, isClassified } from './provider-errors.js';
import type { PaidSendBudget } from './paid-send-budget.js';
import { resolveLlmTimeoutMs, withRetry } from './retry.js';
import {
  clearQuotaCooldown,
  getQuotaCooldown,
  isQuotaCooldownActive,
  recordAuthCooldown,
  recordQuotaExhausted,
  type QuotaCooldownState,
} from '../../shared/quota-cooldown.js';
import {
  CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS,
  clearDependencyStatus,
  getDependencyStatus,
  isDependencyStatusInCooldown,
  recordCodexCliSetupRequired,
} from '../../shared/dependency-health.js';
import { OBS_PROMPT_FIELD_MAX_CHARS, type ObservationPromptParts } from '../../sdk/prompts.js';
import { observationMetadata, queuedObservationPrompt, boundObservationPrompt, sameObservationContext } from './codex-observation-batch.js';
import { logger } from '../../utils/logger.js';

interface CodexConfig {
  apiKey: string;
  model: string;
  codexPath: string;
  reasoningEffort: string | null;
  signal?: AbortSignal;
  sessionDbId?: number;
}

type CodexErrorKind = ConstructorParameters<typeof ClassifiedProviderError>[1]['kind'];

export const CODEX_REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

export function isCodexReasoningEffort(value: string): boolean {
  return (CODEX_REASONING_EFFORTS as readonly string[]).includes(value);
}

const CODEX_REFUSED_REQUEST = 'refused_request';

const CODEX_ERROR_INFO_KINDS: Record<string, CodexErrorKind | typeof CODEX_REFUSED_REQUEST> = {
  usageLimitExceeded: 'quota_exhausted',
  unauthorized: 'auth_invalid',
  rateLimitExceeded: 'rate_limit',
  contextWindowExceeded: 'context_overflow',
  badRequest: CODEX_REFUSED_REQUEST,
  cyberPolicy: 'unrecoverable',
  misalignmentPolicyViolation: 'unrecoverable',
};

const CODEX_PROTOCOL_REFUSAL = /RPC error -3260[0-2]\b|unexpected argument|unrecognized subcommand|unknown variant/i;

const CODEX_SERVER_FAULT = /RPC error -(?:32603|32700)\b/;

// The longest CLI refusal spans seven lines; older stderr belongs to earlier turns.
const CODEX_EXIT_REPORT_LINES = 7;

const MAX_TRACKED_FAULT_SESSIONS = 256;

const CODEX_REQUEST_REMEDY =
  'Check MEMINDEX_CODEX_MODEL and MEMINDEX_CODEX_REASONING_EFFORT in ~/.memindex/settings.json '
  + "(leave them empty for Codex's defaults) and update the Codex CLI.";

const CODEX_ISOLATION_REMEDY =
  'Codex loaded instructions or MCP servers that the memory observer cannot switch off. Remove them from '
  + 'your Codex configuration, update the Codex CLI, or choose another observer provider.';

function classifyCodexErrorInfo(info: unknown): CodexErrorKind | typeof CODEX_REFUSED_REQUEST | null {
  if (typeof info === 'string') return CODEX_ERROR_INFO_KINDS[info] ?? null;
  if (!info || typeof info !== 'object') return null;
  const [detail] = Object.values(info as Record<string, unknown>);
  const status = (detail as { httpStatusCode?: unknown } | null)?.httpStatusCode;
  if (typeof status !== 'number') return null;
  if (status === 401 || status === 403) return 'auth_invalid';
  if (status === 429) return 'rate_limit';
  if (status >= 400 && status < 500 && status !== 408) return CODEX_REFUSED_REQUEST;
  return null;
}

function codexStoredMessage(message: string): string {
  return `Codex: ${message.replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, '$1 …').slice(0, 500)}`;
}

export function classifyCodexError(cause: unknown): ClassifiedProviderError {
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = (cause as { code?: unknown } | null)?.code;
  const structuredKind = classifyCodexErrorInfo((cause as { codexErrorInfo?: unknown } | null)?.codexErrorInfo);
  let kind: CodexErrorKind = 'transient';
  let action: string | undefined;
  let verdictCode: string | undefined;
  const isExit = /^Codex app-server exited with code \S+ signal \S+/.test(message);
  const decidingText = isExit ? message.split(/\r?\n/).slice(-CODEX_EXIT_REPORT_LINES).join('\n') : message;
  const exitSignal = (cause as { exitSignal?: unknown } | null)?.exitSignal;
  const signaledExit = (typeof exitSignal === 'string' && exitSignal !== '' && exitSignal !== 'null')
    || /^Codex app-server exited with code \S+ signal (?!null\b)\S+/.test(message);
  if (code === CODEX_NO_AGENT_MESSAGE_CODE || code === CODEX_MALFORMED_OUTPUT_CODE) {
    return new ClassifiedProviderError(codexStoredMessage(message), {
      kind: 'unrecoverable', paidSendOutcome: 'output_failure', cause, code,
    });
  } else if (code === CODEX_ISOLATION_UNATTESTED_CODE) {
    kind = 'setup_required';
    action = CODEX_ISOLATION_REMEDY;
  } else if (structuredKind && structuredKind !== CODEX_REFUSED_REQUEST) {
    kind = structuredKind;
  } else if (signaledExit) {
    kind = 'transient';
  } else if (CODEX_SERVER_FAULT.test(decidingText)) {
    kind = 'transient';
  } else if (code === CODEX_SETUP_REQUIRED_CODE || code === 'ENOENT' || /executable not found|command not found|ENOENT/i.test(decidingText)) {
    kind = 'setup_required';
  } else if (/not logged in|codex login|unauthorized|authentication|ChatGPT auth|requires Codex CLI|\b40[13]\b/i.test(decidingText)) {
    kind = 'auth_invalid';
    if (isExit) verdictCode = 'codex_auth_from_exit_text';
  } else if (/usage limit|quota|insufficient credits|plan limit|billing/i.test(decidingText)) {
    kind = 'quota_exhausted';
  } else if (/rate limit|\b429\b/i.test(decidingText)) {
    kind = 'rate_limit';
  } else if (/context (length|window)|prompt (is )?too long/i.test(decidingText)) {
    kind = 'context_overflow';
  } else if (structuredKind === CODEX_REFUSED_REQUEST || CODEX_PROTOCOL_REFUSAL.test(decidingText)) {
    kind = 'setup_required';
    action = CODEX_REQUEST_REMEDY;
  }
  return new ClassifiedProviderError(codexStoredMessage(message), { kind, cause, ...(action ? { action } : {}), ...(verdictCode ? { code: verdictCode } : {}) });
}

function cooldownRefusal(cooldown: QuotaCooldownState): ClassifiedProviderError {
  const kind: CodexErrorKind = cooldown.cause === 'auth'
    ? 'auth_invalid'
    : cooldown.window === 'rate_limit' ? 'rate_limit' : 'quota_exhausted';
  return new ClassifiedProviderError(cooldown.message, { kind, cause: null, code: CODEX_COOLDOWN_REFUSAL_CODE });
}

function publishCodexFailure(error: ClassifiedProviderError): void {
  if (error.code === CODEX_COOLDOWN_REFUSAL_CODE) return;
  switch (error.kind) {
    case 'quota_exhausted':
      recordQuotaExhausted('codex', error.message);
      logger.warn('SDK', 'Codex usage limit reached; pausing Codex requests until a quota probe succeeds', {
        message: error.message,
      });
      break;
    case 'auth_invalid':
      recordAuthCooldown('codex', error.message);
      logger.warn('SDK', 'Codex refused the ChatGPT login; pausing Codex requests until a probe succeeds', {
        message: error.message,
      });
      break;
    case 'setup_required':
      recordCodexCliSetupRequired(error.message, error.action);
      logger.warn('SDK', 'Codex CLI or login is not set up; pausing Codex starts until a recovery probe succeeds', {
        message: error.message,
      });
      break;
  }
}

export class CodexProvider extends OpenAICompatibleProvider<CodexConfig> {
  protected readonly providerName = 'Codex';
  protected readonly syntheticIdPrefix = 'codex';
  protected readonly forwardEmptyMessageResponse = true;
  private readonly serverFaultsBySession = new Map<number, number>();
  private readonly appServer = new CodexAppServerPool(boundedInteger(
    SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_CODEX_MAX_CONCURRENT_AGENTS, 2, 8,
  ));

  async close(): Promise<void> {
    await this.appServer.close();
  }

  protected getConfig(): CodexConfig {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const codexPath = settings.MEMINDEX_CODEX_PATH.trim() || 'codex';
    if (process.platform === 'win32' && /[\0\r\n&|<>()^%!\"]/.test(codexPath)) {
      throw new Error('MEMINDEX_CODEX_PATH contains unsafe shell characters');
    }
    return {
      apiKey: 'codex-subscription',
      model: settings.MEMINDEX_CODEX_MODEL.trim(),
      codexPath,
      reasoningEffort: settings.MEMINDEX_CODEX_REASONING_EFFORT.trim() || null,
    };
  }

  protected override readonly rejectAbortedObservation = true;

  protected override fieldCompressionMaxOutputTokens(): number | undefined {
    return undefined;
  }

  protected override observationTurnPrompt(session: ActiveSession, first: PendingMessageWithId, prompt: ObservationPromptParts): string {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const count = boundedInteger(settings.MEMINDEX_CODEX_OBSERVATION_BATCH_SIZE, 8, 32);
    const configuredChars = boundedInteger(settings.MEMINDEX_CODEX_OBSERVATION_BATCH_MAX_CHARS, 32_000, 128_000);
    const maxChars = configuredChars >= 4_000 ? configuredChars : 32_000;
    let combined = boundObservationPrompt(prompt, maxChars, observationMetadata(first));
    for (let size = 1; size < count; size++) {
      let addition = '';
      const next = this.sessionManager.claimNextObservation(session.sessionDbId, candidate => {
        if (!sameObservationContext(first, candidate)) return false;
        if ([candidate.tool_input, candidate.tool_response].some(field =>
          (JSON.stringify(field, null, 2) ?? '').length > OBS_PROMPT_FIELD_MAX_CHARS)) return false;
        const rawChars = JSON.stringify([candidate.tool_input, candidate.tool_response]).length;
        addition = queuedObservationPrompt(candidate);
        return Math.max(rawChars, addition.length) + combined.length + 2 <= maxChars;
      });
      if (!next) break;
      combined += '\n\n' + addition;
    }
    return combined;
  }

  protected missingApiKeyError(): Error {
    return new Error('Sign in to Codex CLI with codex login');
  }

  protected estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }

  protected buildLastUsage(result: ProviderQueryResult): ActiveSession['lastUsage'] {
    return {
      input: result.inputTokens ?? 0,
      output: result.outputTokens ?? 0,
    };
  }

  protected prepareSessionExtras(session: ActiveSession, config: CodexConfig): void {
    config.signal = session.abortController.signal;
    config.sessionDbId = session.sessionDbId;
    session.lastModelId = config.model || 'codex-default';
  }

  protected async query(
    history: ConversationMessage[],
    config: CodexConfig,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
  ): Promise<ProviderQueryResult> {
    const abortSignal = config.signal && signal
      ? AbortSignal.any([config.signal, signal])
      : signal ?? config.signal;
    const timeoutMs = perAttemptTimeoutMs ?? resolveLlmTimeoutMs();
    const prompt = [
      'You are the memindex memory compression worker. Use only the supplied conversation; do not call tools.',
      'Follow the latest user request: XML for observations/summaries, plain text for payload compression.',
      ...history.map(message => `${message.role.toUpperCase()}:\n${message.content}`),
    ].join('\n\n');
    const admittedQuota = getQuotaCooldown('codex');
    const admittedSetup = getDependencyStatus('codex_cli');
    // Auth recovery probe: the running app-server children still hold the old
    // OAuth token in memory. Kill the idle ones so ensureStarted() spawns
    // fresh processes that read the current auth.json from disk.
    if (admittedQuota?.cause === 'auth' && admittedQuota.probeClaimId !== null) {
      await this.appServer.recycleIdle();
    }
    let result: CodexAppServerTurnResult;
    try {
      result = await this.runTurnWithRetry(prompt, config, timeoutMs, abortSignal, paidSendBudget);
    } catch (error) {
      this.noteServerFault(error, config.sessionDbId);
      throw error;
    }
    if (config.sessionDbId !== undefined) this.serverFaultsBySession.delete(config.sessionDbId);
    const quota = getQuotaCooldown('codex');
    if (quota && quota === admittedQuota) clearQuotaCooldown('codex');
    if (getDependencyStatus('codex_cli') === admittedSetup) clearDependencyStatus('codex_cli');
    return result;
  }

  private noteServerFault(error: unknown, sessionDbId: number | undefined): void {
    if (sessionDbId === undefined) return;
    if (!isClassified(error) || error.kind !== 'transient' || !CODEX_SERVER_FAULT.test(error.message)) return;
    const consecutive = (this.serverFaultsBySession.get(sessionDbId) ?? 0) + 1;
    this.serverFaultsBySession.delete(sessionDbId);
    this.serverFaultsBySession.set(sessionDbId, consecutive);
    if (this.serverFaultsBySession.size > MAX_TRACKED_FAULT_SESSIONS) {
      const oldest = this.serverFaultsBySession.keys().next().value;
      if (oldest !== undefined) this.serverFaultsBySession.delete(oldest);
    }
    if (consecutive < 2) return;
    logger.warn('SDK', 'Codex app-server keeps failing with an internal error; retrying on the transport backoff', {
      sessionId: sessionDbId,
      consecutive,
      message: error.message,
    });
  }

  private runTurnWithRetry(
    prompt: string,
    config: CodexConfig,
    timeoutMs: number,
    abortSignal: AbortSignal | undefined,
    paidSendBudget: PaidSendBudget | undefined,
  ): Promise<CodexAppServerTurnResult> {
    return this.appServer.withClient((client, admittedSignal) => withRetry(async attemptSignal => {
      try {
        return await client.runTurn({
          codexPath: config.codexPath,
          model: config.model,
          reasoningEffort: config.reasoningEffort,
          timeoutMs,
          prompt,
          signal: attemptSignal,
          beforeSend: () => {
            attemptSignal.throwIfAborted();
            const setup = getDependencyStatus('codex_cli');
            if (setup && isDependencyStatusInCooldown(setup, CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS)) {
              throw new ClassifiedProviderError(setup.message, {
                kind: 'setup_required', cause: null, code: CODEX_COOLDOWN_REFUSAL_CODE,
              });
            }
            const cooldown = getQuotaCooldown('codex');
            if (cooldown && isQuotaCooldownActive('codex')) throw cooldownRefusal(cooldown);
          },
          onFailure: error => {
            if (attemptSignal.aborted) return;
            publishCodexFailure(isClassified(error) ? error : classifyCodexError(error));
          },
        });
      } catch (error) {
        if (attemptSignal.aborted || isClassified(error)) throw error;
        throw classifyCodexError(error);
      }
    }, { label: 'Codex', maxRetries: 1, perAttemptTimeoutMs: timeoutMs, abortSignal: admittedSignal, paidSendBudget }), abortSignal);
  }
}

export function isCodexSelected(): boolean {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_PROVIDER === 'codex';
}
