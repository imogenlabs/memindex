import { CAPTURE_DISABLED_ABORT_REASON } from './session/abort-reason.js';
import { isObserverEnabled, isSummaryDisabled } from '../../shared/note-writer-switches.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { PrivacyCheckValidator } from './validation/PrivacyCheckValidator.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { DatabaseManager } from './DatabaseManager.js';
import { logger } from '../../utils/logger.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import type { ActiveSession, PendingMessage, PendingMessageWithId, ObservationData } from '../worker-types.js';
import { SessionMessageBuffer, type SummaryOutcome } from './SessionMessageBuffer.js';
import { getSdkProcessForSession, ensureSdkProcessExit, getParkedSlotWaiterCount } from '../../supervisor/process-registry.js';
import { getSupervisor } from '../../supervisor/index.js';
import { telemetryBuffer } from '../telemetry/buffer.js';
import { claudeCredentialFingerprint } from '../../shared/claude-credential-fingerprint.js';
import { MAX_LLM_TIMEOUT_MS, resolveLlmTimeoutMs } from './retry.js';
import { isSimpleTierMessage } from './session/tier-routing.js';
import { PROVIDER_SWITCH_BOUNDARY_ABORT_REASON } from './session/abort-reason.js';
import type { ToolUseDisposition } from '../sqlite/tool-uses.js';
import { SummaryJobStore } from './SummaryJobStore.js';
import { createHash } from 'crypto';

// A sign-in pause is retried on this schedule even when the credential change cannot be seen.
export const AUTH_PAUSE_RECHECK_MS = 30 * 60_000;

export interface TransportResumeClock {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

const defaultTransportResumeClock: TransportResumeClock = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: timer => clearTimeout(timer),
};

export const MAX_TRANSPORT_RESUME_BASE_DELAY_MS = MAX_LLM_TIMEOUT_MS;

export function transportResumeDelayMs(consecutivePauses: number): number {
  const nominalMs = Math.min(
    resolveLlmTimeoutMs() * Math.pow(2, Math.max(0, consecutivePauses - 1)),
    MAX_TRANSPORT_RESUME_BASE_DELAY_MS,
  );
  return Math.floor(nominalMs + Math.random() * nominalMs / 4);
}

type TransportResumeState = { pauses: number; timer?: ReturnType<typeof setTimeout> };
type ReadyTransportResume = {
  sessionDbId: number;
  session: ActiveSession;
  state: TransportResumeState;
};

// The SDK asks for its next input while it is still answering the claimed batch,
// so an empty queue alone does not mean the observer is idle.
export function shouldYieldIdleSlot(claimedCount: number, slotWaiters: number): boolean {
  return claimedCount === 0 && slotWaiters > 0;
}

export class SessionManager {
  private dbManager: DatabaseManager;
  private sessions: Map<number, ActiveSession> = new Map();
  private onPendingMutate?: () => void;
  private summaryJobStore?: SummaryJobStore;
  private readonly buffer = new SessionMessageBuffer(() => this.onPendingMutate?.(), () => this.getSummaryJobStore());
  private generatorStarter: ((sessionDbId: number, source: string) => void | Promise<void>) | null = null;
  private transportResumes = new Map<number, TransportResumeState>();
  private transportResumeReady: ReadyTransportResume[] = [];
  private activeTransportResume: ReadyTransportResume | null = null;
  private deletingSessions = new Set<number>();
  private transportResumeDispositionEpochs = new WeakMap<ActiveSession, number>();
  private readonly summarizeRescues = new Set<number>();

  constructor(
    dbManager: DatabaseManager,
    private readonly transportResumeClock: TransportResumeClock = defaultTransportResumeClock,
  ) {
    this.dbManager = dbManager;
  }

  setOnPendingMutate(cb: () => void): void {
    this.onPendingMutate = cb;
  }

  getSummaryJobStore(): SummaryJobStore | undefined {
    if (!this.summaryJobStore) {
      const db = this.dbManager?.getSessionStore?.()?.db;
      if (db) this.summaryJobStore = new SummaryJobStore(db);
    }
    return this.summaryJobStore;
  }

  replaySummaryJobs(): number[] {
    const restored = new Set<number>();
    const jobs = this.getSummaryJobStore();
    if (!jobs) return [];
    const store = this.dbManager.getSessionStore();
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    for (const job of jobs.unfinished()) {
      const messages = this.buffer.getMessagesByIds(job.session_db_id);
      if (messages.some(message => message.summaryJobKey === job.job_key)) continue;
      const row = this.dbManager.getSessionById(job.session_db_id);
      const message: PendingMessage = JSON.parse(job.message);
      const cwd = row ? store.getSessionCwd(job.session_db_id) : '';
      if (!row || store.isSessionDeleted(row.content_session_id, row.platform_source)
        || !isObserverEnabled(settings) || isSummaryDisabled(settings)
        || (cwd && isProjectExcluded(cwd, settings.MEMINDEX_EXCLUDED_PROJECTS))
        || !PrivacyCheckValidator.checkUserPromptPrivacy(store, row.content_session_id,
          message.prompt_number ?? 0, 'summarize', job.session_db_id, undefined, job.enqueued_at).allow) {
        jobs.complete(job.job_key, 'discarded');
        continue;
      }
      this.initializeSession(job.session_db_id);
      const messageId = this.buffer.enqueue(job.session_db_id, message, job.enqueued_at);
      if (job.state === 'sent' || job.state === 'parked') {
        this.buffer.park(job.session_db_id, [messageId], job.client_attempt_id ?? job.job_key);
      } else restored.add(job.session_db_id);
    }
    return [...restored];
  }

  setGeneratorStarter(starter: (sessionDbId: number, source: string) => void | Promise<void>): void {
    this.generatorStarter = starter;
  }

  private recordDisposition(
    sessionDbId: number,
    messages: readonly PendingMessage[],
    to: ToolUseDisposition,
    from: ReadonlyArray<ToolUseDisposition | null>,
  ): boolean {
    const toolUseIds = messages.map(message => message.toolUseId).filter((id): id is string => !!id);
    const session = this.sessions.get(sessionDbId);
    if (toolUseIds.length === 0 || !session) return true;
    try {
      const store = (this.dbManager as { getSessionStore?: () => ReturnType<DatabaseManager['getSessionStore']> } | null)?.getSessionStore?.();
      store?.setToolUseDisposition?.({ contentSessionId: session.contentSessionId, platformSource: session.platformSource, toolUseIds, to, from });
      return true;
    } catch (error) {
      logger.warn('SESSION', 'Could not record tool use disposition', { sessionId: sessionDbId, to, count: toolUseIds.length },
        error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  private claimForSend(sessionDbId: number, session: ActiveSession, message: PendingMessageWithId): boolean {
    if (this.recordDisposition(sessionDbId, [message], 'sent', [null, 'pending'])) return true;
    session.claimedMessageIds = session.claimedMessageIds.filter(id => id !== message._persistentId);
    this.buffer.unclaim(sessionDbId, message._persistentId);
    return false;
  }

  parkBatchOnSpentPaidSendBudget(session: ActiveSession): number[] {
    const budget = session.paidSendBudget;
    if (!budget || budget.hasRemainingPaidSend()) return [];
    session.paidSendBudget = undefined;
    const parkedMessageIds = this.buffer.park(session.sessionDbId, [...budget.batchMessageIds], budget.clientAttemptId);
    if (parkedMessageIds.length > 0) {
      this.recordDisposition(session.sessionDbId, this.buffer.getMessagesByIds(session.sessionDbId, parkedMessageIds), 'parked', ['pending', 'sent']);
      logger.error('SESSION', 'Batch parked: its paid-send budget is spent, so it is not resent', {
        sessionId: session.sessionDbId,
        parkedMessageIds,
        paidSendsSpent: budget.spentPaidSends,
        maxPaidSends: budget.maxPaidSends,
        clientAttemptId: budget.clientAttemptId,
        pendingCount: this.buffer.getPendingCount(session.sessionDbId),
      });
    }
    return parkedMessageIds;
  }

  resendParkedBatch(sessionDbId: number): number[] {
    const session = this.sessions.get(sessionDbId);
    if (!session || this.deletingSessions.has(sessionDbId)) return [];
    const unparkedMessageIds = this.buffer.unpark(sessionDbId);
    if (unparkedMessageIds.length === 0) return [];
    this.recordDisposition(sessionDbId, this.buffer.getMessagesByIds(sessionDbId, unparkedMessageIds), 'pending', ['parked']);
    logger.warn('SESSION', 'Parked batch returned to the queue by operator request; it will be sent with a fresh paid-send budget', {
      sessionId: sessionDbId,
      unparkedMessageIds,
      pendingCount: this.buffer.getPendingCount(sessionDbId),
    });
    this.generatorStarter?.(sessionDbId, 'resend-parked');
    return unparkedMessageIds;
  }

  scheduleTransportResume(sessionDbId: number): void {
    const session = this.sessions.get(sessionDbId);
    if (!session || this.deletingSessions.has(sessionDbId)) return;
    this.parkBatchOnSpentPaidSendBudget(session);
    if (this.buffer.getPendingCount(sessionDbId) === 0) return;
    if (!this.generatorStarter) {
      logger.error('SESSION', 'Cannot schedule transport resume: generator starter is not attached', { sessionId: sessionDbId });
      return;
    }

    const prior = this.transportResumes.get(sessionDbId);
    if (prior?.timer) this.transportResumeClock.clearTimeout(prior.timer);
    const pauses = (prior?.pauses ?? 0) + 1;
    const delayMs = transportResumeDelayMs(pauses);
    const state: TransportResumeState = { pauses };
    const timer = this.transportResumeClock.setTimeout(() => {
      if (this.transportResumes.get(sessionDbId) !== state || state.timer !== timer) return;
      state.timer = undefined;
      const ready = { sessionDbId, session, state };
      if (!this.canResumeTransport(ready)) {
        this.transportResumes.delete(sessionDbId);
        return;
      }
      this.transportResumeReady.push(ready);
      this.pumpTransportResumes();
    }, delayMs);
    timer.unref?.();
    state.timer = timer;
    this.transportResumes.set(sessionDbId, state);
    logger.warn('SESSION', 'Transport pause: scheduled buffered-work resume', { sessionId: sessionDbId, pauses, delayMs });
  }

  private canResumeTransport(ready: ReadyTransportResume): boolean {
    return this.sessions.get(ready.sessionDbId) === ready.session
      && !this.deletingSessions.has(ready.sessionDbId)
      && this.transportResumes.get(ready.sessionDbId) === ready.state
      && this.buffer.getPendingCount(ready.sessionDbId) > 0;
  }

  private pumpTransportResumes(): void {
    if (this.activeTransportResume) return;
    while (this.transportResumeReady.length > 0) {
      const ready = this.transportResumeReady.shift()!;
      if (!this.canResumeTransport(ready)) continue;
      if (ready.session.generatorPromise) {
        this.rearmAfterRunningGenerator(ready, ready.session.generatorPromise);
        continue;
      }
      this.activeTransportResume = ready;
      void Promise.resolve()
        .then(() => {
          if (!this.canResumeTransport(ready) || this.activeTransportResume !== ready) return;
          return this.generatorStarter?.(ready.sessionDbId, 'transport-resume');
        })
        .catch(error => {
          logger.error('SESSION', 'Failed to resume observer after transport pause', { sessionId: ready.sessionDbId },
            error instanceof Error ? error : new Error(String(error)));
        })
        .then(() => {
          if (this.activeTransportResume !== ready) return;
          const generator = ready.session.generatorPromise;
          if (!generator) {
            this.finishTransportResume(ready);
            return;
          }
          void generator.then(
            () => this.finishTransportResume(ready),
            () => this.finishTransportResume(ready),
          );
        });
      return;
    }
  }

  private rearmAfterRunningGenerator(ready: ReadyTransportResume, running: Promise<void>): void {
    const onSettled = () => {
      if (!this.canResumeTransport(ready) || ready.state.timer) return;
      const current = ready.session.generatorPromise;
      if (current && current !== running) {
        this.rearmAfterRunningGenerator(ready, current);
        return;
      }
      if (current === running) ready.session.generatorPromise = null;
      try {
        this.scheduleTransportResume(ready.sessionDbId);
      } catch (error) {
        logger.error('SESSION', 'Failed to rearm transport resume after hook generator', { sessionId: ready.sessionDbId },
          error instanceof Error ? error : new Error(String(error)));
      }
    };
    void running.then(onSettled, onSettled);
  }

  private finishTransportResume(ready: ReadyTransportResume): void {
    if (this.activeTransportResume !== ready) return;
    this.activeTransportResume = null;
    try {
      if (this.canResumeTransport(ready) && !ready.state.timer
        && !ready.session.generatorPromise) {
        this.scheduleTransportResume(ready.sessionDbId);
      }
    } catch (error) {
      logger.error('SESSION', 'Failed to schedule another transport resume', { sessionId: ready.sessionDbId },
        error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.pumpTransportResumes();
    }
  }

  clearTransportResume(sessionDbId: number): void {
    const session = this.sessions.get(sessionDbId);
    if (session) {
      this.transportResumeDispositionEpochs.set(session,
        (this.transportResumeDispositionEpochs.get(session) ?? 0) + 1);
    }
    const state = this.transportResumes.get(sessionDbId);
    if (state?.timer) this.transportResumeClock.clearTimeout(state.timer);
    this.transportResumes.delete(sessionDbId);
    if (this.activeTransportResume?.sessionDbId === sessionDbId) {
      this.activeTransportResume = null;
      this.pumpTransportResumes();
    }
  }

  initializeSession(
    sessionDbId: number,
    currentUserPrompt?: string,
    promptNumber?: number,
    currentProject?: string,
  ): ActiveSession {
    const suppliedProject = currentProject && currentProject !== 'unknown' ? currentProject : undefined;
    currentUserPrompt = currentUserPrompt ? stripMemoryTags(currentUserPrompt).trim() || undefined : undefined;

    logger.debug('SESSION', 'initializeSession called', {
      sessionDbId,
      promptNumber,
      has_currentUserPrompt: !!currentUserPrompt
    });

    let session = this.sessions.get(sessionDbId);
    if (session) {
      logger.debug('SESSION', 'Returning cached session', {
        sessionDbId,
        contentSessionId: session.contentSessionId,
        lastPromptNumber: session.lastPromptNumber
      });

      const dbSession = this.dbManager.getSessionById(sessionDbId);
      if (dbSession.project && dbSession.project !== session.project && !suppliedProject) {
        logger.debug('SESSION', 'Updating project from database', {
          sessionDbId,
          oldProject: session.project,
          newProject: dbSession.project
        });
        session.project = dbSession.project;
      }
      if (suppliedProject) {
        session.project = suppliedProject;
      }
      if (dbSession.platform_source && dbSession.platform_source !== session.platformSource) {
        session.platformSource = dbSession.platform_source;
      }
      if (dbSession.observed_model && dbSession.observed_model !== session.observedModel) {
        session.observedModel = dbSession.observed_model;
      }
      if (dbSession.observed_billing && dbSession.observed_billing !== session.observedBilling) {
        session.observedBilling = dbSession.observed_billing;
      }

      if (currentUserPrompt) {
        logger.debug('SESSION', 'Updating userPrompt for continuation', {
          sessionDbId,
          promptNumber,
          oldPrompt: session.userPrompt?.substring(0, 80) ?? '',
          newPrompt: currentUserPrompt.substring(0, 80)
        });
        session.userPrompt = currentUserPrompt;
        session.lastPromptNumber = promptNumber || session.lastPromptNumber;
      } else {
        logger.debug('SESSION', 'No currentUserPrompt provided for existing session', {
          sessionDbId,
          promptNumber,
          usingCachedPrompt: session.userPrompt?.substring(0, 80) ?? ''
        });
      }
      return session;
    }

    const dbSession = this.dbManager.getSessionById(sessionDbId);

    logger.debug('SESSION', 'Fetched session from database', {
      sessionDbId,
      content_session_id: dbSession.content_session_id,
      memory_session_id: dbSession.memory_session_id
    });

    if (dbSession.memory_session_id) {
      logger.warn('SESSION', `Discarding stale memory_session_id from previous worker instance (Issue #817)`, {
        sessionDbId,
        staleMemorySessionId: dbSession.memory_session_id,
        reason: 'SDK context lost on worker restart - will capture new ID'
      });
    }

    const storedLatestPrompt = currentUserPrompt
      ? null
      : this.dbManager.getSessionStore().getLatestPromptTextFromUserPrompts(
          dbSession.content_session_id,
          sessionDbId,
        );
    const latestPromptText = storedLatestPrompt ? stripMemoryTags(storedLatestPrompt).trim() || null : null;
    const storedSessionPrompt = dbSession.user_prompt == null ? dbSession.user_prompt : stripMemoryTags(dbSession.user_prompt).trim();
    const userPrompt = currentUserPrompt || latestPromptText || storedSessionPrompt;

    if (!currentUserPrompt) {
      logger.debug('SESSION', latestPromptText
        ? 'No currentUserPrompt provided for new session, using latest user_prompts'
        : 'No currentUserPrompt provided for new session, using database', {
        sessionDbId,
        promptNumber,
        latestPrompt: latestPromptText?.substring(0, 80) ?? '',
        dbPrompt: storedSessionPrompt?.substring(0, 80) ?? ''
      });
    } else {
      logger.debug('SESSION', 'Initializing session with fresh userPrompt', {
        sessionDbId,
        promptNumber,
        userPrompt: currentUserPrompt.substring(0, 80)
      });
    }

    session = {
      sessionDbId,
      contentSessionId: dbSession.content_session_id,
      memorySessionId: null,
      project: suppliedProject || dbSession.project,
      platformSource: dbSession.platform_source,
      observedModel: dbSession.observed_model ?? undefined,
      observedBilling: dbSession.observed_billing ?? undefined,
      userPrompt,
      abortController: new AbortController(),
      generatorPromise: null,
      lastPromptNumber: promptNumber || this.dbManager.getSessionStore().getPromptNumberFromUserPrompts(dbSession.content_session_id, sessionDbId),
      startTime: Date.now(),
      cumulativeInputTokens: 0,
      cumulativeOutputTokens: 0,
      earliestPendingTimestamp: null,
      claimedMessageIds: [],
      persistSummaryPaidSend: (clientAttemptId, sent) => {
        const keys = this.buffer.getMessagesByIds(sessionDbId, session!.claimedMessageIds)
          .flatMap(message => message.summaryJobKey ? [message.summaryJobKey] : []);
        if (keys.length) {
          if (sent) this.getSummaryJobStore()?.sent(keys, clientAttemptId);
          else this.getSummaryJobStore()?.releaseUnspentSend(keys, clientAttemptId);
        }
      },
      conversationHistory: [],
      currentProvider: null,
      consecutiveRestarts: 0,
      consecutiveInvalidOutputs: 0,
      consecutiveContextOverflows: 0,
      lastGeneratorActivity: Date.now(),
      pendingAgentId: null,
      pendingAgentType: null,
      pausedReason: null
    };

    logger.debug('SESSION', 'Creating new session object (memorySessionId cleared to prevent stale resume)', {
      sessionDbId,
      contentSessionId: dbSession.content_session_id,
      dbMemorySessionId: dbSession.memory_session_id || '(none in DB)',
      memorySessionId: '(cleared - will capture fresh from SDK)',
      lastPromptNumber: promptNumber || this.dbManager.getSessionStore().getPromptNumberFromUserPrompts(dbSession.content_session_id, sessionDbId)
    });

    this.sessions.set(sessionDbId, session);

    logger.info('SESSION', 'Session initialized', {
      sessionId: sessionDbId,
      project: session.project,
      contentSessionId: session.contentSessionId,
      queueDepth: 0,
      hasGenerator: false
    });

    return session;
  }

  getSession(sessionDbId: number): ActiveSession | undefined {
    return this.sessions.get(sessionDbId);
  }

  isSessionDeleting(sessionDbId: number): boolean {
    return this.deletingSessions.has(sessionDbId);
  }

  queueObservation(sessionDbId: number, data: ObservationData, enqueuedAtEpochMs?: number): number {
    let session = this.sessions.get(sessionDbId);
    if (!session) {
      session = this.initializeSession(sessionDbId);
    }

    const message: PendingMessage = {
      type: 'observation',
      tool_name: data.tool_name,
      tool_input: data.tool_input,
      tool_response: data.tool_response,
      prompt_number: data.prompt_number,
      cwd: data.cwd,
      agentId: data.agentId,
      agentType: data.agentType,
      toolUseId: data.toolUseId,
    };

    const messageId = this.buffer.enqueue(sessionDbId, message, enqueuedAtEpochMs);
    const queueDepth = this.buffer.getPendingCount(sessionDbId);
    const toolSummary = data.tool_name;
    if (messageId === 0) {
      logger.debug('QUEUE', `DUP_SUPPRESSED | sessionDbId=${sessionDbId} | type=observation | tool=${toolSummary} | toolUseId=${data.toolUseId ?? 'null'} | depth=${queueDepth}`, {
        sessionId: sessionDbId
      });
    } else {
      logger.info('QUEUE', `ENQUEUED | sessionDbId=${sessionDbId} | messageId=${messageId} | type=observation | tool=${toolSummary} | depth=${queueDepth}`, {
        sessionId: sessionDbId
      });
      this.recordDisposition(sessionDbId, [message], 'pending', [null]);
    }
    return messageId;
  }

  queueSummarize(
    sessionDbId: number,
    lastAssistantMessage?: string,
    promptNumber?: number,
    enqueuedAtEpochMs?: number,
    summaryJobKey?: string,
  ): number {
    let session = this.sessions.get(sessionDbId);
    if (!session) {
      session = this.initializeSession(sessionDbId);
    }

    const selectedPromptNumber = promptNumber ?? session.lastPromptNumber;
    const userPrompt = selectedPromptNumber === session.lastPromptNumber
      ? session.userPrompt
      : this.dbManager.getSessionStore().getPromptTextByNumber(sessionDbId, selectedPromptNumber) ?? session.userPrompt;

    const message: PendingMessage = {
      type: 'summarize',
      summaryJobKey: summaryJobKey ?? `direct-summary-${createHash('sha256')
        .update(JSON.stringify([sessionDbId, selectedPromptNumber, lastAssistantMessage ?? ''])).digest('hex')}`,
      prompt_number: selectedPromptNumber,
      last_assistant_message: lastAssistantMessage,
      user_prompt: userPrompt
    };

    const messageId = this.buffer.enqueue(sessionDbId, message, enqueuedAtEpochMs);
    const queueDepth = this.buffer.getPendingCount(sessionDbId);
    if (messageId === 0) {
      logger.debug('QUEUE', `DUP_SUPPRESSED | sessionDbId=${sessionDbId} | type=summarize | depth=${queueDepth}`, {
        sessionId: sessionDbId
      });
    } else {
      logger.info('QUEUE', `ENQUEUED | sessionDbId=${sessionDbId} | messageId=${messageId} | type=summarize | depth=${queueDepth}`, {
        sessionId: sessionDbId
      });
    }
    return messageId;
  }

  async clearPendingForSession(sessionDbId: number): Promise<number> {
    const session = this.sessions.get(sessionDbId);
    if (session) {
      session.abortReason = CAPTURE_DISABLED_ABORT_REASON;
      session.abortController.abort();
    }
    return this.discardBufferedWork(sessionDbId);
  }

  discardUnclaimedWork(sessionDbId: number): number {
    const claimed = new Set(this.sessions.get(sessionDbId)?.claimedMessageIds ?? []);
    const unclaimed = this.buffer.getMessagesByIds(sessionDbId).filter(message => !claimed.has(message._persistentId));
    if (!this.recordDisposition(sessionDbId, unclaimed, 'done', ['pending', 'sent', 'parked', null])) return 0;
    return this.buffer.clearUnclaimed(sessionDbId);
  }

  discardBufferedWork(sessionDbId: number): number {
    const session = this.sessions.get(sessionDbId);
    if (!this.recordDisposition(sessionDbId, this.buffer.getMessagesByIds(sessionDbId), 'done', ['pending', 'sent', 'parked', null])) return 0;
    if (session) {
      session.claimedMessageIds = [];
      session.earliestPendingTimestamp = null;
    }
    return this.buffer.discardKeepingDedup(sessionDbId);
  }

  async resetProcessingToPending(sessionDbId: number, options: { nothingReachedTheModel?: boolean } = {}): Promise<number> {
    const session = this.sessions.get(sessionDbId);
    if (session) {
      const budget = session.paidSendBudget;
      const noPaidSendMade = options.nothingReachedTheModel === true
        || (budget !== undefined
          && budget.batchHeadMessageId === session.claimedMessageIds[0]
          && budget.spentPaidSends === 0);
      if (noPaidSendMade) {
        this.recordDisposition(sessionDbId, this.buffer.getMessagesByIds(sessionDbId, session.claimedMessageIds), 'pending', ['sent']);
      }
      session.claimedMessageIds = [];
    }
    return this.buffer.resetClaimed(sessionDbId);
  }

  async confirmClaimedMessages(sessionDbId: number, summaryOutcome: SummaryOutcome = 'discarded'): Promise<number> {
    const session = this.sessions.get(sessionDbId);
    const claimedIds = session?.claimedMessageIds ?? [];
    let confirmed = 0;
    this.recordDisposition(sessionDbId, this.buffer.getMessagesByIds(sessionDbId, claimedIds), 'done', ['pending', 'sent', 'parked', null]);
    for (const messageId of claimedIds) {
      confirmed += this.buffer.confirm(messageId, summaryOutcome);
    }
    if (session) {
      session.claimedMessageIds = [];
      session.earliestPendingTimestamp = null;
    }
    if (confirmed > 0) {
      const state = this.transportResumes.get(sessionDbId);
      if (state?.timer) this.transportResumeClock.clearTimeout(state.timer);
      if (state) {
        state.timer = undefined;
        state.pauses = 0;
      }
      if (this.buffer.getPendingCount(sessionDbId) === 0) this.clearTransportResume(sessionDbId);
    }
    return confirmed;
  }

  getClaimedMessages(sessionDbId: number): PendingMessageWithId[] {
    const session = this.sessions.get(sessionDbId);
    const claimedIds = session?.claimedMessageIds ?? [];
    return this.buffer.getMessagesByIds(sessionDbId, claimedIds);
  }

  async deleteSession(sessionDbId: number): Promise<void> {
    const session = this.sessions.get(sessionDbId);
    if (!session || this.deletingSessions.has(sessionDbId)) {
      return;
    }
    const priorTransportPauses = this.transportResumes.get(sessionDbId)?.pauses;
    const priorAbortCategory = (session.abortReason ?? '').split(':')[0];
    let dispositionEpoch: number | undefined;
    this.deletingSessions.add(sessionDbId);
    try {
      this.clearTransportResume(sessionDbId);
      dispositionEpoch = this.transportResumeDispositionEpochs.get(session);

      telemetryBuffer.flushSession(sessionDbId, 'session_end');

      const sessionDuration = Date.now() - session.startTime;

      if (session.respawnTimer) {
        clearTimeout(session.respawnTimer);
        session.respawnTimer = undefined;
      }

      if (session.stallResumeTimer !== undefined) {
        clearTimeout(session.stallResumeTimer);
        session.stallResumeTimer = undefined;
      }
      if (session.scheduledResumeTimer !== undefined) {
        clearTimeout(session.scheduledResumeTimer);
        session.scheduledResumeTimer = undefined;
      }

      session.abortReason = 'shutdown';
      session.abortController.abort();

      if (session.generatorPromise) {
        const generatorDone = session.generatorPromise.catch(() => {
          logger.debug('SYSTEM', 'Generator already failed, cleaning up', { sessionId: session.sessionDbId });
        });
        const timeoutDone = new Promise<void>(resolve => {
          AbortSignal.timeout(30_000).addEventListener('abort', () => resolve(), { once: true });
        });
        await Promise.race([generatorDone, timeoutDone]).then(() => {}, () => {
          logger.warn('SESSION', 'Generator did not exit within 30s after abort, forcing cleanup (#1099)', { sessionDbId });
        });
      }

      const tracked = getSdkProcessForSession(sessionDbId);
      if (tracked && tracked.process.exitCode === null) {
        logger.debug('SESSION', `Waiting for subprocess PID ${tracked.pid} (pgid ${tracked.pgid}) to exit`, {
          sessionId: sessionDbId,
          pid: tracked.pid,
          pgid: tracked.pgid
        });
        await ensureSdkProcessExit(tracked, 5000);
      }

      try {
        await getSupervisor().getRegistry().reapSession(sessionDbId);
      } catch (error) {
        if (error instanceof Error) {
          logger.warn('SESSION', 'Supervisor reapSession failed (non-blocking)', {
            sessionId: sessionDbId
          }, error);
        } else {
          logger.warn('SESSION', 'Supervisor reapSession failed (non-blocking) with non-Error', {
            sessionId: sessionDbId
          }, new Error(String(error)));
        }
      }

      this.clearTransportResume(sessionDbId);
      this.logParkedMessagesEndingWithSession(sessionDbId);
      this.disposeSessionBuffer(sessionDbId);
      this.summarizeRescues.delete(sessionDbId);
      this.sessions.delete(sessionDbId);
      logger.info('SESSION', 'Session deleted', {
        sessionId: sessionDbId,
        duration: `${(sessionDuration / 1000).toFixed(1)}s`,
        project: session.project
      });
    } finally {
      const stillCurrent = this.sessions.get(sessionDbId) === session;
      const currentAbortCategory = (session.abortReason ?? '').split(':')[0];
      if (stillCurrent && session.abortReason === 'shutdown') session.abortReason = null;
      this.deletingSessions.delete(sessionDbId);
      if (stillCurrent && priorTransportPauses !== undefined
        && dispositionEpoch !== undefined
        && this.transportResumeDispositionEpochs.get(session) === dispositionEpoch
        && !['quota', 'auth', 'overflow', 'provider_switch'].includes(priorAbortCategory)
        && !['quota', 'auth', 'overflow', 'provider_switch'].includes(currentAbortCategory)
        && !this.transportResumes.has(sessionDbId) && this.buffer.getPendingCount(sessionDbId) > 0) {
        this.transportResumes.set(sessionDbId, { pauses: Math.max(0, priorTransportPauses - 1) });
        try {
          this.scheduleTransportResume(sessionDbId);
        } catch (error) {
          this.transportResumes.delete(sessionDbId);
          logger.error('SESSION', 'Failed to restore transport resume after teardown error', { sessionId: sessionDbId },
            error instanceof Error ? error : new Error(String(error)));
        }
      }
    }
  }

  removeSessionImmediate(sessionDbId: number): void {
    const session = this.sessions.get(sessionDbId);
    if (!session) return;

    telemetryBuffer.flushSession(sessionDbId, 'session_end');

    if (session.respawnTimer) {
      clearTimeout(session.respawnTimer);
      session.respawnTimer = undefined;
    }

    if (session.stallResumeTimer !== undefined) {
      clearTimeout(session.stallResumeTimer);
      session.stallResumeTimer = undefined;
    }
    if (session.scheduledResumeTimer !== undefined) {
      clearTimeout(session.scheduledResumeTimer);
      session.scheduledResumeTimer = undefined;
    }

    this.clearTransportResume(sessionDbId);
    this.logParkedMessagesEndingWithSession(sessionDbId);
    this.disposeSessionBuffer(sessionDbId);
    this.summarizeRescues.delete(sessionDbId);
    this.sessions.delete(sessionDbId);
    logger.info('SESSION', 'Session removed from active sessions', {
      sessionId: sessionDbId,
      project: session.project
    });
  }

  private logParkedMessagesEndingWithSession(sessionDbId: number): void {
    const parkedMessages = this.buffer.getParkedMessages(sessionDbId);
    if (parkedMessages.length === 0) return;
    logger.warn('SESSION', 'Session ended with parked batches; they were never resent', {
      sessionId: sessionDbId,
      parkedMessageIds: parkedMessages.map(parked => parked.messageId),
      clientAttemptIds: [...new Set(parkedMessages.map(parked => parked.clientAttemptId))],
    });
  }

  private disposeSessionBuffer(sessionDbId: number): void {
    const pendingCount = this.buffer.getPendingCount(sessionDbId);
    if (pendingCount > 0) {
      logger.warn('SESSION', 'Discarding pending session messages', {
        sessionId: sessionDbId,
        pendingCount,
      });
    }
    this.buffer.dispose(sessionDbId);
  }

  async shutdownAll(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    const pendingCountAtShutdownStart = sessionIds.reduce((total, id) => total + this.buffer.getPendingCount(id), 0);
    if (pendingCountAtShutdownStart > 0) {
      logger.warn('SESSION', 'Worker shutdown starting with pending session messages', {
        pendingCountAtShutdownStart,
      });
    }
    await Promise.all(sessionIds.map(id => this.deleteSession(id)));
  }

  getActiveSessionCount(): number {
    return this.sessions.size;
  }

  hasSessionActivitySince(cutoffMs: number): boolean {
    for (const session of this.sessions.values()) {
      if (session.generatorPromise || session.lastGeneratorActivity >= cutoffMs) return true;
    }
    return false;
  }

  getResumableSessionIds(includeOperatorOnly: boolean = false): number[] {
    const automaticallyRetryable = new Set([null, undefined, 'quota', 'rate_limit', 'overflow', 'provider_switch', 'response_stall']);
    let currentCredential: string | undefined;
    const authRecheckDue = (session: ActiveSession): boolean => session.pausedReason === 'auth'
      && session.authPausedAt !== undefined
      && Date.now() - session.authPausedAt >= AUTH_PAUSE_RECHECK_MS;
    const credentialChangedSincePause = (session: ActiveSession): boolean => {
      if (session.pausedReason !== 'auth' || session.authPausedCredential === undefined) return false;
      try {
        currentCredential ??= claudeCredentialFingerprint();
      } catch {
        return false;
      }
      return currentCredential !== session.authPausedCredential;
    };
    return Array.from(this.sessions.values())
      .filter(session => !session.generatorPromise
        && this.buffer.getPendingCount(session.sessionDbId) > 0
        && (includeOperatorOnly || !(session.pausedReason === 'response_stall' && session.stallResumeTimer !== undefined))
        && (includeOperatorOnly || session.overflowPausedUntilMs === undefined)
        && (includeOperatorOnly || session.scheduledResumeTimer === undefined)
        && (includeOperatorOnly || automaticallyRetryable.has(session.pausedReason)
          || authRecheckDue(session) || credentialChangedSincePause(session)))
      .map(session => session.sessionDbId);
  }

  getAbandonedStallSessions(): Array<{ sessionDbId: number; pendingCount: number }> {
    return Array.from(this.sessions.values())
      .filter(session => session.stallResumesExhaustedAt !== undefined
        && !session.generatorPromise
        && session.stallResumeTimer === undefined
        && session.scheduledResumeTimer === undefined
        && this.buffer.getPendingCount(session.sessionDbId) > 0)
      .map(session => ({ sessionDbId: session.sessionDbId, pendingCount: this.buffer.getPendingCount(session.sessionDbId) }));
  }

  getTotalQueueDepth(): number {
    return this.buffer.getTotalDepth();
  }

  async getTotalActiveWork(): Promise<number> {
    return this.getTotalQueueDepth();
  }

  async isAnySessionProcessing(): Promise<boolean> {
    return this.getTotalQueueDepth() > 0;
  }

  async *getMessageIterator(sessionDbId: number): AsyncIterableIterator<PendingMessageWithId> {
    let session = this.sessions.get(sessionDbId);
    if (!session) {
      session = this.initializeSession(sessionDbId);
    }

    await this.resetProcessingToPending(sessionDbId);

    for await (const message of this.buffer.drain({
      sessionDbId,
      signal: session.abortController.signal,
      shouldReleaseIdleSlot: () => shouldYieldIdleSlot(session!.claimedMessageIds.length, getParkedSlotWaiterCount()),
      onIdleTimeout: () => {
        logger.info('SESSION', 'Triggering abort due to idle timeout to kill subprocess', { sessionDbId });
        session.idleTimedOut = true;
        session.abortReason = 'idle';
        session.abortController.abort();
      }
    })) {
      const leavesSimpleTier = this.leavesSimpleTier(session, message);
      if (session.providerSwitchPending || leavesSimpleTier) {
        logger.info('SESSION', leavesSimpleTier
          ? 'Ending the simple-tier run at a message boundary for a message it should not serve'
          : 'Ending generator at a message boundary to switch providers', {
          sessionDbId,
          currentProvider: session.currentProvider,
        });
        session.abortReason = PROVIDER_SWITCH_BOUNDARY_ABORT_REASON;
        session.abortController.abort();
        return;
      }
      if (!isObserverEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) {
        await this.clearPendingForSession(sessionDbId);
        return;
      }
      session.claimedMessageIds.push(message._persistentId);
      if (!this.claimForSend(sessionDbId, session, message)) {
        session.abortReason = 'transport:disposition_write_failed';
        await this.resetProcessingToPending(sessionDbId);
        session.abortController.abort();
        return;
      }
      if (session.earliestPendingTimestamp === null) {
        session.earliestPendingTimestamp = message._originalTimestamp;
      } else {
        session.earliestPendingTimestamp = Math.min(session.earliestPendingTimestamp, message._originalTimestamp);
      }

      session.lastGeneratorActivity = Date.now();

      yield message;
    }
  }

  private leavesSimpleTier(session: ActiveSession, message: PendingMessageWithId): boolean {
    return Boolean(session.simpleTierRun) && session.currentProvider === 'claude'
      && !isSimpleTierMessage(message.type, message.tool_name);
  }

  claimNextObservation(sessionDbId: number, accepts: (message: PendingMessageWithId) => boolean): PendingMessageWithId | null {
    const session = this.sessions.get(sessionDbId);
    if (!session || session.abortController.signal.aborted) return null;
    const message = this.buffer.claimNextMatching(sessionDbId,
      candidate => candidate.type === 'observation' && !this.leavesSimpleTier(session, candidate) && accepts(candidate));
    if (message) {
      session.claimedMessageIds.push(message._persistentId);
      if (!this.claimForSend(sessionDbId, session, message)) return null;
      session.earliestPendingTimestamp = Math.min(session.earliestPendingTimestamp ?? message._originalTimestamp, message._originalTimestamp);
    }
    return message;
  }

  hasPendingSummarize(sessionDbId: number): boolean {
    return this.buffer.peekTypes(sessionDbId).some(message => message.message_type === 'summarize');
  }

  claimSummarizeRescue(sessionDbId: number): boolean {
    if (this.summarizeRescues.has(sessionDbId)) return false;
    this.summarizeRescues.add(sessionDbId);
    return true;
  }

  getMessageBuffer(): SessionMessageBuffer {
    return this.buffer;
  }
}
