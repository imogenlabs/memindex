import { isObserverEnabled } from '../../shared/note-writer-switches.js';
import { assistantText } from '../../shared/assistant-text.js';
export { assistantText } from '../../shared/assistant-text.js';
import { createHash } from 'crypto';
import { DatabaseManager } from './DatabaseManager.js';
import { SessionManager } from './SessionManager.js';
import { logger } from '../../utils/logger.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import {
  buildInitPrompt,
  buildObservationPromptParts,
  renderObservationPrompt,
  type ObservationPromptParts,
  buildSummaryPrompt,
  buildContinuationPrompt,
  splitFramingPrompt,
} from '../../sdk/prompts.js';
import type { ActiveSession, ConversationMessage, PendingMessageWithId } from '../worker-types.js';
import { ModeManager } from '../domain/ModeManager.js';
import type { ModeConfig } from '../domain/types.js';
import { resolveSummaryTierModel } from './model-aliases.js';
import { accumulateObserverUsage, observerUsageLogFields } from './observer-usage.js';
import { DEADLINE_EXCEEDED_CODE, PAID_SEND_BUDGET_EXHAUSTED_CODE, isClassified, paidSendOutcomeOf, type ClassifiedProviderError } from './provider-errors.js';
import { paidSendBudgetForClaimedBatch, type PaidSendBudget } from './paid-send-budget.js';
import {
  shouldRecycleConversation,
  describeGenerationUsage,
  resolveConversationMaxChars,
  windowAwareConversationMaxChars,
} from '../../shared/observer-recycle.js';
import { resolveContextWindowTokens, observationFieldMaxChars, resolveObserverMaxOutputTokens } from './context-window.js';
import { recycleObserverConversation, loadSessionStartContext, openObserverGeneration, observesBarePrompts } from './session/recycle-conversation.js';
import { optimizeObservationFields, buildFieldCompressionPrompt, type CompressedField } from './field-optimizer.js';
import { resolveFieldOptimizeTimeoutMs } from './retry.js';

import {
  processAgentResponse,
  snapshotResponseContext,
  takeObserverSchemaReminder,
  isAbortError,
  type WorkerRef
} from './agents/index.js';

export interface ProviderQueryResult {
  content: string;
  tokensUsed?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  costUsd?: number;
  servedModel?: string;
  finishReason?: string;
}

export interface ObserverRequestLabel {
  kind: 'init' | 'observation' | 'summary' | 'field_compression';
  sessionId: string;
  generationId?: string;
}

export function anonymousSessionId(contentSessionId: string): string {
  return createHash('sha256').update(`memindex observed session:${contentSessionId}`).digest('hex');
}

function generationLabel(session: ActiveSession, kind: ObserverRequestLabel['kind']): ObserverRequestLabel {
  return {
    kind,
    sessionId: anonymousSessionId(session.contentSessionId),
    generationId: session.observerGenerationId,
  };
}

const OBSERVER_KICKOFF = 'Start observing the primary session.';

export interface OpenAIChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

const EMPTY_HISTORY_FALLBACK = '(context unavailable)';

export abstract class OpenAICompatibleProvider<TConfig extends { apiKey: string; model: string }> {
  protected dbManager: DatabaseManager;
  protected sessionManager: SessionManager;

  protected abstract readonly providerName: string;
  protected abstract readonly syntheticIdPrefix: string;
  protected abstract readonly forwardEmptyMessageResponse: boolean;

  constructor(dbManager: DatabaseManager, sessionManager: SessionManager) {
    this.dbManager = dbManager;
    this.sessionManager = sessionManager;
  }

  protected abstract getConfig(): TConfig;

  protected abstract missingApiKeyError(): Error;

  protected requiresApiKey(_config: TConfig): boolean {
    return true;
  }

  protected abstract query(
    history: ConversationMessage[],
    config: TConfig,
    signal?: AbortSignal,
    perAttemptTimeoutMs?: number,
    paidSendBudget?: PaidSendBudget,
    label?: ObserverRequestLabel,
  ): Promise<ProviderQueryResult>;

  async queryText(history: ConversationMessage[], signal?: AbortSignal): Promise<ProviderQueryResult> {
    signal?.throwIfAborted();
    const config = this.getConfig();
    if (this.requiresApiKey(config) && !config.apiKey) throw this.missingApiKeyError();
    const result = await this.query(history, config, signal);
    signal?.throwIfAborted();
    if (!result.content.trim()) throw new Error(`${this.providerName} returned no answer`);
    return result;
  }

  private async compressField(
    text: string,
    budgetChars: number,
    config: TConfig,
    signal: AbortSignal,
    deadlineMs?: number,
    label?: ObserverRequestLabel,
  ): Promise<CompressedField | null> {
    const result = await this.query(
      [{ role: 'user', content: buildFieldCompressionPrompt(text, budgetChars) }],
      config,
      signal,
      deadlineMs,
      undefined,
      label,
    );
    if (!result.content) return null;
    return { text: result.content, truncated: result.finishReason === 'length' || result.finishReason === 'MAX_TOKENS' };
  }

  protected fieldCompressionMaxOutputTokens(): number | undefined {
    return resolveObserverMaxOutputTokens();
  }

  protected abstract estimateTokens(text: string): number;

  protected abstract buildLastUsage(result: ProviderQueryResult): ActiveSession['lastUsage'];

  protected prepareSessionExtras(_session: ActiveSession, _config: TConfig): void {}

  protected anchorFraming(history: ConversationMessage[]): { system: string | null; turns: ConversationMessage[] } {
    const first = history[0];
    if (!first?.framing) {
      return { system: null, turns: history };
    }
    const { instructions, userRequest } = splitFramingPrompt(first.content);
    return {
      system: instructions,
      turns: [{ role: 'user', content: userRequest ?? OBSERVER_KICKOFF }, ...history.slice(1)],
    };
  }

  protected conversationToOpenAIMessages(history: ConversationMessage[]): OpenAIChatMessage[] {
    const { system, turns } = this.anchorFraming(history);
    const anchor: OpenAIChatMessage[] = system ? [{ role: 'system', content: system }] : [];

    let newestNonEmptyContent: string | null = null;
    for (const msg of turns) {
      const trimmed = msg.content.trim();
      if (trimmed.length > 0) {
        newestNonEmptyContent = trimmed;
      }
    }

    const messages: OpenAIChatMessage[] = [];
    for (const msg of turns) {
      const trimmed = msg.content.trim();
      if (!trimmed) {
        continue;
      }

      const role = msg.role === 'assistant' ? 'assistant' : 'user';
      if (messages.length === 0 && role === 'assistant') {
        continue;
      }

      const previous = messages[messages.length - 1];
      if (previous?.role === role) {
        previous.content = `${previous.content}\n\n${msg.content}`;
      } else {
        messages.push({ role, content: msg.content });
      }
    }

    if (messages.length === 0) {
      return [...anchor, {
        role: 'user',
        content: newestNonEmptyContent ?? EMPTY_HISTORY_FALLBACK,
      }];
    }

    return [...anchor, ...messages];
  }

  protected resolveContextWindow(config: TConfig): Promise<number> {
    return resolveContextWindowTokens('openrouter', config.model);
  }

  protected conversationMaxChars(session: ActiveSession): number {
    return windowAwareConversationMaxChars(
      resolveConversationMaxChars(
        SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS
      ),
      session.observerContextWindowTokens,
    );
  }

  async startSession(session: ActiveSession, worker?: WorkerRef): Promise<void> {
    if (!isObserverEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) {
      await this.sessionManager.clearPendingForSession(session.sessionDbId);
      return;
    }
    const config = this.getConfig();
    const { apiKey, model } = config;
    session.lastModelId = model;
    this.prepareSessionExtras(session, config);

    if (!apiKey && this.requiresApiKey(config)) {
      throw this.missingApiKeyError();
    }

    if (!session.memorySessionId) {
      const persistedMemorySessionId = this.dbManager.getSessionById(session.sessionDbId).memory_session_id;
      const syntheticIdPrefix = `${this.syntheticIdPrefix}-${session.contentSessionId}-`;

      if (persistedMemorySessionId?.startsWith(syntheticIdPrefix)) {
        session.memorySessionId = persistedMemorySessionId;
        logger.info('SESSION', `MEMORY_ID_REUSED | sessionDbId=${session.sessionDbId} | provider=${this.providerName}`);
      } else {
        const syntheticMemorySessionId = `${syntheticIdPrefix}${Date.now()}`;
        session.memorySessionId = syntheticMemorySessionId;
        this.dbManager.getSessionStore().updateMemorySessionId(session.sessionDbId, syntheticMemorySessionId);
        logger.info('SESSION', `MEMORY_ID_GENERATED | sessionDbId=${session.sessionDbId} | provider=${this.providerName}`);
      }
    }

    session.observerContextWindowTokens = await this.resolveContextWindow(config);

    const mode = ModeManager.getInstance().getActiveMode();
    const priorContext = await loadSessionStartContext(session);
    const initPrompt = session.lastPromptNumber <= 1
      ? buildInitPrompt(session.project, session.contentSessionId, session.userPrompt, mode, priorContext)
      : buildContinuationPrompt(session.userPrompt, session.lastPromptNumber, session.contentSessionId, mode, priorContext);

    openObserverGeneration(session, initPrompt);

    if (observesBarePrompts()) {
      try {
        session.lastPromptSentAt = Date.now();
        session.lastGeneratorSource = 'init';
        const initResponse = await this.queryObserverTurn(session, config, undefined, 'init');
        this.handleInitResponse(initResponse, session, model);
      } catch (error: unknown) {
        if (await this.recycleOnContextOverflow(error, session, worker)) return;
        if (isClassified(error)) {
          logger.debug('SDK', `${this.providerName} init query failed`, { sessionId: session.sessionDbId, model, kind: error.kind }, error);
        } else if (error instanceof Error) {
          logger.error('SDK', `${this.providerName} init query failed`, { sessionId: session.sessionDbId, model }, error);
        } else {
          logger.error('SDK', `${this.providerName} init query failed with non-Error`, { sessionId: session.sessionDbId, model }, new Error(String(error)));
        }
        return this.handleSessionError(error, session, worker);
      }
    }

    try {
      await this.runMessageLoop(session, worker, config, mode);
    } catch (error: unknown) {
      if (await this.recycleOnContextOverflow(error, session, worker)) return;
      if (isClassified(error)) {
        logger.debug('SDK', `${this.providerName} message loop failed`, { sessionId: session.sessionDbId, model, kind: error.kind }, error);
      } else if (error instanceof Error) {
        logger.error('SDK', `${this.providerName} message loop failed`, { sessionId: session.sessionDbId, model }, error);
      } else {
        logger.error('SDK', `${this.providerName} message loop failed with non-Error`, { sessionId: session.sessionDbId, model }, new Error(String(error)));
      }
      return this.handleSessionError(error, session, worker);
    }

    const sessionDuration = Date.now() - session.startTime;
    logger.success('SDK', `${this.providerName} agent completed`, {
      sessionId: session.sessionDbId,
      duration: `${(sessionDuration / 1000).toFixed(1)}s`,
      historyLength: session.conversationHistory.length,
      ...observerUsageLogFields(session)
    });
  }

  private async runMessageLoop(
    session: ActiveSession,
    worker: WorkerRef | undefined,
    config: TConfig,
    mode: ModeConfig
  ): Promise<void> {
    let lastCwd: string | undefined;

    for await (const message of this.sessionManager.getMessageIterator(session.sessionDbId)) {
      session.pendingAgentId = message.agentId ?? null;
      session.pendingAgentType = message.agentType ?? null;

      if (message.cwd) {
        lastCwd = message.cwd;
      }
      const originalTimestamp = session.earliestPendingTimestamp;

      if (message.type === 'observation') {
        await this.processObservationMessage(session, message, worker, config, originalTimestamp, lastCwd);
      } else if (message.type === 'summarize') {
        await this.processSummaryMessage(session, message, worker, config, mode, originalTimestamp, lastCwd);
      }
    }
  }

  private handleInitResponse(
    initResponse: ProviderQueryResult,
    session: ActiveSession,
    model: string
  ): void {
    accumulateObserverUsage(session, initResponse);

    if (!initResponse.content && !this.forwardEmptyMessageResponse) {
      logger.error('SDK', `Empty ${this.providerName} init response - session may lack context`, {
        sessionId: session.sessionDbId, model
      });
      return;
    }

    session.conversationHistory.push({ role: 'assistant', content: initResponse.content || '' });
  }

  protected readonly rejectAbortedObservation: boolean = false;

  protected observationTurnPrompt(_session: ActiveSession, _message: PendingMessageWithId, prompt: ObservationPromptParts): string {
    return renderObservationPrompt(prompt);
  }

  private async processObservationMessage(
    session: ActiveSession,
    message: PendingMessageWithId,
    worker: WorkerRef | undefined,
    config: TConfig,
    originalTimestamp: number | null,
    lastCwd: string | undefined
  ): Promise<void> {
    if (!session.memorySessionId) {
      throw new Error('Cannot process observations: memorySessionId not yet captured. This session may need to be reinitialized.');
    }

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

    const responseContext = {
      ...snapshotResponseContext(session),
      promptNumber: message.prompt_number ?? session.lastPromptNumber,
    };
    const fieldMaxChars = observationFieldMaxChars(session.observerContextWindowTokens);
    const optimized = await optimizeObservationFields(
      { toolInput: message.tool_input, toolOutput: message.tool_response },
      (text, budgetChars, signal, deadlineMs) => this.compressField(
        text, budgetChars, config, AbortSignal.any([signal, session.abortController.signal]),
        deadlineMs, generationLabel(session, 'field_compression'),
      ),
      { sessionDbId: session.sessionDbId, toolName: message.tool_name },
      fieldMaxChars,
      resolveFieldOptimizeTimeoutMs,
      session.observerContextWindowTokens,
      () => this.fieldCompressionMaxOutputTokens(),
    );
    session.abortController.signal.throwIfAborted();

    const obsPrompt = buildObservationPromptParts({
      id: 0,
      tool_name: message.tool_name!,
      tool_input: JSON.stringify(optimized.toolInput),
      tool_output: JSON.stringify(optimized.toolOutput),
      created_at_epoch: originalTimestamp ?? Date.now(),
      cwd: message.cwd
    }, fieldMaxChars, takeObserverSchemaReminder(session));

    const turnPrompt = this.observationTurnPrompt(session, message, obsPrompt);
    if (this.rejectAbortedObservation) session.abortController.signal.throwIfAborted();
    session.conversationHistory.push({ role: 'user', content: turnPrompt });

    session.lastPromptSentAt = Date.now();
    session.lastGeneratorSource = 'ingest';
    const obsResponse = await this.queryObserverTurn(session, config, paidSendBudgetForClaimedBatch(session), 'observation');

    accumulateObserverUsage(session, obsResponse);
    this.recordMeasuredContext(session, obsResponse);
    session.lastUsage = this.buildLastUsage(obsResponse);
    const tokensUsed = obsResponse.tokensUsed || 0;
    if (this.rejectAbortedObservation) session.abortController.signal.throwIfAborted();

    if (obsResponse.content || this.forwardEmptyMessageResponse) {
      session.lastFinishReason = obsResponse.finishReason ?? null;
      await processAgentResponse(
        obsResponse.content || '', session, this.dbManager, this.sessionManager,
        worker, tokensUsed, originalTimestamp, this.providerName, lastCwd, obsResponse.servedModel ?? config.model, responseContext
      );
    } else {
      logger.warn('SDK', `Empty ${this.providerName} observation response, leaving queue intact`, {
        sessionId: session.sessionDbId
      });
    }
  }

  private async processSummaryMessage(
    session: ActiveSession,
    message: { last_assistant_message?: string; user_prompt?: string; prompt_number?: number },
    worker: WorkerRef | undefined,
    config: TConfig,
    mode: ModeConfig,
    originalTimestamp: number | null,
    lastCwd: string | undefined
  ): Promise<void> {
    if (!session.memorySessionId) {
      throw new Error('Cannot process summary: memorySessionId not yet captured. This session may need to be reinitialized.');
    }
    const summaryPrompt = buildSummaryPrompt({
      id: session.sessionDbId,
      memory_session_id: session.memorySessionId,
      project: session.project,
      user_prompt: message.user_prompt ?? session.userPrompt,
      last_assistant_message: message.last_assistant_message || ''
    }, mode);
    const responseContext = {
      ...snapshotResponseContext(session),
      promptNumber: message.prompt_number ?? session.lastPromptNumber,
    };

    session.conversationHistory.push({ role: 'user', content: summaryPrompt });

    session.lastPromptSentAt = Date.now();
    session.lastGeneratorSource = 'summarize';
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const summaryModel = resolveSummaryTierModel(config.model, settings);
    const summaryConfig = summaryModel === config.model ? config : { ...config, model: summaryModel };
    if (summaryConfig !== config) {
      logger.debug('SESSION', 'Tier routing: summary model', {
        sessionId: session.sessionDbId, model: summaryModel
      });
    }
    const summaryResponse = await this.queryObserverTurn(session, summaryConfig, paidSendBudgetForClaimedBatch(session), 'summary');

    accumulateObserverUsage(session, summaryResponse);
    this.recordMeasuredContext(session, summaryResponse);
    session.lastUsage = this.buildLastUsage(summaryResponse);
    const tokensUsed = summaryResponse.tokensUsed || 0;

    if (summaryResponse.content || this.forwardEmptyMessageResponse) {
      session.lastFinishReason = summaryResponse.finishReason ?? null;
      await processAgentResponse(
        summaryResponse.content || '', session, this.dbManager, this.sessionManager,
        worker, tokensUsed, originalTimestamp, this.providerName, lastCwd, summaryResponse.servedModel ?? summaryConfig.model, responseContext
      );
    } else {
      logger.warn('SDK', `Empty ${this.providerName} summary response, leaving queue intact`, {
        sessionId: session.sessionDbId
      });
    }
  }

  private async queryObserverTurn(
    session: ActiveSession,
    config: TConfig,
    paidSendBudget: PaidSendBudget | undefined,
    kind: ObserverRequestLabel['kind'],
  ): Promise<ProviderQueryResult> {
    try {
      return await this.query(
        session.conversationHistory, config, undefined, undefined, paidSendBudget, generationLabel(session, kind),
      );
    } catch (error: unknown) {
      if (!isClassified(error) || paidSendOutcomeOf(error) !== 'output_failure') throw error;
      logger.warn('SDK', `${this.providerName} answered with unusable output; passing an empty reply on, not resending`, {
        sessionId: session.sessionDbId,
        claimedMessageIds: [...session.claimedMessageIds],
        code: error.code,
        message: error.message,
        clientAttemptId: error.clientAttemptId ?? paidSendBudget?.clientAttemptId,
        paidSendsSpent: paidSendBudget?.spentPaidSends,
      });
      return { content: '' };
    }
  }

  private recordMeasuredContext(session: ActiveSession, result: ProviderQueryResult): void {
    if (typeof result.inputTokens === 'number' && result.inputTokens > 0) {
      session.lastContextTokens = result.inputTokens;
    }
  }

  private async recycleOnContextOverflow(
    error: unknown,
    session: ActiveSession,
    worker: WorkerRef | undefined,
  ): Promise<boolean> {
    if (!isClassified(error) || error.kind !== 'context_overflow') return false;
    await recycleObserverConversation(
      session,
      this.sessionManager,
      worker,
      'refused',
      `${this.providerName} refused the request as too long: ${error.message}`,
    );
    return true;
  }

  private preservingAbortReason(error: ClassifiedProviderError): string | null {
    switch (error.kind) {
      case 'quota_exhausted':
        return `quota:${error.kind}`;
      case 'rate_limit':
        return `rate_limit:${error.kind}`;
      case 'auth_invalid':
        return `auth:${error.kind}`;
      case 'transient':
        return error.code === DEADLINE_EXCEEDED_CODE || error.code === PAID_SEND_BUDGET_EXHAUSTED_CODE
          ? `transport:${error.code}`
          : `transport:${error.kind}`;
      default:
        return null;
    }
  }

  protected handleSessionError(error: unknown, session: ActiveSession, _worker?: WorkerRef): never {
    if (isAbortError(error)) {
      logger.warn('SDK', `${this.providerName} agent aborted`, {
        sessionId: session.sessionDbId,
        ...observerUsageLogFields(session)
      });
      throw error;
    }

    if (isClassified(error)) {
      const preserving = this.preservingAbortReason(error);
      if (preserving !== null) {
        session.abortReason = preserving;
        try {
          session.abortController.abort();
        } catch {
        }
        logger.warn('SDK', `${this.providerName} paused on ${error.kind}; preserving buffered work`, {
          sessionId: session.sessionDbId,
          kind: error.kind,
          ...(error.code ? { code: error.code } : {}),
          ...observerUsageLogFields(session)
        });
      }

      logger.debug('SDK', `${this.providerName} agent error`, {
        sessionDbId: session.sessionDbId,
        kind: error.kind,
        ...observerUsageLogFields(session)
      }, error);
    } else {
      logger.failure('SDK', `${this.providerName} agent error`, {
        sessionDbId: session.sessionDbId,
        ...observerUsageLogFields(session)
      }, error instanceof Error ? error : new Error(String(error)));
    }
    throw error;
  }

}
