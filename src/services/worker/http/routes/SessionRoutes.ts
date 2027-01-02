import { logChromaWriteFailure } from '../../search/errors.js';

import express, { Request, Response } from 'express';
import { z } from 'zod';
import { ingestObservation, ingestSummarize, ingestSessionEnd, isToolUseExcludedNow, type IngestContext } from '../shared.js';
import { validateBody } from '../middleware/validateBody.js';
import { requireLocalhost } from '../middleware.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { logger } from '../../../../utils/logger.js';
import { stripPromptTags, isCodexInternalPrompt, isInternalProtocolPayload } from '../../../../utils/tag-stripping.js';
import { SessionManager } from '../../SessionManager.js';
import { DatabaseManager } from '../../DatabaseManager.js';
import { ClaudeProvider } from '../../ClaudeProvider.js';
import { GeminiProvider } from '../../GeminiProvider.js';
import { OpenRouterProvider } from '../../OpenRouterProvider.js';
import { OpenAICompatProvider } from '../../OpenAICompatProvider.js';
import type { CodexProvider } from '../../CodexProvider.js';
import { isObserverEnabled } from '../../../../shared/note-writer-switches.js';
import { getSelectedProvider, selectProviderForGenerator, type SelectableProvider } from '../../provider-dispatch.js';
import type { WorkerService } from '../../../worker-service.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { SessionEventBroadcaster } from '../../events/SessionEventBroadcaster.js';
import { PrivacyCheckValidator } from '../../validation/PrivacyCheckValidator.js';
import { MEDIA_PROMPT_PLACEHOLDER } from '../../../sqlite/prompt-storage.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, ensureObserverSessionsDir } from '../../../../shared/paths.js';
import { getProjectWriteContextAsync, isProjectKeySource } from '../../../../utils/project-name.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { startGeneratorWithProvider } from '../../session/GeneratorRunner.js';
import { captureEvent } from '../../../telemetry/telemetry.js';
import { firstPartySkillFromSlashPrompt } from '../../../telemetry/skill-id.js';
import { isSimpleTierMessage, namesSameClaudeModel } from '../../session/tier-routing.js';
import { resolveTierAlias } from '../../model-aliases.js';
import { SessionCompletionHandler } from '../../session/SessionCompletionHandler.js';
import { USER_PROMPT_DEDUPE_WINDOW_MS } from '../../../../shared/user-prompts.js';
import {
  CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS,
  CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS,
  clearDependencyStatus,
  getDependencyStatus,
  isDependencyStatusInCooldown,
  recordClaudeCliSetupRequired,
} from '../../../../shared/dependency-health.js';
import { executableFingerprint } from '../../../../shared/executable-fingerprint.js';
import { findClaudeExecutable, isClaudeExecutableUnspawnable } from '../../../../shared/find-claude-executable.js';
import {
  tryAdmitQuotaProbe,
  releaseQuotaProbe,
  getQuotaCooldown,
  isQuotaCooldownActive,
  cooldownAppliesToCurrentAccount,
  resolveQuotaCooldownMs,
} from '../../../../shared/quota-cooldown.js';
import { isClassified, type ClassifiedProviderError } from '../../provider-errors.js';
import { classifyClaudeError } from '../../ClaudeProvider.js';
import { isSessionParkedForSlot } from '../../../../supervisor/process-registry.js';
import {
  canAttemptClaudeCliSelfHeal,
  recordClaudeCliSelfHealAttempt,
  clearClaudeCliSelfHealAttempts,
  claudeCliSelfHealAttemptsInWindow,
  SELF_HEAL_MAX_ATTEMPTS,
} from '../../stale-spawn-recovery.js';
import { replayPendingToolUses } from '../../ToolUseReplay.js';

const MAX_USER_PROMPT_BYTES = 256 * 1024;

export class SessionRoutes extends BaseRouteHandler {
  private ensureGeneratorLocks = new Map<number, Promise<void>>();

  constructor(
    private sessionManager: SessionManager,
    private dbManager: DatabaseManager,
    private sdkAgent: ClaudeProvider,
    private geminiAgent: GeminiProvider,
    private openRouterAgent: OpenRouterProvider,
    private eventBroadcaster: SessionEventBroadcaster,
    private workerService: WorkerService,
    private completionHandler: SessionCompletionHandler,
    private codexAgent?: CodexProvider,
    private openAICompatAgent?: OpenAICompatProvider,
  ) {
    super();
  }

  private claudeSelfHealTriggered = false;

  private maybeSelfHealStaleClaudeSpawn(error: unknown, source: string, sessionDbId: number): boolean {
    const cause = isClassified(error) ? (error as ClassifiedProviderError).cause : undefined;
    const unspawnable = isClaudeExecutableUnspawnable(error) || isClaudeExecutableUnspawnable(cause);
    if (!unspawnable) return false;

    if (this.claudeSelfHealTriggered) return true;

    if (!canAttemptClaudeCliSelfHeal()) {
      logger.warn('SESSION', 'Claude CLI present but unspawnable; self-heal restart budget exhausted — leaving in setup_required (restart memindex manually / verify the CLI)', {
        sessionId: sessionDbId,
        source,
        attemptsInWindow: claudeCliSelfHealAttemptsInWindow(),
        maxAttempts: SELF_HEAL_MAX_ATTEMPTS,
      });
      return false;
    }

    const attempt = recordClaudeCliSelfHealAttempt();
    logger.warn('SESSION', 'Claude CLI present on disk but unspawnable from this worker (stale process after CLI auto-update) — self-restarting to recover', {
      sessionId: sessionDbId,
      source,
      selfHealAttempt: attempt,
      maxAttempts: SELF_HEAL_MAX_ATTEMPTS,
    });
    this.claudeSelfHealTriggered = true;
    void this.workerService.shutdown('restart');
    return true;
  }

  public resumePendingSessions(source: string, includeOperatorOnly: boolean = false): number {
    let sessionIds = this.sessionManager.getResumableSessionIds(includeOperatorOnly);
    if (!includeOperatorOnly && sessionIds.length > 0) {
      const provider = getSelectedProvider();
      const cooldown = getQuotaCooldown(provider);
      if (cooldown && cooldownAppliesToCurrentAccount(cooldown)) {
        if (isQuotaCooldownActive(provider)) return 0;
        sessionIds = sessionIds.slice(0, 1);
      }
    }
    for (const sessionDbId of sessionIds) {
      void this.ensureGeneratorRunning(sessionDbId, source).catch((error: unknown) => {
        logger.warn('SESSION', 'Failed to resume buffered session', { sessionId: sessionDbId, source },
          error instanceof Error ? error : new Error(String(error)));
      });
    }
    return sessionIds.length;
  }

  public async replayPendingToolUses(source: string): Promise<number> {
    const store = this.dbManager.getSessionStore();
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const result = await replayPendingToolUses(
      {
        store,
        sessionManager: this.sessionManager,
        isExcluded: row => isToolUseExcludedNow(row, settings),
        markExcluded: (contentSessionId, toolUseIds, platformSource) => {
          store.setToolUseDisposition({ contentSessionId, toolUseIds, platformSource, to: 'done', from: ['pending'] });
        },
        ensureGeneratorRunning: (sessionDbId, replaySource) => this.ensureGeneratorRunning(sessionDbId, replaySource),
      },
      source,
    );
    return result.replayedToolUses;
  }

  public ensureGeneratorRunning(sessionDbId: number, source: string): Promise<void> {
    const priorTail = this.ensureGeneratorLocks.get(sessionDbId) ?? Promise.resolve();
    const tail: Promise<void> = priorTail
      .catch(() => {})
      .then(() => this.ensureGeneratorRunningLocked(sessionDbId, source));

    this.ensureGeneratorLocks.set(sessionDbId, tail);

    tail.catch(() => {}).finally(() => {
      if (this.ensureGeneratorLocks.get(sessionDbId) === tail) {
        this.ensureGeneratorLocks.delete(sessionDbId);
      }
    });

    return tail;
  }

  private async ensureGeneratorRunningLocked(sessionDbId: number, source: string): Promise<void> {
    const session = this.sessionManager.getSession(sessionDbId);
    if (!session) return;

    if (this.sessionManager.getMessageBuffer().getPendingCount(sessionDbId) === 0) {
      logger.debug('SESSION', 'Skipping generator start with an empty queue', { sessionId: sessionDbId, source });
      return;
    }

    if (!isObserverEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) {
      this.sessionManager.discardUnclaimedWork(sessionDbId);
      logger.debug('SESSION', 'Skipping generator start: note writing is paused (MEMINDEX_OBSERVER_ENABLED=false)', {
        sessionId: sessionDbId,
        source,
      });
      return;
    }

    const selection = selectProviderForGenerator(session.platformSource);
    const selectedProvider = selection.provider;

    if (!session.generatorPromise) {
      if (session.overflowPausedUntilMs && Date.now() < session.overflowPausedUntilMs) {
        logger.warn('SESSION', 'Skipping generator start while the observer overflow cooldown is active', {
          sessionId: sessionDbId,
          source,
          retryInMs: session.overflowPausedUntilMs - Date.now(),
        });
        return;
      }
      if (session.overflowPausedUntilMs) {
        session.overflowPausedUntilMs = undefined;
        session.consecutiveContextOverflows = 0;
      }

      if (selectedProvider === 'claude') {
        const claudeStatus = getDependencyStatus('claude_cli');
        if (claudeStatus?.kind === 'setup_required') {
          if (isDependencyStatusInCooldown(claudeStatus, CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS)) {
            logger.warn('SESSION', 'Skipping Claude generator start until setup is repaired', {
              sessionId: sessionDbId,
              source,
              dependency: claudeStatus.dependency,
              status: claudeStatus.kind,
              message: claudeStatus.message,
            });
            return;
          }

          try {
            const resolvedPath = await findClaudeExecutable('SDK');
            if (claudeStatus.executablePath === resolvedPath
              && claudeStatus.executableFingerprint === executableFingerprint(resolvedPath)) {
              recordClaudeCliSetupRequired(claudeStatus.message, resolvedPath);
              logger.warn('SESSION', 'Claude executable still cannot be launched; skipping until it changes', {
                sessionId: sessionDbId,
                source,
                executablePath: resolvedPath,
              });
              return;
            }
            clearDependencyStatus('claude_cli');
            clearClaudeCliSelfHealAttempts();
            logger.info('SESSION', 'Claude setup dependency repaired; resuming generator start', {
              sessionId: sessionDbId,
              source,
            });
          } catch (error) {
            if (this.maybeSelfHealStaleClaudeSpawn(error, source, sessionDbId)) {
              return;
            }
            const err = error instanceof Error ? error : new Error(String(error));
            const classified = classifyClaudeError(error);
            if (classified.kind === 'setup_required') {
              recordClaudeCliSetupRequired(classified.message);
            }
            logger.warn('SESSION', 'Claude setup dependency still unavailable after cooldown', {
              sessionId: sessionDbId,
              source,
              error: classified.message,
            }, err);
            return;
          }
        }

        if (getDependencyStatus('observer_dir')) {
          try {
            ensureObserverSessionsDir();
          } catch (error) {
            logger.warn('SESSION', 'Skipping Claude generator start until the observer working directory is usable', {
              sessionId: sessionDbId,
              source,
              error: error instanceof Error ? error.message : String(error),
            });
            return;
          }
          clearDependencyStatus('observer_dir');
          logger.info('SESSION', 'Observer working directory repaired; resuming generator start', {
            sessionId: sessionDbId,
            source,
          });
        }
      }
      await this.admitAndStartGenerator(
        session, sessionDbId, selectedProvider, source, null, selection.fallbackFrom ?? null,
      );
      return;
    }

    const providerChanged = Boolean(session.currentProvider && session.currentProvider !== selectedProvider);
    if (providerChanged && isSessionParkedForSlot(sessionDbId)) {
      if (!session) return;
      logger.info('SESSION', 'Provider changed while generator parked waiting for a slot; aborting the wait to switch now', {
        sessionId: sessionDbId,
        currentProvider: session.currentProvider,
        selectedProvider,
        historyLength: session.conversationHistory.length
      });

      const oldGeneratorPromise = session.generatorPromise;
      session.abortReason = 'provider_switch';
      session.abortController.abort();

      await this.admitAndStartGenerator(
        session, sessionDbId, selectedProvider, source, oldGeneratorPromise,
        selection.fallbackFrom ?? null,
      );
      return;
    }

    const switchNeeded = providerChanged && (selection.fallbackFrom ?? null) !== session.currentProvider;
    if (switchNeeded && !session.providerSwitchPending) {
      logger.info('SESSION', 'Provider changed, will switch at the next message boundary', {
        sessionId: sessionDbId,
        currentProvider: session.currentProvider,
        selectedProvider,
        historyLength: session.conversationHistory.length
      });
    }
    session.providerSwitchPending = switchNeeded;
  }

  private async admitAndStartGenerator(
    session: NonNullable<ReturnType<typeof this.sessionManager.getSession>>,
    sessionDbId: number,
    selectedProvider: SelectableProvider,
    source: string,
    previousGenerator: Promise<void> | null = null,
    fallbackFrom: SelectableProvider | null = null,
  ): Promise<void> {
    let quotaProbeClaimId: number | null = null;
    try {
      if (previousGenerator) {
        await previousGenerator;
      }

      if (selectedProvider === 'codex') {
        const codexStatus = getDependencyStatus('codex_cli');
        if (codexStatus && isDependencyStatusInCooldown(codexStatus, CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS)) {
          logger.warn('SESSION', 'Skipping Codex generator start until setup is repaired', {
            sessionId: sessionDbId,
            source,
            message: codexStatus.message,
          });
          return;
        }
        if (codexStatus) clearDependencyStatus('codex_cli');
      }

      const admission = tryAdmitQuotaProbe(selectedProvider);
      if (!admission.admitted) {
        const cooldown = getQuotaCooldown(selectedProvider);
        logger.warn('SESSION', 'Skipping generator start while the provider cooldown is active', {
          sessionId: sessionDbId,
          source,
          provider: selectedProvider,
          ...(cooldown?.cause ? { cause: cooldown.cause } : {}),
          ...(cooldown?.window ? { window: cooldown.window } : {}),
          probeInFlight: cooldown?.probeInFlightSinceMs !== null,
          retryInMs: cooldown
            ? Math.max(0, resolveQuotaCooldownMs(cooldown.window) - (Date.now() - cooldown.armedAtMs))
            : 0,
        });
        return;
      }
      quotaProbeClaimId = admission.claimId;

      await this.applyTierRouting(session);
      if (this.sessionManager.getSession(sessionDbId) !== session
        || this.sessionManager.isSessionDeleting?.(sessionDbId)
        || session.abortReason === 'shutdown') {
        releaseQuotaProbe(selectedProvider, quotaProbeClaimId);
        return;
      }
      this.applyQuotaFallbackModel(session, selectedProvider, fallbackFrom);
      session.fallbackFrom = fallbackFrom;
      await this.startGeneratorWithProvider(
        session, selectedProvider, source, quotaProbeClaimId,
      );
    } catch (error) {
      releaseQuotaProbe(selectedProvider, quotaProbeClaimId);
      throw error;
    }
  }

  private startGeneratorWithProvider(
    session: ReturnType<typeof this.sessionManager.getSession>,
    provider: SelectableProvider,
    source: string,
    quotaProbeClaimId: number | null,
  ): Promise<void> {
    return startGeneratorWithProvider(session, provider, source, quotaProbeClaimId, {
      sessionManager: this.sessionManager,
      sdkAgent: this.sdkAgent,
      geminiAgent: this.geminiAgent,
      openRouterAgent: this.openRouterAgent,
      codexAgent: this.codexAgent,
      openAICompatAgent: this.openAICompatAgent,
      workerService: this.workerService,
      completionHandler: this.completionHandler,
      ensureGeneratorRunning: (id, trigger) => this.ensureGeneratorRunning(id, trigger),
      maybeSelfHealStaleClaudeSpawn: (error, trigger, id) => this.maybeSelfHealStaleClaudeSpawn(error, trigger, id),
    });
  }

  setupRoutes(app: express.Application): void {
    app.post(
      '/api/processing',
      requireLocalhost,
      validateBody(SessionRoutes.processingSchema),
      this.handleProcessing.bind(this)
    );
    app.post(
      '/api/sessions/resend-parked',
      requireLocalhost,
      validateBody(SessionRoutes.resendParkedSchema),
      this.handleResendParked.bind(this)
    );
    app.get('/api/sessions/native-prompt-capability', (_req: Request, res: Response) => {
      res.json({ nativePromptId: 1 });
    });
    app.post(
      '/api/sessions/init',
      validateBody(SessionRoutes.sessionInitByClaudeIdSchema),
      this.handleSessionInitByClaudeId.bind(this)
    );
    app.post(
      '/api/sessions/observations',
      validateBody(SessionRoutes.observationsByClaudeIdSchema),
      this.handleObservationsByClaudeId.bind(this)
    );
    app.post(
      '/api/sessions/summarize',
      validateBody(SessionRoutes.summarizeByClaudeIdSchema),
      this.handleSummarizeByClaudeId.bind(this)
    );
    app.post(
      '/api/sessions/session-end',
      validateBody(SessionRoutes.sessionEndSchema),
      this.handleSessionEnd.bind(this)
    );
  }

  private static readonly processingSchema = z.object({
    isProcessing: z.boolean(),
  });

  private static readonly resendParkedSchema = z.object({
    sessionDbId: z.number().int().positive(),
  });

  private handleResendParked = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Parked-batch resends from a different localhost origin are not allowed' });
      return;
    }
    const sessionDbId = req.body.sessionDbId;
    const unparkedMessageIds = this.sessionManager.resendParkedBatch(sessionDbId);
    if (unparkedMessageIds.length === 0) {
      res.status(404).json({ error: `No parked batch to resend for session ${sessionDbId}` });
      return;
    }
    res.json({ status: 'ok', sessionDbId, unparkedMessageIds });
  });

  private handleProcessing = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const scheduledSessions = req.body.isProcessing ? 0 : this.resumePendingSessions('processing-api', true);
    const queueDepth = this.sessionManager.getTotalQueueDepth();
    res.json({
      status: 'ok',
      isProcessing: queueDepth > 0,
      queueDepth,
      activeSessions: this.sessionManager.getActiveSessionCount(),
      scheduledSessions,
    });
  });

  private static readonly sessionInitByClaudeIdSchema = z.object({
    contentSessionId: z.string().min(1),
    project: z.string().optional(),
    prompt: z.string().optional(),
    nativePromptId: z.string().min(1).max(256).regex(/^[^\s\x00-\x1f\x7f]+$/).optional(),
    platformSource: z.string().optional(),
    customTitle: z.string().optional(),
    cwd: z.string().optional(),
    projectKeySource: z.string().optional(),
  }).passthrough();

  private static readonly observationsByClaudeIdSchema = z.object({
    contentSessionId: z.string().min(1),
    tool_name: z.string().min(1),
    native_tool_name: z.string().min(1).optional(),
    tool_input: z.unknown().optional(),
    tool_response: z.unknown().optional(),
    cwd: z.string().optional(),
    agentId: z.string().optional(),
    agentType: z.string().optional(),
    platformSource: z.string().optional(),
    tool_use_id: z.string().optional(),
    toolUseId: z.string().optional(),
    or_generation_id: z.string().optional(),
    orGenerationId: z.string().optional(),
    or_session_id: z.string().optional(),
    orSessionId: z.string().optional(),
  }).passthrough();

  private static readonly summarizeByClaudeIdSchema = z.object({
    contentSessionId: z.string().min(1),
    last_assistant_message: z.string().optional(),
    // When the turn ended, so a private turn's reply is not filed under the last public prompt.
    enqueuedAtEpochMs: z.number().finite().optional(),
    agentId: z.string().optional(),
    platformSource: z.string().optional(),
    observedModel: z.string().min(1).max(200).optional(),
    observedBilling: z.string().min(1).max(40).optional(),
    cwd: z.string().optional(),
  }).passthrough();

  private static readonly sessionEndSchema = z.object({
    contentSessionId: z.string().min(1),
    platformSource: z.string().optional(),
    reason: z.string().optional(),
    cwd: z.string().optional(),
  }).passthrough();

  private handleObservationsByClaudeId = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const {
      contentSessionId,
      tool_name,
      native_tool_name,
      tool_input,
      tool_response,
      cwd,
      agentId,
      agentType,
      tool_use_id,
      toolUseId,
      or_generation_id,
      orGenerationId,
      or_session_id,
      orSessionId,
    } = req.body;
    const platformSource = this.getPlatformSourceFromRequest(req);

    const result = await ingestObservation({
      contentSessionId,
      toolName: tool_name,
      nativeToolName: native_tool_name,
      toolInput: tool_input,
      toolResponse: tool_response,
      cwd,
      platformSource,
      agentId,
      agentType,
      toolUseId: typeof tool_use_id === 'string' ? tool_use_id : (typeof toolUseId === 'string' ? toolUseId : undefined),
      orGenerationId: typeof or_generation_id === 'string' ? or_generation_id : (typeof orGenerationId === 'string' ? orGenerationId : undefined),
      orSessionId: typeof or_session_id === 'string' ? or_session_id : (typeof orSessionId === 'string' ? orSessionId : undefined),
    });

    if (!result.ok) {
      res.status(result.status ?? 500).json({ stored: false, reason: result.reason });
      return;
    }

    if ('status' in result && result.status === 'skipped') {
      res.json({ status: 'skipped', reason: result.reason });
      return;
    }

    res.json({ status: 'queued' });
  });

  private handleSummarizeByClaudeId = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { contentSessionId, last_assistant_message, enqueuedAtEpochMs, agentId, observedModel, observedBilling, cwd } = req.body;
    const outcome = await ingestSummarize({
      contentSessionId,
      platformSource: this.getPlatformSourceFromRequest(req),
      lastAssistantMessage: last_assistant_message,
      enqueuedAtEpochMs,
      agentId,
      observedModel,
      observedBilling,
      cwd,
    }, this.ingestDeps());

    if (outcome.status === 'unknown_session') {
      res.json({ status: 'skipped', reason: 'unknown_session' });
      return;
    }
    if (outcome.status === 'skipped') {
      res.json({ status: 'skipped', reason: outcome.reason });
      return;
    }
    res.json({ status: 'queued' });
  });

  private handleSessionEnd = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const outcome = await ingestSessionEnd({
      contentSessionId: req.body.contentSessionId,
      platformSource: this.getPlatformSourceFromRequest(req),
    }, this.ingestDeps());
    res.json({ status: outcome.status });
  });

  private ingestDeps(): IngestContext {
    return {
      sessionManager: this.sessionManager,
      dbManager: this.dbManager,
      eventBroadcaster: this.eventBroadcaster,
      ensureGeneratorRunning: (sessionDbId, source) => this.ensureGeneratorRunning(sessionDbId, source),
    };
  }

  private handleSessionInitByClaudeId = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { contentSessionId } = req.body;

    const rawPrompt = typeof req.body.prompt === 'string' ? req.body.prompt : undefined;
    const platformSource = this.getPlatformSourceFromRequest(req);
    const customTitle = req.body.customTitle || undefined;

    if (rawPrompt && isInternalProtocolPayload(rawPrompt)) {
      logger.debug('HTTP', 'session-init: skipping internal protocol payload before session creation', { contentSessionId });
      res.json({ skipped: true, reason: 'internal_protocol' });
      return;
    }

    if (rawPrompt && platformSource === 'codex' && isCodexInternalPrompt(rawPrompt)) {
      logger.debug('HTTP', 'session-init: skipping a Codex internal helper prompt before session creation', { contentSessionId });
      res.json({ skipped: true, reason: 'internal_system_prompt' });
      return;
    }

    const checkoutCwd = typeof req.body.cwd === 'string' ? req.body.cwd : '';
    const checkoutContext = !req.body.project && checkoutCwd.trim() ? await getProjectWriteContextAsync(checkoutCwd) : null;
    if (checkoutContext) {
      const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
      if (isProjectExcluded(checkoutCwd, settings.MEMINDEX_EXCLUDED_PROJECTS)) {
        res.json({ skipped: true, reason: 'project_excluded' });
        return;
      }
    }
    const project = req.body.project || checkoutContext?.primary || 'unknown';
    const projectKeySource = checkoutContext ? checkoutContext.keySource : req.body.projectKeySource;

    const slashSkillId = firstPartySkillFromSlashPrompt(rawPrompt);
    if (slashSkillId) {
      captureEvent('skill_invoked', {
        skill_id: slashSkillId,
        skill_source: 'first_party',
        skill_trigger: 'prompt',
        ide: platformSource,
      });
    }

    // Strip tagged private sections before any length cap: cutting first
    // could sever a </private> closer and leave the rest of the block visible
    // to storage (the stripper keeps unbalanced tags verbatim by design).
    const { stripped, isPrivate } = stripPromptTags(rawPrompt ?? '');
    // An image can arrive with only system reminders or injected context.
    const fullPrompt = isPrivate ? '' : stripped || MEDIA_PROMPT_PLACEHOLDER;
    let cleanedPrompt = fullPrompt;

    const promptByteLength = Buffer.byteLength(fullPrompt, 'utf8');
    if (promptByteLength > MAX_USER_PROMPT_BYTES) {
      logger.warn('HTTP', 'SessionRoutes: oversized prompt truncated at session-init boundary', {
        project,
        contentSessionId,
        promptByteLength,
        maxBytes: MAX_USER_PROMPT_BYTES
      });
      const buf = Buffer.from(fullPrompt, 'utf8');
      let end = MAX_USER_PROMPT_BYTES;
      while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
      cleanedPrompt = buf.subarray(0, end).toString('utf8').trimEnd();
    }

    logger.info('HTTP', 'SessionRoutes: handleSessionInitByClaudeId called', {
      contentSessionId,
      project,
      platformSource,
      prompt_length: cleanedPrompt.length,
      customTitle
    });

    const store = this.dbManager.getSessionStore();

    const sessionDbId = store.createSDKSession(contentSessionId, project, cleanedPrompt, customTitle, platformSource);
    if (sessionDbId === 0) {
      res.json({ sessionDbId, skipped: true, reason: 'session_deleted' });
      return;
    }

    if (checkoutCwd.trim() && isProjectKeySource(projectKeySource)) {
      store.setSessionCwd(sessionDbId, checkoutCwd, projectKeySource);
    }

    const dbSession = store.getSessionById(sessionDbId);
    const isNewSession = !dbSession?.memory_session_id;
    logger.info('SESSION', `CREATED | contentSessionId=${contentSessionId} → sessionDbId=${sessionDbId} | isNew=${isNewSession} | project=${project}`, {
      sessionId: sessionDbId
    });

    const currentCount = store.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId);
    let promptNumber = currentCount + 1;

    const memorySessionId = dbSession?.memory_session_id || null;
    if (promptNumber > 1) {
      logger.debug('HTTP', `[ALIGNMENT] DB Lookup Proof | contentSessionId=${contentSessionId} → memorySessionId=${memorySessionId || '(not yet captured)'} | prompt#=${promptNumber}`);
    } else {
      logger.debug('HTTP', `[ALIGNMENT] New Session | contentSessionId=${contentSessionId} | prompt#=${promptNumber} | memorySessionId will be captured on first SDK response`);
    }

    const eventOccurredAtEpochMs = typeof req.body.eventOccurredAtEpochMs === 'number'
      && Number.isSafeInteger(req.body.eventOccurredAtEpochMs) && req.body.eventOccurredAtEpochMs > 0
      && req.body.eventOccurredAtEpochMs <= 8_640_000_000_000_000
      ? req.body.eventOccurredAtEpochMs
      : undefined;

    const nativePromptId = req.body.nativePromptId as string | undefined;
    if (isPrivate) {
      const anchoredPromptNumber = store.savePrivatePromptTurn(contentSessionId, sessionDbId, eventOccurredAtEpochMs, nativePromptId);
      logger.debug('HOOK', 'Session init - prompt entirely private', {
        sessionId: sessionDbId,
        promptNumber: anchoredPromptNumber
      });

      res.json({
        sessionDbId,
        promptNumber: anchoredPromptNumber,
        skipped: true,
        reason: 'private'
      });
      return;
    }

    const normalizedSdkPrompt = cleanedPrompt.startsWith('/') ? cleanedPrompt.substring(1) : cleanedPrompt;
    const sdkPrompt = nativePromptId ? normalizedSdkPrompt || cleanedPrompt : normalizedSdkPrompt;
    let nativeAnchor: { id: number; promptNumber: number; duplicate: boolean } | undefined;
    if (nativePromptId) {
      try {
        nativeAnchor = store.saveNativeUserPrompt(contentSessionId, sessionDbId, nativePromptId, cleanedPrompt, fullPrompt, eventOccurredAtEpochMs);
      } catch (error) {
        if (error instanceof Error && error.message === 'Native prompt identity was reused with different text') {
          res.status(409).json({ error: error.message });
          return;
        }
        throw error;
      }
      promptNumber = nativeAnchor.promptNumber;
    }
    let duplicatePrompt = nativeAnchor
      ? (nativeAnchor.duplicate ? { id: nativeAnchor.id, prompt_number: nativeAnchor.promptNumber } : undefined)
      : store.findRecentDuplicateUserPrompt(contentSessionId, cleanedPrompt, USER_PROMPT_DEDUPE_WINDOW_MS, sessionDbId, eventOccurredAtEpochMs);

    if (!nativeAnchor && duplicatePrompt
      && store.hasPrivatePromptTurnAfter(sessionDbId, duplicatePrompt.prompt_number)) {
      const reaskAt = eventOccurredAtEpochMs
        ?? (typeof req.body.enqueuedAtEpochMs === 'number' && Number.isFinite(req.body.enqueuedAtEpochMs)
          ? req.body.enqueuedAtEpochMs
          : undefined);
      const boundaryAt = store.latestPromptTurnBoundaryAt(sessionDbId);
      if (typeof reaskAt === 'number' && Number.isFinite(reaskAt) && boundaryAt !== null
        && reaskAt > boundaryAt) {
        duplicatePrompt = undefined;
      }
    }

    if (duplicatePrompt) {
      const activeSession = this.sessionManager.getSession(sessionDbId);
      if (nativeAnchor && activeSession && activeSession.lastPromptNumber < duplicatePrompt.prompt_number) {
        this.sessionManager.initializeSession(sessionDbId, sdkPrompt, duplicatePrompt.prompt_number, project);
      }
      const contextInjected = activeSession !== undefined;
      logger.debug('SESSION', 'Duplicate user prompt skipped', {
        sessionId: sessionDbId,
        promptNumber: duplicatePrompt.prompt_number,
        duplicatePromptId: duplicatePrompt.id,
        contextInjected
      });

      res.json({
        sessionDbId,
        promptNumber: duplicatePrompt.prompt_number,
        skipped: true,
        reason: 'duplicate',
        ...(nativePromptId ? { nativePromptId, nativePromptCurrent:
          store.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId) === duplicatePrompt.prompt_number
          && (this.sessionManager.getSession(sessionDbId)?.lastPromptNumber ?? duplicatePrompt.prompt_number) === duplicatePrompt.prompt_number } : {}),
        contextInjected
      });
      return;
    }

    let savedUserPromptId: number;
    if (nativeAnchor) {
      savedUserPromptId = nativeAnchor.id;
    } else {
      store.reopenCompletedSession(sessionDbId);
      savedUserPromptId = store.saveUserPrompt(contentSessionId, promptNumber, cleanedPrompt, sessionDbId, undefined, undefined, eventOccurredAtEpochMs);
    }

    // Fire-and-forget cloud sync nudge, beside the write itself so every
    // saved prompt nudges — including cursor sessions, which skip the
    // non-cursor branch below entirely.
    this.dbManager.getCloudSync()?.notify();

    const contextInjected = this.sessionManager.getSession(sessionDbId) !== undefined;

    logger.debug('SESSION', 'User prompt saved', {
      sessionId: sessionDbId,
      promptNumber,
      contextInjected
    });

    const observerSession = platformSource === 'cursor'
      ? undefined
      : this.sessionManager.initializeSession(sessionDbId, sdkPrompt, promptNumber, project);

    const savedUserPrompt = store.getUserPromptById(savedUserPromptId);

    if (savedUserPrompt) {
      if (observerSession) {
        this.eventBroadcaster.broadcastNewPrompt({
          id: savedUserPrompt.id,
          content_session_id: savedUserPrompt.content_session_id,
          project: savedUserPrompt.project,
          platform_source: savedUserPrompt.platform_source,
          prompt_number: savedUserPrompt.prompt_number,
          prompt_text: savedUserPrompt.prompt_text,
          created_at_epoch: savedUserPrompt.created_at_epoch
        });
      }

      // Index the saved row even when Cursor defers observer startup.
      const chromaStart = Date.now();
      const promptText = savedUserPrompt.prompt_text;
      this.dbManager.getChromaSync()?.syncUserPrompt(
        savedUserPrompt.id,
        savedUserPrompt.memory_session_id,
        savedUserPrompt.project,
        promptText,
        savedUserPrompt.prompt_number,
        savedUserPrompt.created_at_epoch,
        savedUserPrompt.platform_source
      ).then(() => {
        const chromaDuration = Date.now() - chromaStart;
        const truncatedPrompt = promptText.length > 60
          ? promptText.substring(0, 60) + '...'
          : promptText;
        logger.debug('CHROMA', 'User prompt synced', {
          promptId: savedUserPrompt.id,
          duration: `${chromaDuration}ms`,
          prompt: truncatedPrompt
        });
      }).catch((error) => {
        logChromaWriteFailure('CHROMA', 'User prompt sync failed, continuing without vector search', {
          promptId: savedUserPrompt.id,
          prompt: promptText.length > 60 ? promptText.substring(0, 60) + '...' : promptText
        }, error);
      });
    }

    if (observerSession) {
      await this.ensureGeneratorRunning(sessionDbId, 'init');

      this.eventBroadcaster.broadcastSessionStarted(sessionDbId, observerSession.project);
    } else {
      if (this.sessionManager.getSession(sessionDbId)) {
        this.sessionManager.initializeSession(sessionDbId, sdkPrompt, promptNumber, project);
      }
      logger.debug('HTTP', 'session-init: Skipping SDK agent init for Cursor platform', { sessionDbId, promptNumber });
    }

    res.json({
      sessionDbId,
      promptNumber,
      skipped: false,
      ...(nativePromptId ? { nativePromptId, nativePromptCurrent:
        store.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId) === promptNumber
        && (this.sessionManager.getSession(sessionDbId)?.lastPromptNumber ?? promptNumber) === promptNumber } : {}),
      contextInjected,
      status: 'initialized'
    });
  });

  private async applyTierRouting(session: NonNullable<ReturnType<typeof this.sessionManager.getSession>>): Promise<void> {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    session.simpleTierRun = false;
    if (settings.MEMINDEX_TIER_ROUTING_ENABLED === 'false') {
      session.modelOverride = undefined;
      return;
    }

    session.modelOverride = undefined;

    const pending = this.sessionManager.getMessageBuffer().peekTypes(session.sessionDbId);

    if (pending.length === 0) {
      session.modelOverride = undefined;
      return;
    }

    const hasSummarize = pending.some(m => m.message_type === 'summarize');
    const allSimple = pending.every(m => isSimpleTierMessage(m.message_type, m.tool_name));

    if (hasSummarize) {
      const summaryModel = settings.MEMINDEX_TIER_SUMMARY_MODEL;
      if (summaryModel) {
        session.modelOverride = summaryModel;
        logger.debug('SESSION', `Tier routing: summary model`, {
          sessionId: session.sessionDbId, model: summaryModel
        });
      }
    } else if (allSimple) {
      const simpleModel = settings.MEMINDEX_TIER_SIMPLE_MODEL;
      if (simpleModel) {
        session.modelOverride = simpleModel;
        // Hold the run to the simple tier only when that tier is a different
        // model from the one a non-simple message would get; otherwise ending
        // the run at the next Bash/Edit/summarize only resends the prompt.
        session.simpleTierRun = !namesSameClaudeModel(
          resolveTierAlias(simpleModel, settings),
          resolveTierAlias(settings.MEMINDEX_MODEL, settings),
        );
        logger.debug('SESSION', `Tier routing: simple model`, {
          sessionId: session.sessionDbId, model: simpleModel
        });
      }
    } else {
      session.modelOverride = undefined;
    }
  }

  private applyQuotaFallbackModel(
    session: NonNullable<ReturnType<typeof this.sessionManager.getSession>>,
    provider: SelectableProvider,
    fallbackFrom: SelectableProvider | null,
  ): void {
    if (fallbackFrom === null || provider !== 'claude') return;
    const model = (SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_QUOTA_FALLBACK_MODEL ?? '').trim();
    if (!model) return;
    session.modelOverride = model;
    session.simpleTierRun = false;
    logger.info('SESSION', 'Quota fallback run uses the configured fallback model', {
      sessionId: session.sessionDbId,
      model,
      fallbackFrom,
    });
  }
}
