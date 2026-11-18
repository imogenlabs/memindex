import { randomUUID } from 'crypto';
import type { ActiveSession } from '../../worker-types.js';
import type { SessionManager } from '../SessionManager.js';
import type { WorkerRef } from '../agents/types.js';
import { generateContext } from '../../context-generator.js';
import { logger } from '../../../utils/logger.js';
import { SettingsDefaultsManager } from '../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../shared/paths.js';

export async function loadSessionStartContext(
  session: ActiveSession,
  cwd?: string,
): Promise<string> {
  try {
    const context = await generateContext({
      cwd: cwd ?? process.cwd(),
      projects: [session.project],
      platformSource: session.platformSource,
      source: 'compact',
      includeHealthWarning: false,
    }, false, { execution: 'worker' });
    logger.info('SESSION', 'Briefed the observer generation with session-start context', {
      sessionId: session.sessionDbId,
      project: session.project,
      contextChars: context.length,
    });
    return context;
  } catch (error) {
    logger.warn('SESSION', 'Could not build session-start context for the observer generation', {
      sessionId: session.sessionDbId,
    }, error instanceof Error ? error : new Error(String(error)));
    return '';
  }
}

export function openObserverGeneration(session: ActiveSession, initPrompt: string): void {
  const discardedMessages = session.conversationHistory.length;
  session.conversationHistory = [{ role: 'user', content: initPrompt, framing: true }];
  session.observerGenerationId = randomUUID();
  session.lastContextTokens = undefined;
  if (discardedMessages > 0) {
    logger.debug('SESSION', 'Generator start opened a new observer generation', {
      sessionId: session.sessionDbId,
      discardedMessages,
    });
  }
}

export function observesBarePrompts(): boolean {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_OBSERVE_BARE_PROMPTS === 'true';
}

export const MAX_CONSECUTIVE_RECYCLES = 2;

export const OVERFLOW_EXHAUSTED_COOLDOWN_MS = 10 * 60_000;

export interface RecycleOutcome {
  recycled: boolean;
  attempts: number;
}

export async function recycleObserverConversation(
  session: ActiveSession,
  sessionManager: SessionManager,
  worker: WorkerRef | undefined,
  trigger: 'budget' | 'refused',
  detail: string,
): Promise<RecycleOutcome> {
  const attempts = (session.consecutiveContextOverflows ?? 0) + 1;
  session.consecutiveContextOverflows = attempts;

  await sessionManager.resetProcessingToPending(session.sessionDbId, { nothingReachedTheModel: true });

  if (attempts > MAX_CONSECUTIVE_RECYCLES) {
    session.conversationHistory = [];
    session.forceInit = true;
    session.overflowPausedUntilMs = Date.now() + OVERFLOW_EXHAUSTED_COOLDOWN_MS;
    session.abortReason = 'overflow:exhausted';
    abort(session);
    worker?.broadcastProcessingStatus?.();
    logger.error('SESSION', `Observer conversation still does not fit after ${MAX_CONSECUTIVE_RECYCLES} recycles — pausing this session's observer instead of retrying`, {
      sessionId: session.sessionDbId,
      trigger,
      detail,
      consecutiveRecycles: attempts,
    });
    return { recycled: false, attempts };
  }

  const discardedMessages = session.conversationHistory.length;
  session.conversationHistory = [];
  session.forceInit = true;
  session.abortReason = 'overflow:recycle';
  abort(session);
  worker?.broadcastProcessingStatus?.();

  logger.info('SESSION', 'Retiring the observer conversation and starting a fresh generation', {
    sessionId: session.sessionDbId,
    trigger,
    detail,
    discardedMessages,
    consecutiveRecycles: attempts,
  });

  return { recycled: true, attempts };
}

function abort(session: ActiveSession): void {
  try {
    session.abortController.abort();
  } catch {
  }
}
