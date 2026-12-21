
import type { EventHandler, HookResult } from '../types.js';
import { resolveAntigravityPreInvocation } from '../adapters/antigravity-cli.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { isWorkerUnavailableError } from '../../shared/worker-utils.js';
import { logger } from '../../utils/logger.js';
import { contextHandler } from './context.js';
import { sessionInitHandler } from './session-init.js';
import { hasInjected, markInjected } from '../../shared/kimi-context-gate.js';
import { unwaitedHookDeadline } from '../../shared/host-hook-limits.js';
import { takeTimelinePending } from '../../shared/codex-compaction-gate.js';
import { postCompactHandler } from './post-compact.js';
import { observationHandler } from './observation.js';
import { summarizeHandler } from './summarize.js';
import { sessionEndHandler } from './session-end.js';
import { userMessageHandler } from './user-message.js';
import { fileEditHandler } from './file-edit.js';
import { fileContextHandler } from './file-context.js';
import { subagentContextHandler } from './subagent-context.js';

export type EventType =
  | 'context'           
  | 'session-init'      
  | 'session-init-context'
  | 'observation'       
  | 'summarize'         
  | 'session-end'
  | 'user-message'      
  | 'file-edit'         
  | 'file-context'
  | 'subagent-context'
  | 'post-compact';

// agy has no prompt-submit hook, so session-init rides on PreInvocation, which
// fires before every model call. Only the first call of a turn (the newest
// transcript node is the user's input) may record the prompt.
export const sessionInitWithAntigravityTurnsHandler: EventHandler = {
  async execute(input) {
    if (normalizePlatformSource(input.platform) === 'antigravity-cli') {
      return sessionInitHandler.execute(resolveAntigravityPreInvocation(input));
    }
    return sessionInitHandler.execute(input);
  }
};

export const sessionInitContextHandler: EventHandler = {
  async execute(input) {
    // Stamped here, before session-init may copy the input, so both steps share it.
    unwaitedHookDeadline(input);
    let sessionInitResult: HookResult | undefined;
    try {
      sessionInitResult = await sessionInitWithAntigravityTurnsHandler.execute(input);
    } catch (error: unknown) {
      if (isWorkerUnavailableError(error)) {
        throw error;
      }
      logger.warn('HOOK', 'session-init-context: session-init failed, continuing to context', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const semanticContext = sessionInitResult?.hookSpecificOutput?.additionalContext;

    if (input.platform === 'kimi' && input.sessionId && hasInjected(input.sessionId)) {
      logger.debug('HOOK', 'session-init-context: timeline already injected this session, skipping context fetch', {
        sessionId: input.sessionId,
      });
      if (!semanticContext) {
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      return {
        continue: true,
        suppressOutput: true,
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: semanticContext,
        },
      };
    }

    const contextResult = await contextHandler.execute(input);

    const injectedTimeline = contextResult.hookSpecificOutput?.additionalContext;
    if (input.platform === 'kimi' && input.sessionId && typeof injectedTimeline === 'string' && injectedTimeline.length > 0) {
      markInjected(input.sessionId);
    }

    if (!semanticContext) {
      return contextResult;
    }

    const contextAdditionalContext = contextResult.hookSpecificOutput?.additionalContext;
    const mergedContext = contextAdditionalContext
      ? `${semanticContext}\n\n${contextAdditionalContext}`
      : semanticContext;

    return {
      ...contextResult,
      hookSpecificOutput: {
        ...(contextResult.hookSpecificOutput ?? { hookEventName: 'SessionStart' }),
        additionalContext: mergedContext,
      },
    };
  }
};

export const observationWithPendingTimelineHandler: EventHandler = {
  async execute(input) {
    const observationResult = await observationHandler.execute(input);
    if (input.platform !== 'codex' || !takeTimelinePending(input.sessionId, input.agentId)) {
      return observationResult;
    }
    const contextResult = await contextHandler.execute(input);
    const outageNotice = contextResult.systemMessage ? { systemMessage: contextResult.systemMessage } : {};
    const timeline = contextResult.hookSpecificOutput?.additionalContext;
    if (!timeline) return { ...observationResult, ...outageNotice };
    return {
      ...observationResult,
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: timeline },
      ...outageNotice,
    };
  },
};

const handlers: Record<EventType, EventHandler> = {
  'context': contextHandler,
  'session-init': sessionInitWithAntigravityTurnsHandler,
  'session-init-context': sessionInitContextHandler,
  'observation': observationWithPendingTimelineHandler,
  'summarize': summarizeHandler,
  'session-end': sessionEndHandler,
  'user-message': userMessageHandler,
  'file-edit': fileEditHandler,
  'file-context': fileContextHandler,
  'subagent-context': subagentContextHandler,
  'post-compact': postCompactHandler
};

export function getEventHandler(eventType: string): EventHandler {
  const handler = handlers[eventType as EventType];
  if (!handler) {
    logger.warn('HOOK', `Unknown event type: ${eventType}, returning no-op`);
    return {
      async execute() {
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
    };
  }
  return handler;
}

export { contextHandler } from './context.js';
export { sessionInitHandler } from './session-init.js';
export { observationHandler } from './observation.js';
export { summarizeHandler } from './summarize.js';
export { sessionEndHandler } from './session-end.js';
export { userMessageHandler } from './user-message.js';
export { fileEditHandler } from './file-edit.js';
export { fileContextHandler } from './file-context.js';
export { subagentContextHandler } from './subagent-context.js';
