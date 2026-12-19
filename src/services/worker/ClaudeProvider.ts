
import { DatabaseManager } from './DatabaseManager.js';
import { SessionManager } from './SessionManager.js';
import { logger } from '../../utils/logger.js';
import { buildInitPrompt, buildObservationPrompt, buildSummaryPrompt, buildContinuationPrompt, buildObserverSystemPrompt } from '../../sdk/prompts.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, OBSERVER_WORKING_DIRECTORY_ERROR_PREFIX, paths } from '../../shared/paths.js';
import {
  buildIsolatedEnvWithFreshOAuth,
  getAuthMethodDescription,
  resolveClaudeCredentialIdentity,
  loadMemIndexEnv,
  resolveConfigDirProfileKey,
} from '../../shared/EnvManager.js';
import { findClaudeExecutable } from '../../shared/find-claude-executable.js';
import type { ActiveSession, SDKUserMessage } from '../worker-types.js';
import { ModeManager } from '../domain/ModeManager.js';
import { processAgentResponse, snapshotResponseContext, takeObserverSchemaReminder, type WorkerRef } from './agents/index.js';
import {
  createSdkSpawnFactory,
  createStandaloneSdkSpawnFactory,
  type SpawnedSdkProcess,
  getSdkProcessForSession,
  ensureSdkProcessExit,
  waitForSlot,
} from '../../supervisor/process-registry.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import {
  globalRateLimitStore,
  buildUsageLimitHitProps,
  extractRateLimitInfo,
  shouldAbortForQuota,
} from './RateLimitStore.js';

// @ts-ignore - Agent SDK types may not be available
import { query } from '@anthropic-ai/claude-agent-sdk';
import { buildHardenedSdkOptions } from '../../sdk/hardened-options.js';
import { describeObserverOutputShape, formatEmptyOutputReason, isContextOverflowObserverOutput, isRateLimitedObserverOutput } from '../../sdk/output-classifier.js';
import { ClassifiedProviderError, isClassified, PAID_SEND_BUDGET_EXHAUSTED_CODE } from './provider-errors.js';
import { resolveSummaryTierModel, resolveTierAlias } from './model-aliases.js';
import { accumulateClaudeUsage, observerUsageLogFields } from './observer-usage.js';
import {
  shouldRecycleConversation,
  describeGenerationUsage,
  resolveConversationMaxChars,
  windowAwareConversationMaxChars,
} from '../../shared/observer-recycle.js';
import { resolveContextWindowTokens, observationFieldMaxChars, resolveObserverMaxOutputTokens } from './context-window.js';
import { recycleObserverConversation, loadSessionStartContext, openObserverGeneration, observesBarePrompts } from './session/recycle-conversation.js';
import { MAX_CONSECUTIVE_SDK_STREAM_EXITS, ObserverResponsePacer, RESPONSE_STALL_MS } from './session/response-pacer.js';
import { recordObserverFailure } from '../../shared/observer-health.js';
import { optimizeObservationFields, buildFieldCompressionPrompt, type CompressedField, type FieldCompressor } from './field-optimizer.js';
import {
  resolveFieldCondenseMaxReplyChars,
  resolveFieldCondenseMaxThinkingTokens,
  resolveFieldOptimizeTimeoutMs,
} from './retry.js';
import { telemetryBuffer } from '../telemetry/buffer.js';
import { captureEvent } from '../telemetry/telemetry.js';
import { clearDependencyStatus, recordClaudeCliSetupRequired, OBSERVER_DIR_UNUSABLE_CODE } from '../../shared/dependency-health.js';
import { clearClaudeCliSelfHealAttempts } from './stale-spawn-recovery.js';
import { isClaimedBatchOutOfPaidSends, paidSendBudgetForClaimedBatch, type PaidSendBudget } from './paid-send-budget.js';

interface ClaudeTurn {
  current: ReturnType<typeof snapshotResponseContext>;
  // Set only when a claimed prompt reaches the SDK. A claim can precede
  // dispatch by a whole field-compression request.
  liveSend?: PaidSendBudget;
}

function settleLiveSend(turn: ClaudeTurn, refusedBeforeInference = false): void {
  // Text, a result frame and stream termination can all describe one send.
  // A 429 and "Prompt is too long" end the turn before inference. Clear the
  // marker so a later frame or stream exit cannot charge the refused send.
  if (!refusedBeforeInference) turn.liveSend?.recordPaidSend();
  turn.liveSend = undefined;
}

let effortHintLogged = false;
export function __resetEffortHintLatchForTesting(): void {
  effortHintLogged = false;
}

function isSpawnFailure(error: unknown): boolean {
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    if (!candidate || typeof candidate !== 'object') continue;
    const { code, syscall, message } = candidate as { code?: unknown; syscall?: unknown; message?: unknown };
    if ((code === 'ENOENT' || code === 'EINVAL') && typeof syscall === 'string' && syscall.startsWith('spawn')) return true;
    if (typeof message === 'string' && /\bspawn\b.*\b(ENOENT|EINVAL)\b/.test(message)) return true;
  }
  return false;
}

function providerFeedbackText(error: unknown): string {
  if (typeof error === 'string') return error;
  const detail = error as { message?: unknown; body?: unknown; status?: unknown; statusCode?: unknown } | null;
  let body = '';
  try { body = typeof detail?.body === 'string' ? detail.body : JSON.stringify(detail?.body) ?? ''; } catch {}
  return `${detail?.message ?? ''}\nstatus ${detail?.status ?? detail?.statusCode ?? ''}\n${body}`;
}

function thinkingWasRejected(error: unknown): boolean {
  const text = providerFeedbackText(error);
  return /\bthinking\b|该模型始终思考|不支持关闭思考/i.test(text)
    && /\binvalid_request_error\b|\b1210\b|\bstatus:?\s*400\b|\bHTTP\s*400\b/i.test(text);
}

const CLAUDE_MODEL_REFUSAL_STATUS_LINE = /^There's an issue with the selected model \([^)\n]*\)\. It may not exist or you may not have access to it\.(?: Run --model to pick a different model\.)?$/;

function claudeModelRefused(message: string, cause: unknown): ClassifiedProviderError {
  return new ClassifiedProviderError(message, {
    kind: 'unrecoverable',
    code: 'model_unavailable',
    action: 'Set MEMINDEX_MODEL in ~/.memindex/settings.json to a model this account or gateway serves.',
    cause,
  });
}

export function classifyClaudeError(err: unknown): ClassifiedProviderError {
  const message = err instanceof Error ? err.message : String(err);
  const errAny = err as { name?: string; status?: number; error?: { type?: string }; body?: unknown };

  if (
    message.includes('Claude executable not found') ||
    message.includes('Every Claude CLI found is too old') ||
    message.includes('CLAUDE_CODE_PATH') ||
    (message.includes('desktop app') && message.includes('headless mode')) ||
    message.includes('ENOENT') ||
    message.includes('EINVAL') ||
    message.startsWith('spawn ')
  ) {
    return new ClassifiedProviderError(message, { kind: 'setup_required', cause: err });
  }

  if (message.startsWith(`${OBSERVER_WORKING_DIRECTORY_ERROR_PREFIX}: `)) {
    return new ClassifiedProviderError(message, { kind: 'setup_required', code: OBSERVER_DIR_UNUSABLE_CODE, cause: err });
  }

  if (
    errAny.status === 401 ||
    errAny.status === 403 ||
    message.includes('Invalid API key') ||
    message.includes('API_KEY_INVALID') ||
    message.includes('API key expired') ||
    message.includes('API key not valid')
  ) {
    return new ClassifiedProviderError(message, { kind: 'auth_invalid', cause: err });
  }

  if (
    errAny.name === 'OverloadedError' ||
    errAny.status === 529 ||
    errAny.error?.type === 'overloaded_error'
  ) {
    return new ClassifiedProviderError(message || 'Anthropic overloaded', { kind: 'transient', cause: err });
  }

  if (errAny.status === 429) {
    return new ClassifiedProviderError(message, { kind: 'rate_limit', cause: err });
  }

  if (message.toLowerCase().includes('quota exceeded') || /\bcredit balance is too low\b/i.test(providerFeedbackText(err))) {
    return new ClassifiedProviderError(message, { kind: 'quota_exhausted', cause: err });
  }

  if (
    message.includes('Prompt is too long') ||
    message.includes('prompt is too long') ||
    message.includes('context window')
  ) {
    return new ClassifiedProviderError(message, { kind: 'unrecoverable', cause: err });
  }

  if (errAny.status === 400) {
    const bodyText = (() => {
      const body = errAny.body;
      if (typeof body === 'string') return body;
      if (body && typeof body === 'object') {
        try { return JSON.stringify(body); } catch { return ''; }
      }
      return '';
    })();
    const haystack = `${message}\n${bodyText}`;
    if (/effort parameter/i.test(haystack) && !effortHintLogged) {
      effortHintLogged = true;
      logger.warn(
        'SDK',
        'Anthropic API rejected request with HTTP 400: this model does not support the `effort` parameter. ' +
          'CLAUDE_CODE_EFFORT_LEVEL is likely leaking into the SDK subprocess env via ~/.memindex/.env — ' +
          'remove it or scope it to models that support effort.',
        { status: 400 }
      );
    }
    return new ClassifiedProviderError(
      message || 'Anthropic bad request (status 400)',
      { kind: 'unrecoverable', cause: err },
    );
  }

  if (
    typeof errAny.status !== 'number' &&
    (errAny.error?.type === 'invalid_request_error' ||
      /\bthe provided model identifier is invalid\b/i.test(message) ||
      /\binvalid_request_error\b/i.test(message))
  ) {
    return new ClassifiedProviderError(message, { kind: 'unrecoverable', cause: err });
  }

  if (
    typeof errAny.status !== 'number' &&
    (/\bunrecognized_model\b/i.test(message) || /\bthere's an issue with the selected model\b/i.test(message))
  ) {
    return claudeModelRefused(message, err);
  }

  if (typeof errAny.status === 'number' && errAny.status >= 500 && errAny.status < 600) {
    return new ClassifiedProviderError(message, { kind: 'transient', cause: err });
  }

  return new ClassifiedProviderError(message, { kind: 'transient', cause: err });
}

export function computeFullContextTokens(
  usage: {
    input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    cache_read_input_tokens?: number | null;
  } | undefined | null
): number {
  if (!usage) return 0;
  return (
    (usage.input_tokens || 0) +
    (usage.cache_creation_input_tokens || 0) +
    (usage.cache_read_input_tokens || 0)
  );
}

/** Model name the Claude Code CLI puts on assistant messages it writes itself, such as an API error notice. */
const SYNTHETIC_ASSISTANT_MODEL = '<synthetic>';

const CHILD_SIGKILL_GRACE_MS = 5_000;

export function stopSpawnedChildWithEscalation(
  child: Pick<SpawnedSdkProcess, 'killed' | 'exitCode' | 'kill' | 'once' | 'off'> | null,
  graceMs: number = CHILD_SIGKILL_GRACE_MS,
): void {
  if (!child || child.exitCode !== null) return;
  let exited = false;
  const onExit = () => {
    exited = true;
    clearTimeout(escalationTimer);
  };
  child.once('exit', onExit);
  child.once('close', onExit);
  const escalationTimer = setTimeout(() => {
    child.off('exit', onExit);
    child.off('close', onExit);
    if (!exited && child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // best-effort: child may have already exited
      }
    }
  }, graceMs);
  escalationTimer.unref?.();
  if (!child.killed) {
    try {
      child.kill('SIGTERM');
    } catch {
      onExit();
      child.off('exit', onExit);
      child.off('close', onExit);
    }
  }
}

export class ClaudeProvider {
  private dbManager: DatabaseManager;
  private sessionManager: SessionManager;

  private conversationMaxChars(session: ActiveSession): number {
    return windowAwareConversationMaxChars(
      resolveConversationMaxChars(
        SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS
      ),
      session.observerContextWindowTokens,
    );
  }

  private responseStallMs(): number {
    return RESPONSE_STALL_MS;
  }

  constructor(dbManager: DatabaseManager, sessionManager: SessionManager) {
    this.dbManager = dbManager;
    this.sessionManager = sessionManager;
  }

  private resetCarriedMemorySessionId(session: ActiveSession): void {
    if (session.memorySessionId) {
      session.memorySessionId = null;
    }
  }

  private recordAndThrowClassified(error: unknown, executablePath?: string): never {
    if (isClassified(error)) throw error;
    const err = error instanceof Error ? error : new Error(String(error));
    const classified = classifyClaudeError(err);
    if (classified.kind === 'setup_required') {
      recordClaudeCliSetupRequired(classified.message, executablePath);
      throw executablePath
        ? new ClassifiedProviderError(classified.message, { kind: 'setup_required', cause: err, executablePath })
        : classified;
    }
    throw err;
  }

  async startSession(session: ActiveSession, worker?: WorkerRef): Promise<void> {
    const cwdTracker = { lastCwd: undefined as string | undefined };
    const observerExtraArgs = ['--no-session-persistence'];

    let claudePath: string;
    try {
      claudePath = await findClaudeExecutable('SDK');
      clearDependencyStatus('claude_cli');
      clearClaudeCliSelfHealAttempts();
    } catch (error) {
      this.recordAndThrowClassified(error);
    }

    const modelId = session.modelOverride || this.getModelId();
    session.lastModelId = typeof modelId === 'string' ? modelId : undefined;
    session.observerContextWindowTokens = await resolveContextWindowTokens('claude', String(modelId ?? ''));
    session.lastResultTotalCostUsd = null;

    const activeResponseContext: ClaudeTurn = { current: snapshotResponseContext(session) };
    const compressField: FieldCompressor = (text, budgetChars, signal) =>
      this.compressField(text, budgetChars, session, modelId, claudePath, signal);
    const pacer = new ObserverResponsePacer();
    const messageGenerator = this.createMessageGenerator(session, cwdTracker, activeResponseContext, worker, compressField, pacer);

    this.resetCarriedMemorySessionId(session);

    const hasRealMemorySessionId = false;
    const shouldResume = false;

    if (session.forceInit) {
      logger.info('SDK', 'forceInit flag set, starting fresh SDK session', {
        sessionDbId: session.sessionDbId,
        previousMemorySessionId: session.memorySessionId
      });
      session.forceInit = false;
    }

    const slotReservation = await waitForSlot(
      () => parseInt(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_MAX_CONCURRENT_AGENTS, 10) || 2,
      session.abortController.signal,
      session.sessionDbId
    );

    let responseProcessingThrew = false;
    try {
      session.unusableClaudeLoginReason = null;
      // One read of ~/.memindex/.env feeds both the request environment and the
      // identity its failures are recorded under, so a concurrent .env change
      // cannot make them name different credentials.
      const credentialSnapshot = loadMemIndexEnv();
      let oauthResult: import('../../shared/oauth-token.js').OAuthTokenResult | undefined;
      const isolatedEnv = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth(true, {
        onUnusableLogin: reason => { session.unusableClaudeLoginReason = reason; },
        onOAuthResult: result => { oauthResult = result; },
        credentialSnapshot,
      }));
      const observerCredential = resolveClaudeCredentialIdentity(credentialSnapshot, { oauthResult });
      const authMethod = getAuthMethodDescription();
      const observerProfile = resolveConfigDirProfileKey();
      session.observerProfile = observerProfile;
      session.observerCredential = observerCredential;

      logger.info('SDK', 'Starting SDK query', {
        sessionDbId: session.sessionDbId,
        contentSessionId: session.contentSessionId,
        memorySessionId: session.memorySessionId ?? undefined,
        hasRealMemorySessionId,
        shouldResume,
        resume_parameter: shouldResume ? session.memorySessionId : '(none - fresh start)',
        lastPromptNumber: session.lastPromptNumber,
        authMethod
      });

      if (session.lastPromptNumber > 1) {
        logger.debug('SDK', `[ALIGNMENT] Resume Decision | contentSessionId=${session.contentSessionId} | memorySessionId=${session.memorySessionId} | prompt#=${session.lastPromptNumber} | hasRealMemorySessionId=${hasRealMemorySessionId} | shouldResume=${shouldResume} | resumeWith=${shouldResume ? session.memorySessionId : 'NONE'}`);
      } else {
        const hasStaleMemoryId = hasRealMemorySessionId;
        logger.debug('SDK', `[ALIGNMENT] First Prompt (INIT) | contentSessionId=${session.contentSessionId} | prompt#=${session.lastPromptNumber} | hasStaleMemoryId=${hasStaleMemoryId} | action=START_FRESH | Will capture new memorySessionId from SDK response`);
        if (hasStaleMemoryId) {
          logger.warn('SDK', `Skipping resume for INIT prompt despite existing memorySessionId=${session.memorySessionId} - SDK context was lost (worker restart or crash recovery)`);
        }
      }

      let observerOptions: ReturnType<typeof buildHardenedSdkOptions>;
      try {
        observerOptions = buildHardenedSdkOptions({
          source: 'Observer',
          sessionDbId: session.sessionDbId,
          contentSessionId: session.contentSessionId,
          project: session.project,
          model: modelId,
          env: isolatedEnv,
          pathToClaudeCodeExecutable: claudePath,
          abortController: session.abortController,
          // Anchor the observer framing as the system prompt. Without it the
          // init/summary text and the observed transcript all arrive as user
          // turns, and a small model can read the summary request as an
          // instruction injected by the session it is observing (#7041).
          systemPrompt: buildObserverSystemPrompt(ModeManager.getInstance().getActiveMode()),
          omitThinking: session.observerThinkingStripped,
          ...(shouldResume && session.memorySessionId ? { resume: session.memorySessionId } : {}),
          spawnClaudeCodeProcess: createSdkSpawnFactory(session.sessionDbId, slotReservation, observerExtraArgs),
        });
      } catch (error) {
        throw classifyClaudeError(error);
      }
      const queryResult = query({ prompt: messageGenerator, options: observerOptions });

      let discoveryTokenBaseline = session.cumulativeInputTokens + session.cumulativeOutputTokens;
      let turnDispatchedText = false;
      let turnEmptyOutputReason: string | undefined;
      let retriedAfterErrorResult = false;
      let turnReportedInput = false;
      let turnInsertedObservationIds: number[] = [];
      let turnSummaryId: number | null = null;
      let pendingMemoryIdLog: { message: string; memorySessionId: string; previousId: string | null } | null = null;
      const flushPendingMemoryIdLog = (): void => {
        if (!pendingMemoryIdLog || session.abortReason) return;
        const { message, memorySessionId, previousId } = pendingMemoryIdLog;
        pendingMemoryIdLog = null;
        logger.info('SESSION', message, {
          sessionId: session.sessionDbId,
          memorySessionId,
          previousId,
        });
      };

      for await (const message of queryResult) {
        if (pacer.hasStalled) break;
        pacer.activity(
          message.type === 'system' && message.subtype === 'api_retry' && typeof message.retry_delay_ms === 'number'
            ? message.retry_delay_ms
            : 0,
        );
        const info = extractRateLimitInfo(message);
        if (info) {
          if (globalRateLimitStore.set({ ...info, profile: observerProfile, credentialKey: observerCredential.key })) {
            logger.warn('SDK', 'Subscription usage limit hit', {
              sessionDbId: session.sessionDbId,
              window: info.rateLimitType,
              overageStatus: info.overageStatus,
            });
            captureEvent('usage_limit_hit', {
              ...buildUsageLimitHitProps(info),
              ide: session.platformSource,
              provider: 'claude',
              observed_model: session.observedModel,
              observed_billing: session.observedBilling,
            });
          }
          const decision = shouldAbortForQuota(authMethod, globalRateLimitStore, Date.now(), observerProfile, observerCredential.key, {
            currentEvent: info,
          });
          if (decision.abort) {
            logger.warn('SDK', `Aborting session for quota guard: ${decision.reason}`, {
              sessionDbId: session.sessionDbId,
              window: decision.window,
              authMethod,
            });
            session.abortReason = `quota:${decision.window ?? 'unknown'}:${decision.pause?.kind ?? 'quota_exhausted'}`;
            try {
              session.abortController.abort();
            } catch {
            }
            break;
          }
        }

        if (message.session_id && message.session_id !== session.memorySessionId) {
          const previousId = session.memorySessionId;
          session.memorySessionId = message.session_id;
          const registeredId = this.dbManager.getSessionStore().ensureMemorySessionIdRegistered(
            session.sessionDbId,
            message.session_id
          );
          const dbVerified = registeredId === message.session_id;
          const logMessage = previousId
            ? `MEMORY_ID_CHANGED | sessionDbId=${session.sessionDbId} | from=${previousId} | to=${message.session_id} | dbVerified=${dbVerified}`
            : `MEMORY_ID_CAPTURED | sessionDbId=${session.sessionDbId} | memorySessionId=${message.session_id} | dbVerified=${dbVerified}`;
          pendingMemoryIdLog = {
            message: logMessage,
            memorySessionId: message.session_id,
            previousId,
          };
          if (!dbVerified) {
            logger.debug('SESSION', `Keeping the registered memory_session_id | sessionDbId=${session.sessionDbId} | registered=${registeredId} | offered=${message.session_id}`, {
              sessionId: session.sessionDbId
            });
          }
          logger.debug('SDK', `[ALIGNMENT] ${previousId ? 'Updated' : 'Captured'} | contentSessionId=${session.contentSessionId} → memorySessionId=${message.session_id} | Future prompts will resume with this ID`);
        }

        if (message.type === 'assistant') {
          const content = message.message.content;
          const hasTextBlock = Array.isArray(content)
            ? content.some((c: any) => c?.type === 'text')
            : typeof content === 'string';
          const emptyOutputReason = formatEmptyOutputReason(describeObserverOutputShape(content));
          const textContent = Array.isArray(content)
            ? content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n')
            : typeof content === 'string' ? content : '';

          const responseSize = textContent.length;

          const usage = message.message.usage;
          if (usage) {
            accumulateClaudeUsage(session, usage);
            if (computeFullContextTokens(usage) > 0) turnReportedInput = true;

            session.lastUsage = {
              input: computeFullContextTokens(usage),
              output: usage.output_tokens || 0,
            };

            logger.debug('SDK', 'Token usage captured', {
              sessionId: session.sessionDbId,
              inputTokens: usage.input_tokens,
              outputTokens: usage.output_tokens,
              cacheCreation: usage.cache_creation_input_tokens || 0,
              cacheRead: usage.cache_read_input_tokens || 0,
              cumulativeInput: session.cumulativeInputTokens,
              cumulativeOutput: session.cumulativeOutputTokens
            });
          }

          if (!hasTextBlock) {
            turnEmptyOutputReason = emptyOutputReason;
            logger.debug('SDK', 'Assistant frame carried no text block, leaving queued batch intact', {
              sessionId: session.sessionDbId,
              promptNumber: session.lastPromptNumber,
              blockTypes: Array.isArray(content)
                ? [...new Set(content.map((c: any) => String(c?.type)))].join(',')
                : typeof content,
            });
            continue;
          }

          const discoveryTokens = (session.cumulativeInputTokens + session.cumulativeOutputTokens) - discoveryTokenBaseline;

          const originalTimestamp = session.earliestPendingTimestamp;

          if (responseSize > 0) {
            const truncatedResponse = responseSize > 100
              ? textContent.substring(0, 100) + '...'
              : textContent;
            logger.dataOut('SDK', `Response received (${responseSize} chars)`, {
              sessionId: session.sessionDbId,
              promptNumber: session.lastPromptNumber
            }, truncatedResponse);
          }

          if (
            message.error === 'authentication_failed' &&
            /^Invalid API key(?: · (?:Fix external API key|Please run \/login))?$/.test(textContent.trim())
          ) {
            throw new Error('Invalid API key: check your API key configuration in ~/.memindex/settings.json or ~/.memindex/.env');
          }

          if (message.error === 'model_not_found' || CLAUDE_MODEL_REFUSAL_STATUS_LINE.test(textContent.trim())) {
            throw claudeModelRefused(textContent.trim(), null);
          }

          const reportedModel = message.message.model;
          const servedModel = typeof reportedModel === 'string' && reportedModel ? reportedModel : modelId;

          settleLiveSend(activeResponseContext,
            isRateLimitedObserverOutput(textContent) || isContextOverflowObserverOutput(textContent));
          pacer.processingStarted();
          try {
            const stored = await processAgentResponse(
              textContent,
              session,
              this.dbManager,
              this.sessionManager,
              worker,
              discoveryTokens,
              originalTimestamp,
              'SDK',
              cwdTracker.lastCwd,
              servedModel,
              activeResponseContext.current,
              emptyOutputReason
            );
            if (stored) {
              turnInsertedObservationIds.push(...(stored.insertedObservationIds ?? []));
              turnSummaryId = stored.summaryId ?? turnSummaryId;
            }
          } catch (processingError) {
            responseProcessingThrew = true;
            throw processingError;
          } finally {
            pacer.processingFinished();
          }

          discoveryTokenBaseline = session.cumulativeInputTokens + session.cumulativeOutputTokens;
          turnDispatchedText = true;
          flushPendingMemoryIdLog();
        }

        if (message.type === 'result') {
          const resultUsage = (message as any).usage as {
            input_tokens?: number;
            cache_creation_input_tokens?: number;
            cache_read_input_tokens?: number;
            output_tokens?: number;
          } | undefined;
          if (resultUsage && session.lastGeneratorSource !== 'init') {
            session.lastContextTokens = computeFullContextTokens(resultUsage);
          }
          if (resultUsage && !turnReportedInput) {
            const missedInput = (resultUsage.input_tokens || 0) + (resultUsage.cache_creation_input_tokens || 0);
            if (missedInput > 0) {
              session.cumulativeInputTokens += missedInput;
              discoveryTokenBaseline += missedInput;
              if (resultUsage.cache_read_input_tokens) {
                session.cumulativeCacheReadTokens =
                  (session.cumulativeCacheReadTokens ?? 0) + resultUsage.cache_read_input_tokens;
              }
              if (turnInsertedObservationIds.length > 0 || turnSummaryId !== null) {
                this.dbManager.getSessionStore().updateDiscoveryTokens(
                  turnInsertedObservationIds,
                  turnSummaryId,
                  missedInput + (resultUsage.output_tokens || 0),
                );
                this.dbManager.getCloudSync()?.notify();
              }
            }
          }
          turnReportedInput = false;
          turnInsertedObservationIds = [];
          turnSummaryId = null;

          const totalCostUsd = (message as any).total_cost_usd as number | undefined;
          let turnCostUsd: number | undefined;
          if (typeof totalCostUsd === 'number') {
            const prior = session.lastResultTotalCostUsd ?? 0;
            turnCostUsd = totalCostUsd >= prior ? totalCostUsd - prior : totalCostUsd;
            session.lastResultTotalCostUsd = totalCostUsd;
          }

          const pending = session.pendingCompressionEvent;
          if (pending) {
            session.pendingCompressionEvent = null;
            const finalInput = resultUsage ? computeFullContextTokens(resultUsage) : undefined;
            const finalOutput = resultUsage ? resultUsage.output_tokens || 0 : undefined;
            telemetryBuffer.record('session_compressed', session.sessionDbId, {
              ...pending,
              tokens_input: finalInput,
              tokens_output: finalOutput,
              cost_usd: turnCostUsd,
              compression_ratio:
                finalInput && finalOutput
                  ? Math.round((finalInput / finalOutput) * 100) / 100
                  : undefined,
            });
          }

          const resultSubtype = (message as any).subtype as string | undefined;
          const resultIsError = (message as any).is_error === true || resultSubtype !== 'success';

          if (!turnDispatchedText) {
            const feedback = [
              typeof (message as any).result === 'string' ? (message as any).result : '',
              ...((message as any).errors ?? []),
            ].join('\n');
            if (resultIsError && !session.observerThinkingStripped && thinkingWasRejected(feedback)) {
              session.observerThinkingStripped = true;
              await this.releaseClaimedBatchForTransportExit(session, 'transport:thinking_rejected');
              break;
            }
            // A textless error result can carry the same 429 as an assistant
            // frame. Give it to the normal throttle handler before any retry.
            const throttled = resultIsError && isRateLimitedObserverOutput(feedback);
            settleLiveSend(activeResponseContext, throttled);
            // With no paid send left, a re-queue would only park the batch
            // unreported: ResponseProcessor reports it and routes around Claude.
            if (resultIsError && !throttled && !retriedAfterErrorResult && !isClaimedBatchOutOfPaidSends(session)) {
              retriedAfterErrorResult = true;
              logger.warn('SDK', 'SDK turn failed before emitting text, re-queueing the claimed batch', {
                sessionId: session.sessionDbId,
                subtype: resultSubtype,
              });
              await this.sessionManager.resetProcessingToPending(session.sessionDbId);
            } else {
              pacer.processingStarted();
              try {
                await processAgentResponse(
                  throttled ? feedback : '',
                  session,
                  this.dbManager,
                  this.sessionManager,
                  worker,
                  (session.cumulativeInputTokens + session.cumulativeOutputTokens) - discoveryTokenBaseline,
                  session.earliestPendingTimestamp,
                  'SDK',
                  cwdTracker.lastCwd,
                  modelId,
                  activeResponseContext.current,
                  turnEmptyOutputReason ?? 'no-content-blocks'
                );
              } catch (processingError) {
                responseProcessingThrew = true;
                throw processingError;
              } finally {
                pacer.processingFinished();
              }
              discoveryTokenBaseline = session.cumulativeInputTokens + session.cumulativeOutputTokens;
              flushPendingMemoryIdLog();
            }
          }
          if (!resultIsError) {
            retriedAfterErrorResult = false;
          }
          turnDispatchedText = false;
          turnEmptyOutputReason = undefined;
          pacer.answer();
        }
      }
      if (!session.abortReason) {
        settleLiveSend(activeResponseContext);
        await this.releaseClaimedBatchForTransportExit(session, 'transport:sdk_eof');
      }
    } catch (error) {
      if (isSpawnFailure(error)) this.recordAndThrowClassified(error, claudePath);
      if (!session.abortReason && !responseProcessingThrew && !session.observerThinkingStripped && thinkingWasRejected(error)) {
        session.observerThinkingStripped = true;
        await this.releaseClaimedBatchForTransportExit(session, 'transport:thinking_rejected');
      }
      if (!session.abortReason && !responseProcessingThrew && !isClassified(error)) {
        const classified = classifyClaudeError(error);
        if (classified.kind === 'quota_exhausted') {
          session.abortReason = 'quota:unknown:quota_exhausted';
          session.abortController.abort();
          await this.sessionManager.resetProcessingToPending(session.sessionDbId);
          throw classified;
        }
      }
      if (
        !session.abortReason &&
        !responseProcessingThrew &&
        !isClassified(error) &&
        classifyClaudeError(error).kind === 'transient'
      ) {
        settleLiveSend(activeResponseContext);
        await this.releaseClaimedBatchForTransportExit(session, 'transport:sdk_stream');
      }
      throw error;
    } finally {
      pacer.close();
      slotReservation.release();
      if (session.pendingCompressionEvent) {
        telemetryBuffer.record('session_compressed', session.sessionDbId, session.pendingCompressionEvent);
        session.pendingCompressionEvent = null;
      }
      const tracked = getSdkProcessForSession(session.sessionDbId);
      if (tracked && tracked.process.exitCode === null) {
        await ensureSdkProcessExit(tracked, 5000);
      }
    }

    const sessionDuration = Date.now() - session.startTime;
    logger.success('SDK', 'Agent completed', {
      sessionId: session.sessionDbId,
      duration: `${(sessionDuration / 1000).toFixed(1)}s`,
      ...observerUsageLogFields(session)
    });
  }

  private async releaseClaimedBatchForTransportExit(session: ActiveSession, reason: string): Promise<void> {
    session.abortReason = reason;
    logger.warn('SDK', 'SDK stream ended without a result; preserving the claimed batch for the next generation', {
      sessionId: session.sessionDbId,
      reason,
      claimed: session.claimedMessageIds.length,
    });
    try {
      session.abortController.abort();
    } catch {
    }
    if (session.claimedMessageIds.length > 0) {
      await this.sessionManager.resetProcessingToPending(session.sessionDbId);
    }
    session.consecutiveSdkStreamExits = (session.consecutiveSdkStreamExits ?? 0) + 1;
    if (session.consecutiveSdkStreamExits === MAX_CONSECUTIVE_SDK_STREAM_EXITS) {
      recordObserverFailure('claude', {
        kind: 'transient',
        message: `The Claude SDK stream ended ${MAX_CONSECUTIVE_SDK_STREAM_EXITS} times in a row without answering queued work`,
      });
    }
  }

  private async runStandaloneObserverPrompt(
    prompt: string,
    context: {
      sessionDbId: number;
      contentSessionId: string;
      project: string;
      signals?: AbortSignal[];
      omitThinking?: boolean;
      /**
       * Stream partial messages (`includePartialMessages: true`) so condense
       * calls can track thinking tokens and reply text live (#6503).
       */
      includePartialMessages?: boolean;
      /**
       * Separate streaming hard caps for the condense call (#6503). When either
       * budget is exceeded while streaming, the child is signaled directly and
       * aborted so the CLI never sees a cut and never retries.
       */
      streamBudgets?: {
        maxThinkingTokens?: number;
        maxReplyChars?: number;
      };
    },
    modelId: string,
    claudePath: string,
  ): Promise<{ text: string; stopReason: 'end_turn' | 'max_tokens' } | null> {
    const isolatedEnv = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth());
    const controller = new AbortController();
    const abort = () => controller.abort();
    const signals = context.signals ?? [];
    for (const source of signals) {
      source.addEventListener('abort', abort, { once: true });
      if (source.aborted) abort();
    }
    const baseSpawnFactory = createStandaloneSdkSpawnFactory(-Math.abs(context.sessionDbId));
    let spawnedChild: SpawnedSdkProcess | null = null;
    const spawnClaudeCodeProcess = (spawnOptions: Parameters<typeof baseSpawnFactory>[0]): SpawnedSdkProcess => {
      const child = baseSpawnFactory(spawnOptions);
      spawnedChild = child;
      return child;
    };
    // Signal the child directly before abort(): abort() alone takes ~2s to
    // reach the CLI subprocess, whereas SIGTERM stops it before it can retry
    // or keep streaming (#6503). Escalate to SIGKILL if it ignores SIGTERM,
    // since setting child.killed suppresses the SDK transport's own escalation.
    const stopChild = (): void => {
      stopSpawnedChildWithEscalation(spawnedChild);
      try {
        controller.abort();
      } catch {
        // best-effort
      }
    };
    try {
      if (controller.signal.aborted) return null;
      const result = query({
        prompt,
        options: {
          ...buildHardenedSdkOptions({
            source: 'Observer',
            sessionDbId: context.sessionDbId,
            contentSessionId: context.contentSessionId,
            project: context.project,
            model: modelId,
            env: { ...isolatedEnv, DISABLE_PROMPT_CACHING: '1' },
            pathToClaudeCodeExecutable: claudePath,
            abortController: controller,
            omitThinking: context.omitThinking,
            spawnClaudeCodeProcess,
          }),
          maxTurns: 1,
          ...(context.includePartialMessages ? { includePartialMessages: true } : {}),
        },
      });

      const maxThinkingTokens = context.streamBudgets?.maxThinkingTokens;
      const maxReplyChars = context.streamBudgets?.maxReplyChars;
      let thinkingTokens = 0;
      let replyChars = 0;
      let stoppedByBudget: 'thinking' | 'reply' | null = null;
      let out = '';
      let completed = false;
      try {
        for await (const message of result) {
          if (
            message.type === 'system' &&
            (message as any).subtype === 'thinking_tokens' &&
            typeof (message as any).estimated_tokens === 'number'
          ) {
            thinkingTokens = Math.max(thinkingTokens, (message as any).estimated_tokens);
            if (maxThinkingTokens !== undefined && thinkingTokens > maxThinkingTokens) {
              stoppedByBudget = 'thinking';
              stopChild();
              break;
            }
          }
          if (message.type === 'stream_event') {
            const event = (message as any).event;
            if (
              event?.type === 'content_block_delta' &&
              event.delta?.type === 'text_delta' &&
              typeof event.delta.text === 'string'
            ) {
              replyChars += event.delta.text.length;
              if (maxReplyChars !== undefined && replyChars > maxReplyChars) {
                stoppedByBudget = 'reply';
                stopChild();
                break;
              }
            }
          }
          if (message.type === 'assistant') {
            if ((message as any).message.model === SYNTHETIC_ASSISTANT_MODEL) continue;
            const content = (message as any).message.content;
            out += Array.isArray(content)
              ? content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n')
              : typeof content === 'string' ? content : '';
          }
          if (message.type === 'result') {
            // Assistant text can be an API error or a partial answer. Only the
            // terminal result makes it a usable compression/wrap-up response.
            if (message.is_error || message.subtype !== 'success') {
              const details = message.subtype === 'success' ? message.result : message.errors.join('\n');
              throw new Error(`Claude standalone prompt failed (${message.subtype}): ${details}`);
            }
            completed = true;
          }
        }
      } catch (error) {
        if (!stoppedByBudget) throw error;
      }
      if (stoppedByBudget) {
        logger.warn('SDK', 'Stopped Claude condense stream after exceeding output budget', {
          sessionId: context.sessionDbId,
          budget: stoppedByBudget,
          thinkingTokens,
          replyChars,
          ...(maxThinkingTokens !== undefined ? { maxThinkingTokens } : {}),
          ...(maxReplyChars !== undefined ? { maxReplyChars } : {}),
        });
        return { text: '', stopReason: 'max_tokens' };
      }
      if (!completed) throw new Error('Claude standalone prompt ended without a result');
      return out ? { text: out, stopReason: 'end_turn' } : null;
    } finally {
      for (const source of signals) source.removeEventListener('abort', abort);
    }
  }

  private fieldCompressionMaxOutputTokens(): number {
    return resolveObserverMaxOutputTokens();
  }

  private async compressField(
    text: string,
    budgetChars: number,
    session: ActiveSession,
    modelId: string,
    claudePath: string,
    signal: AbortSignal,
  ): Promise<CompressedField | null> {
    const condensed = await this.runStandaloneObserverPrompt(
      buildFieldCompressionPrompt(text, budgetChars),
      {
        sessionDbId: session.sessionDbId,
        contentSessionId: session.contentSessionId,
        project: session.project,
        signals: [signal, session.abortController.signal],
        omitThinking: session.observerThinkingStripped,
        includePartialMessages: true,
        streamBudgets: {
          maxThinkingTokens: resolveFieldCondenseMaxThinkingTokens(),
          maxReplyChars: resolveFieldCondenseMaxReplyChars(),
        },
      },
      modelId,
      claudePath,
    );
    if (!condensed) return null;
    return { text: condensed.text, truncated: condensed.stopReason === 'max_tokens' };
  }

  private async *createMessageGenerator(
    session: ActiveSession,
    cwdTracker: { lastCwd: string | undefined },
    activeResponseContext: ClaudeTurn,
    worker?: WorkerRef,
    compressField?: FieldCompressor,
    pacer: ObserverResponsePacer = new ObserverResponsePacer(),
  ): AsyncIterableIterator<SDKUserMessage> {
    const mode = ModeManager.getInstance().getActiveMode();

    const isInitPrompt = session.lastPromptNumber <= 1;
    logger.info('SDK', 'Creating message generator', {
      sessionDbId: session.sessionDbId,
      contentSessionId: session.contentSessionId,
      lastPromptNumber: session.lastPromptNumber,
      isInitPrompt,
      promptType: isInitPrompt ? 'INIT' : 'CONTINUATION'
    });

    await this.sessionManager.resetProcessingToPending(session.sessionDbId);
    // A provider switch can arrive with a spent batch at the head. Park it
    // before claiming or condensing anything, leaving new inputs sendable.
    this.sessionManager.parkBatchOnSpentPaidSendBudget?.(session);

    const priorContext = await loadSessionStartContext(session, cwdTracker.lastCwd);
    const buildFramingPrompt = (includeObserverInstructions: boolean): string => isInitPrompt
      ? buildInitPrompt(session.project, session.contentSessionId, session.userPrompt, mode, priorContext, includeObserverInstructions)
      : buildContinuationPrompt(session.userPrompt, session.lastPromptNumber, session.contentSessionId, mode, priorContext, includeObserverInstructions);
    // The observer instructions already go out as the SDK system prompt
    // (#7041), so the turn the SDK receives leaves them out. The proxy history
    // keeps the full framing prompt: it stands in for the whole conversation
    // the SDK holds, system prompt included, when the budget is checked.
    const initPrompt = buildFramingPrompt(false);
    activeResponseContext.current = snapshotResponseContext(session);

    openObserverGeneration(session, buildFramingPrompt(true));

    const observeBarePrompt = observesBarePrompts();
    let pendingInitPrompt: string | null = observeBarePrompt ? null : initPrompt;
    const withPendingInitPrompt = (prompt: string): string => {
      if (pendingInitPrompt === null) return prompt;
      const combined = `${pendingInitPrompt}\n\n${prompt}`;
      pendingInitPrompt = null;
      return combined;
    };

    const beginBatchSend = (): boolean => {
      const budget = paidSendBudgetForClaimedBatch(session);
      if (!budget) return true;
      if (!budget.hasRemainingPaidSend()) {
        session.abortReason = `transport:${PAID_SEND_BUDGET_EXHAUSTED_CODE}`;
        session.abortController.abort();
        return false;
      }
      activeResponseContext.liveSend = budget;
      return true;
    };

    let answeredBeforeSend: number;
    if (observeBarePrompt) {
      session.lastPromptSentAt = Date.now();
      session.lastGeneratorSource = 'init';
      answeredBeforeSend = pacer.mark();
      yield {
        type: 'user',
        message: {
          role: 'user',
          content: initPrompt
        },
        session_id: session.contentSessionId,
        parent_tool_use_id: null,
        isSynthetic: true
      };
      if (!(await this.awaitObserverAnswer(session, pacer, answeredBeforeSend, activeResponseContext))) return;
    }

    for await (const message of this.sessionManager.getMessageIterator(session.sessionDbId)) {
      session.pendingAgentId = message.agentId ?? null;
      session.pendingAgentType = message.agentType ?? null;

      if (message.cwd) {
        cwdTracker.lastCwd = message.cwd;
      }

      if (message.type === 'observation') {
        if (shouldRecycleConversation(session.conversationHistory, this.conversationMaxChars(session), session.lastContextTokens)) {
          await recycleObserverConversation(
            session,
            this.sessionManager,
            worker,
            'budget',
            describeGenerationUsage(session.conversationHistory, session.lastContextTokens),
          );
          return;
        }

        activeResponseContext.current = {
          ...snapshotResponseContext(session),
          promptNumber: message.prompt_number ?? session.lastPromptNumber,
        };
        const fieldMaxChars = observationFieldMaxChars(session.observerContextWindowTokens);
        const optimized = compressField
          ? await optimizeObservationFields(
              { toolInput: message.tool_input, toolOutput: message.tool_response },
              compressField,
              { sessionDbId: session.sessionDbId, toolName: message.tool_name },
              fieldMaxChars,
              resolveFieldOptimizeTimeoutMs,
              session.observerContextWindowTokens,
              () => this.fieldCompressionMaxOutputTokens(),
            )
          : { toolInput: message.tool_input, toolOutput: message.tool_response };

        const obsPrompt = buildObservationPrompt({
          id: 0,
          tool_name: message.tool_name!,
          tool_input: JSON.stringify(optimized.toolInput),
          tool_output: JSON.stringify(optimized.toolOutput),
          created_at_epoch: Date.now(),
          cwd: message.cwd
        }, fieldMaxChars, takeObserverSchemaReminder(session));

        if (!beginBatchSend()) return;

        session.conversationHistory.push({ role: 'user', content: obsPrompt });

        session.lastPromptSentAt = Date.now();
        session.lastGeneratorSource = 'ingest';
        answeredBeforeSend = pacer.mark();
        yield {
          type: 'user',
          message: {
            role: 'user',
            content: withPendingInitPrompt(obsPrompt)
          },
          session_id: session.contentSessionId,
          parent_tool_use_id: null,
          isSynthetic: true
        };
        if (!(await this.awaitObserverAnswer(session, pacer, answeredBeforeSend, activeResponseContext))) return;
      } else if (message.type === 'summarize') {
        const summaryPrompt = buildSummaryPrompt({
          id: session.sessionDbId,
          memory_session_id: session.memorySessionId,
          project: session.project,
          user_prompt: message.user_prompt ?? session.userPrompt,
          last_assistant_message: message.last_assistant_message || ''
        }, mode);
        activeResponseContext.current = {
          ...snapshotResponseContext(session),
          promptNumber: message.prompt_number ?? session.lastPromptNumber,
        };

        if (!beginBatchSend()) return;

        session.conversationHistory.push({ role: 'user', content: summaryPrompt });

        session.lastPromptSentAt = Date.now();
        session.lastGeneratorSource = 'summarize';
        answeredBeforeSend = pacer.mark();
        paidSendBudgetForClaimedBatch(session)?.reservePaidSend();
        yield {
          type: 'user',
          message: {
            role: 'user',
            content: withPendingInitPrompt(summaryPrompt)
          },
          session_id: session.contentSessionId,
          parent_tool_use_id: null,
          isSynthetic: true
        };
        if (!(await this.awaitObserverAnswer(session, pacer, answeredBeforeSend, activeResponseContext))) return;
      }
    }
  }

  private async awaitObserverAnswer(
    session: ActiveSession,
    pacer: ObserverResponsePacer,
    answeredBeforeSend: number,
    turn: ClaudeTurn,
  ): Promise<boolean> {
    const stallMs = this.responseStallMs();
    const outcome = await pacer.waitForAnswer(answeredBeforeSend, session.abortController.signal, stallMs);
    if (outcome === 'answered') return !session.abortController.signal.aborted;
    if (outcome === 'stalled') {
      logger.warn('SDK', 'Observer prompt went unanswered; preserving the claimed batch and stopping this generation', {
        sessionId: session.sessionDbId,
        waitedMs: stallMs,
        claimed: session.claimedMessageIds.length,
      });
      session.abortReason = 'transport:response_stall';
      settleLiveSend(turn);
      try {
        session.abortController.abort();
      } catch {
      }
      await this.sessionManager.resetProcessingToPending(session.sessionDbId);
    }
    return false;
  }

  private getModelId(): string {
    const settingsPath = paths.settings();
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    return resolveTierAlias(settings.MEMINDEX_MODEL, settings);
  }

  private getSummaryModelId(): string {
    const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
    return resolveSummaryTierModel(resolveTierAlias(settings.MEMINDEX_MODEL, settings), settings);
  }
}
