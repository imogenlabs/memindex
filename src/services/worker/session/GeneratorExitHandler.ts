import type { ActiveSession } from '../../worker-types.js';
import type { SessionManager } from '../SessionManager.js';
import type { SessionCompletionHandler } from './SessionCompletionHandler.js';
import { logger } from '../../../utils/logger.js';
import { getSdkProcessForSession, ensureSdkProcessExit } from '../../../supervisor/process-registry.js';
import { abortCategoryOf, CAPTURE_DISABLED_ABORT_REASON, PRESERVED_ABORT_CATEGORIES } from './abort-reason.js';
import { claudeCredentialFingerprint } from '../../../shared/claude-credential-fingerprint.js';

export interface GeneratorExitDependencies {
  sessionManager: SessionManager;
  completionHandler: SessionCompletionHandler;
  resumeGenerator?: (source: string) => void;
}

export async function handleGeneratorExit(
  session: ActiveSession,
  reason: ActiveSession['abortReason'],
  deps: GeneratorExitDependencies
): Promise<void> {
  const { sessionManager, completionHandler } = deps;
  const sessionDbId = session.sessionDbId;

  const tracked = getSdkProcessForSession(sessionDbId);
  if (tracked && !tracked.process.killed && tracked.process.exitCode === null) {
    await ensureSdkProcessExit(tracked, 5000);
  }

  session.generatorPromise = null;
  session.currentProvider = null;

  const abortCategory = abortCategoryOf(reason);
  const resumesOnTransportBackoff = abortCategory === 'transport' && reason !== 'transport:response_stall';
  if (!resumesOnTransportBackoff) {
    sessionManager.clearTransportResume?.(sessionDbId);
  }
  if (abortCategory === CAPTURE_DISABLED_ABORT_REASON) {
    sessionManager.discardBufferedWork(sessionDbId);
    session.pendingAgentId = null;
    session.pendingAgentType = null;
    session.paidSendBudget = undefined;
    session.pausedReason = CAPTURE_DISABLED_ABORT_REASON;
    return;
  }
  if (PRESERVED_ABORT_CATEGORIES.has(abortCategory)) {
    // A dead run cannot confirm its claims. Release them for the next generator,
    // preserving the original enqueue time and dedup identity. MemIndex retains
    // pending work until confirmation or explicit disposal.
    const released = (await sessionManager.resetProcessingToPending?.(sessionDbId)) ?? 0;
    session.pausedReason = abortCategory;
    if (abortCategory === 'auth') {
      session.authPausedAt = Date.now();
      try {
        session.authPausedCredential = claudeCredentialFingerprint();
      } catch {
        session.authPausedCredential = undefined;
      }
    }
    logger.warn('SESSION', `Generator paused for ${abortCategory}; preserving buffered work`, {
      sessionId: sessionDbId,
      pendingCount: sessionManager.getMessageBuffer().getPendingCount(sessionDbId),
      released,
    });
    if (resumesOnTransportBackoff) {
      sessionManager.scheduleTransportResume?.(sessionDbId);
    }
    return;
  }

  if (deps.resumeGenerator) {
    const pendingCount = reason === 'idle'
      ? sessionManager.getMessageBuffer?.()?.getPendingCount(sessionDbId) ?? 0
      : 0;
    if (pendingCount > 0) {
      logger.info('SESSION', 'Work arrived while the idle generator was stopping; starting a fresh one instead of finalizing', {
        sessionId: sessionDbId,
        pendingCount,
      });
      deps.resumeGenerator('idle-teardown');
      return;
    }
    if (reason === null && sessionManager.hasPendingSummarize?.(sessionDbId)) {
      if (sessionManager.claimSummarizeRescue(sessionDbId)) {
        await sessionManager.resetProcessingToPending(sessionDbId);
        logger.warn('SESSION', 'Generator failed with a summarize buffered; starting one rescue pass', {
          sessionId: sessionDbId,
        });
        deps.resumeGenerator('summarize-rescue');
        return;
      }
      logger.warn('SESSION', 'Dropping the buffered summarize after its one rescue pass', { sessionId: sessionDbId });
    }
  }

  logger.info('SESSION', 'Generator exited — finalizing session', { sessionId: sessionDbId, reason });

  try {
    await completionHandler.finalizeSession(sessionDbId);
  } catch (e) {
    const normalized = e instanceof Error ? e : new Error(String(e));
    logger.error('SESSION', 'Finalization failed; forcing in-memory session removal', {
      sessionId: sessionDbId,
      reason
    }, normalized);
  } finally {
    sessionManager.removeSessionImmediate(sessionDbId);
  }
}
