import { logger } from '../../../utils/logger.js';
import type { ActiveSession } from '../../worker-types.js';
import type { WorkerService } from '../../worker-service.js';
import type { SessionManager } from '../SessionManager.js';
import type { ClaudeProvider } from '../ClaudeProvider.js';
import type { GeminiProvider } from '../GeminiProvider.js';
import type { OpenRouterProvider } from '../OpenRouterProvider.js';
import type { OpenAICompatProvider } from '../OpenAICompatProvider.js';
import type { CodexProvider } from '../CodexProvider.js';
import type { SessionCompletionHandler } from './SessionCompletionHandler.js';
import { routeAroundUnservableProvider, type SelectableProvider } from '../provider-dispatch.js';
import { handleGeneratorExit } from './GeneratorExitHandler.js';
import { normalizeAbortReason, PROVIDER_SWITCH_BOUNDARY_ABORT_REASON } from './abort-reason.js';
import {
  MAX_CONSECUTIVE_STALL_RESUMES,
  RESPONSE_STALL_RESUME_DELAY_MS,
  planRateLimitResume,
  planResponseStallResume,
} from './response-pacer.js';
import { telemetryBuffer } from '../../telemetry/buffer.js';
import { observerUsageLogFields } from '../observer-usage.js';
import { AMBIGUOUS_QUOTA_MESSAGE, CLAUDE_LOGIN_UNREADABLE_CODE, recordObserverFailure } from '../../../shared/observer-health.js';
import { explainQuotaAbort, globalRateLimitStore } from '../RateLimitStore.js';
import {
  CODEX_CLI_SETUP_REMEDIATION,
  recordClaudeSetupRequired,
  recordCodexCliSetupRequired,
} from '../../../shared/dependency-health.js';
import {
  releaseQuotaProbe,
  recordAuthCooldown,
  recordQuotaExhausted,
  QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS,
} from '../../../shared/quota-cooldown.js';
import {
  CODEX_COOLDOWN_REFUSAL_CODE,
  DEADLINE_EXCEEDED_CODE,
  isClassified,
  describeProviderError,
  type ClassifiedProviderError,
} from '../provider-errors.js';

export interface GeneratorRunnerDependencies {
  sessionManager: SessionManager;
  sdkAgent: ClaudeProvider;
  geminiAgent: GeminiProvider;
  openRouterAgent: OpenRouterProvider;
  codexAgent?: CodexProvider;
  openAICompatAgent?: OpenAICompatProvider;
  workerService: WorkerService;
  completionHandler: SessionCompletionHandler;
  ensureGeneratorRunning: (sessionDbId: number, source: string) => Promise<void>;
  maybeSelfHealStaleClaudeSpawn: (error: unknown, source: string, sessionDbId: number) => boolean;
}

function recordDeadlineExpiry(
  provider: SelectableProvider,
  session: ActiveSession,
  error: unknown,
  sessionManager: SessionManager,
): void {
  if (!isClassified(error) || error.code !== DEADLINE_EXCEEDED_CODE) return;
  if (sessionManager.getSession(session.sessionDbId) !== session) return;
  recordObserverFailure(provider, {
    message: error.message,
    kind: error.kind,
    code: error.code,
    action: error.action,
  });
}

export const OBSERVER_TEXT_QUOTA_MESSAGE = 'The observer replied that its usage allowance is exhausted';

export function quotaPauseForExit(
  provider: string,
  reason: string | null | undefined,
  profile?: string,
  credentialKey?: string,
): { kind: 'quota_guard' | 'quota_exhausted'; message: string } {
  if (reason === 'quota:observer_text') {
    return { kind: 'quota_exhausted', message: OBSERVER_TEXT_QUOTA_MESSAGE };
  }
  const kind = (reason ?? '').split(':')[2];
  if (provider === 'claude' && (kind === 'quota_guard' || kind === 'quota_exhausted')) {
    const explained = explainQuotaAbort(reason, globalRateLimitStore, Date.now(), profile, credentialKey);
    if (explained?.kind === kind) return explained;
    return kind === 'quota_guard'
      ? { kind, message: 'Memory capture paused by the Claude usage reserve guard.' }
      : { kind, message: 'Claude rejected the request because a usage allowance is exhausted.' };
  }
  return { kind: 'quota_exhausted', message: AMBIGUOUS_QUOTA_MESSAGE };
}

export async function startGeneratorWithProvider(
  session: ActiveSession | undefined,
  provider: SelectableProvider,
  source: string,
  quotaProbeClaimId: number | null,
  deps: GeneratorRunnerDependencies,
): Promise<void> {
  const { sessionManager, sdkAgent, geminiAgent, openRouterAgent, codexAgent, openAICompatAgent, workerService,
    completionHandler, ensureGeneratorRunning, maybeSelfHealStaleClaudeSpawn } = deps;
  if (!session) return;

  if (session.stallResumeTimer !== undefined) {
    clearTimeout(session.stallResumeTimer);
    session.stallResumeTimer = undefined;
  }
  if (session.scheduledResumeTimer !== undefined) {
    clearTimeout(session.scheduledResumeTimer);
    session.scheduledResumeTimer = undefined;
  }
  session.pausedReason = null;
  session.providerSwitchPending = false;

  if (session.abortController.signal.aborted) {
    logger.debug('SESSION', 'Resetting aborted AbortController before starting generator', {
      sessionId: session.sessionDbId
    });
    session.abortController = new AbortController();
  }

  const agent = provider === 'codex'
    ? codexAgent
    : provider === 'openrouter'
      ? openRouterAgent
      : provider === 'gemini'
        ? geminiAgent
        : provider === 'openai-compatible'
          ? openAICompatAgent
          : sdkAgent;
  const agentName = provider === 'codex'
    ? 'Codex'
    : provider === 'openrouter'
      ? 'OpenRouter'
      : provider === 'gemini'
        ? 'Gemini'
        : provider === 'openai-compatible'
          ? 'OpenAI-compatible'
          : 'Claude SDK';
  if (!agent) throw new Error(`${agentName} provider is not configured`);

  const actualQueueDepth = sessionManager.getMessageBuffer().getPendingCount(session.sessionDbId);

  logger.info('SESSION', `Generator auto-starting (${source}) using ${agentName}`, {
    sessionId: session.sessionDbId,
    queueDepth: actualQueueDepth,
    historyLength: session.conversationHistory.length
  });

  session.stallResumesExhaustedAt = undefined;
  session.currentProvider = provider;
  session.lastGeneratorActivity = Date.now();
  session.lastGeneratorSource = source;

  const myController = session.abortController;

  let skipGeneratorExitFinalization = false;
  let failureBooked = false;
  let scheduledResume: { afterMs: number; source: string } | null = null;
  let generatorPromise: Promise<void>;

  generatorPromise = agent.startSession(session, workerService)
    .catch(async error => {
      const classified = isClassified(error) ? error : null;
      if (myController.signal.aborted && !classified) {
        logger.debug('HTTP', 'Generator catch: ignoring error after abort', { sessionId: session.sessionDbId });
        return;
      }

      const errorMsg = error instanceof Error ? error.message : String(error);
      if (provider === 'claude' && isClassified(error) && error.kind === 'setup_required') {
        skipGeneratorExitFinalization = true;
        session.pausedReason = 'setup_required';
        recordClaudeSetupRequired(error);
        maybeSelfHealStaleClaudeSpawn(error, source, session.sessionDbId);
        logger.warn('SESSION', 'Claude generator start requires setup; future Claude starts will be skipped until repaired', {
          sessionId: session.sessionDbId,
          provider,
          error: error.message,
        });
        return;
      }
      if (provider === 'codex' && isClassified(error) && error.kind === 'setup_required') {
        skipGeneratorExitFinalization = true;
        session.pausedReason = 'setup_required';
        if (error.code !== CODEX_COOLDOWN_REFUSAL_CODE) {
          recordCodexCliSetupRequired(error.message, error.action);
          recordObserverFailure(provider, {
            message: error.message,
            kind: error.kind,
            code: error.code,
            action: error.action ?? CODEX_CLI_SETUP_REMEDIATION,
          });
        }
        logger.warn('SESSION', 'Codex generator requires setup; future Codex starts will be skipped until repaired', {
          sessionId: session.sessionDbId,
          provider,
          error: error.message,
        });
        return;
      }

      if (errorMsg.includes('code 143') || errorMsg.includes('signal SIGTERM')) {
        logger.warn('SESSION', 'Generator killed by external signal', {
          sessionId: session.sessionDbId,
          provider,
          error: errorMsg
        });
        myController.abort();
        return;
      }

      failureBooked = true;

      if (classified?.kind === 'transient' && myController.signal.aborted) {
        recordDeadlineExpiry(provider, session, classified, sessionManager);
        const pauseContext = {
          sessionId: session.sessionDbId,
          provider,
          ...(classified.requestId ? { requestId: classified.requestId } : {}),
        };
        const pauseLine = 'Observer paused on a transient provider failure; buffered work kept';
        if (classified.action && classified.code !== DEADLINE_EXCEEDED_CODE) {
          logger.warn('SESSION', pauseLine, pauseContext, describeProviderError(classified));
        } else {
          logger.debug('SESSION', pauseLine, pauseContext, describeProviderError(classified));
        }
        const fallback = routeAroundUnservableProvider(provider, classified.message, 'unavailable', session.observerProfile, session.observerCredential);
        if (fallback !== null) {
          logger.warn('SESSION', 'Provider unavailable after its retries; buffered work moves to the fallback', {
            ...pauseContext,
            fallback,
          }, describeProviderError(classified));
          scheduledResume = { afterMs: 0, source: 'provider-fallback' };
        }
      } else if (classified?.code === CODEX_COOLDOWN_REFUSAL_CODE) {
        logger.debug('SESSION', 'Observer request withheld while the Codex breaker is armed', {
          sessionId: session.sessionDbId,
          provider,
          kind: classified.kind,
        });
      } else if (classified) {
        logger.error('SESSION', 'Observer failed', {
          sessionId: session.sessionDbId,
          provider,
          kind: classified.kind,
          ...(classified.code ? { code: classified.code } : {}),
          ...(classified.requestId ? { requestId: classified.requestId } : {}),
          ...observerUsageLogFields(session),
        }, describeProviderError(classified));
        scheduledResume = bookClassifiedFailure(session, provider, classified);
      } else {
        logger.error('SESSION', 'Generator failed', {
          sessionId: session.sessionDbId,
          provider,
          error: errorMsg,
          ...observerUsageLogFields(session),
        }, error);
        recordObserverFailure(provider, errorMsg);
      }

      if (!myController.signal.aborted) {
        telemetryBuffer.record('session_compressed', session.sessionDbId, {
          outcome: 'error',
          provider,
          model: session.lastModelId ?? 'unknown',
          error_category: 'provider_error',
          hook: session.lastGeneratorSource,
          ide: session.platformSource,
          observed_model: session.observedModel,
          observed_billing: session.observedBilling,
        });
      }
    })
    .finally(async () => {
      if (skipGeneratorExitFinalization) {
        sessionManager.clearTransportResume(session.sessionDbId);
        if (session.generatorPromise === generatorPromise) {
          session.generatorPromise = null;
        }
        if (session.currentProvider === provider) {
          session.currentProvider = null;
        }
        releaseQuotaProbe(provider, quotaProbeClaimId);
        return;
      }

      const reason = session.abortReason ?? null;
      session.abortReason = null;
      const normalizedReason = normalizeAbortReason(reason);
      if (normalizedReason === 'quota' && !failureBooked) {
        const pause = quotaPauseForExit(provider, reason, session.observerProfile, session.observerCredential?.key);
        recordQuotaExhausted(provider, pause.message, reason?.split(':')[1], undefined, session.observerProfile, undefined, session.observerCredential);
        recordObserverFailure(provider, pause);
      }
      if (reason === 'rate_limit:observer_text' && !failureBooked) {
        const message = 'The observer replied that the provider rate limited the request (429)';
        if (routeAroundUnservableProvider(provider, message, 'rate_limit', session.observerProfile, session.observerCredential) !== null) {
          scheduledResume = { afterMs: 0, source: 'provider-fallback' };
        } else {
          recordQuotaExhausted(provider, message, 'rate_limit', undefined, session.observerProfile, undefined, session.observerCredential);
        }
        recordObserverFailure(provider, { message, kind: 'rate_limit' });
      }
      if (reason === 'auth:observer_verification_hold' && provider === 'claude' && !failureBooked) {
        recordObserverFailure(provider, {
          message: 'Claude Code cannot receive replies until the account verification hold is resolved',
          kind: 'auth_invalid',
          action: 'Complete the account check in the Anthropic Verification Portal, then retry the preserved work',
        });
      }
      if (reason === 'auth:observer_text' && provider === 'claude' && !failureBooked) {
        const unreadableLoginReason = session.unusableClaudeLoginReason;
        recordObserverFailure(provider, unreadableLoginReason ? {
          message: `MemIndex could not read your Claude Code login: ${unreadableLoginReason}`,
          kind: 'auth_invalid',
          code: CLAUDE_LOGIN_UNREADABLE_CODE,
          action: 'Run /login if `claude auth status` says logged out. If signed in, check CLAUDE_CONFIG_DIR / CLAUDE_SECURESTORAGE_CONFIG_DIR: run `claude setup-token` and put the token in ~/.memindex/.env as CLAUDE_CODE_OAUTH_TOKEN',
        } : {
          message: 'Claude Code reported the observer as signed out',
          kind: 'auth_invalid',
          action: 'Run /login in Claude Code (or `claude auth login` in a terminal) to refresh the observer credentials',
        });
      }
      const claudeStandInSignedOut = provider === 'claude' && session.fallbackFrom != null && !failureBooked
        && (reason === 'auth:observer_text' || reason === 'auth:observer_org_policy' || reason === 'auth:observer_verification_hold');
      if (claudeStandInSignedOut) {
        recordAuthCooldown('claude', 'Claude Code refused the fallback observer', session.observerProfile, session.observerCredential);
      }
      if (reason === 'auth:observer_org_policy' && provider === 'claude' && !failureBooked) {
        recordObserverFailure(provider, {
          message: 'Your organization has disabled Claude subscription access for Claude Code',
          kind: 'auth_invalid',
          action: 'Set ANTHROPIC_API_KEY in ~/.memindex/.env, or ask your organization admin to enable subscription access',
        });
      }
      if (reason !== null) {
        telemetryBuffer.record('session_compressed', session.sessionDbId, {
          outcome: 'aborted',
          provider,
          model: session.lastModelId ?? 'unknown',
          abort_reason: normalizedReason,
          hook: session.lastGeneratorSource,
          ide: session.platformSource,
          observed_model: session.observedModel,
          observed_billing: session.observedBilling,
        });
      }
      releaseQuotaProbe(provider, quotaProbeClaimId);

      await handleGeneratorExit(session, reason, {
        sessionManager: sessionManager,
        completionHandler: completionHandler,
        resumeGenerator: resumeSource => resumeGeneratorLater(session, 0, resumeSource, ensureGeneratorRunning),
      });

      if (session.fallbackFrom != null && session.pausedReason === 'auth') {
        session.pausedReason = 'provider_switch';
      }

      if (scheduledResume) {
        resumeGeneratorLater(session, scheduledResume.afterMs, scheduledResume.source, ensureGeneratorRunning);
      }
      if (reason === 'overflow:recycle') {
        resumeGeneratorLater(session, 0, 'overflow-recycle', ensureGeneratorRunning);
      }
      // A fresh generation, including a fallback after rejected output, shares
      // the batch's remaining sends. A spent batch is parked and never resent;
      // only work behind it, if any, is resumed.
      const parked = normalizedReason === 'output_retry' || reason === 'transport:response_stall'
        ? sessionManager.parkBatchOnSpentPaidSendBudget?.(session) ?? []
        : [];
      const nothingLeftAfterParking = parked.length > 0
        && sessionManager.getMessageBuffer().getPendingCount(session.sessionDbId) === 0;
      if (normalizedReason === 'output_retry' && !nothingLeftAfterParking) {
        resumeGeneratorLater(session, 0, 'output-retry', ensureGeneratorRunning);
      }
      if (reason === PROVIDER_SWITCH_BOUNDARY_ABORT_REASON) {
        resumeGeneratorLater(session, 0, 'provider-switch', ensureGeneratorRunning);
      }
      if (normalizedReason === 'drift') {
        resumeGeneratorLater(session, 0, 'schema-drift', ensureGeneratorRunning);
      }

      if (reason === 'transport:response_stall' && !nothingLeftAfterParking) {
        const { resume, attempts } = planResponseStallResume(session);
        if (!resume) {
          const newerGeneratorRunning = session.generatorPromise != null && session.generatorPromise !== generatorPromise;
          if (!newerGeneratorRunning) {
            session.stallResumesExhaustedAt = Date.now();
            const buffer = sessionManager.getMessageBuffer();
            const pendingCount = buffer.getPendingCount(session.sessionDbId);
            const parkedCount = buffer.getParkedMessages(session.sessionDbId).length;
            const discarded = sessionManager.discardBufferedWork(session.sessionDbId);
            logger.warn('SESSION', discarded > 0
              ? `Observer went unanswered ${attempts} times in a row; discarded its buffered work`
              : `Observer went unanswered ${attempts} times in a row; its buffered work remains paused`, {
              sessionId: session.sessionDbId,
              consecutiveStalls: attempts,
              maxResumes: MAX_CONSECUTIVE_STALL_RESUMES,
              pendingCount,
              parkedCount,
              discarded,
            });
          }
        } else {
          session.pausedReason = 'response_stall';
          const resume = setTimeout(() => {
            session.stallResumeTimer = undefined;
            void ensureGeneratorRunning(session.sessionDbId, 'response-stall')
              .catch(error => {
                logger.error('SESSION', 'Failed to resume the observer after a response stall', {
                  sessionId: session.sessionDbId,
                }, error instanceof Error ? error : new Error(String(error)));
              });
          }, RESPONSE_STALL_RESUME_DELAY_MS);
          resume.unref?.();
          session.stallResumeTimer = resume;
        }
      }
    });
  session.generatorPromise = generatorPromise;
}

function bookClassifiedFailure(
  session: ActiveSession,
  provider: SelectableProvider,
  error: ClassifiedProviderError,
): { afterMs: number; source: string } | null {
  let resume: { afterMs: number; source: string } | null = null;
  switch (error.kind) {
    case 'quota_exhausted':
      recordQuotaExhausted(provider, error.message, undefined, undefined, session.observerProfile, undefined, session.observerCredential);
      break;
    case 'auth_invalid':
      recordAuthCooldown(provider, error.message, session.observerProfile, session.observerCredential);
      break;
    case 'rate_limit': {
      if (routeAroundUnservableProvider(provider, error.message, 'rate_limit', session.observerProfile, session.observerCredential) !== null) {
        resume = { afterMs: 0, source: 'provider-fallback' };
        break;
      }
      const plan = error.retryAfterMs !== undefined ? planRateLimitResume(session) : null;
      if (plan?.resume && error.retryAfterMs !== undefined) {
        resume = {
          afterMs: Math.min(Math.max(error.retryAfterMs, 0), QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS),
          source: 'rate-limit',
        };
      } else {
        recordQuotaExhausted(provider, error.message, 'rate_limit', undefined, session.observerProfile, undefined, session.observerCredential);
      }
      break;
    }
  }
  recordObserverFailure(provider, {
    message: error.message,
    kind: error.kind,
    code: error.code,
    action: error.action,
    url: error.url,
    requestId: error.requestId,
  });
  return resume;
}

function resumeGeneratorLater(
  session: ActiveSession,
  delayMs: number,
  source: string,
  ensureGeneratorRunning: GeneratorRunnerDependencies['ensureGeneratorRunning'],
): void {
  clearTimeout(session.scheduledResumeTimer);
  const resume = setTimeout(() => {
    session.scheduledResumeTimer = undefined;
    void ensureGeneratorRunning(session.sessionDbId, source)
      .catch(error => {
        logger.error('SESSION', 'Failed to resume the observer', {
          sessionId: session.sessionDbId,
          source,
        }, error instanceof Error ? error : new Error(String(error)));
      });
  }, delayMs);
  resume.unref?.();
  session.scheduledResumeTimer = resume;
}

