import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import { spoolHookEvent } from '../spool-hook-event.js';
import { geminiHookDeadline } from '../../shared/host-hook-limits.js';
import { logger } from '../../utils/logger.js';
import { extractLastAssistantTurn, extractLastAssistantModel } from '../../shared/transcript-parser.js';
import { randomUUID } from 'crypto';
import { basename } from 'path';
import { detectObservedBilling } from '../../shared/observed-billing.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { HOOK_EXIT_CODES, PRECOMPACT_SUMMARY_TIMEOUT_MS } from '../../shared/hook-constants.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { clearInjected } from '../../shared/kimi-context-gate.js';
import { resolveRuntimeContext, logServerFallback } from '../../services/hooks/runtime-selector.js';
import type { ServerRuntimeContext } from '../../services/hooks/runtime-selector.js';
import { isServerClientError } from '../../services/hooks/server-client.js';
import {
  drainServerOutbox,
  holdForServer,
  sendSummaryToServer,
  serverOutboxFor,
  shouldHoldForServer,
  type ServerSummaryRequest,
} from '../../services/hooks/server-outbox.js';
import { extractAdvisorCalls, isPrivatePrompt } from '../../shared/advisor-transcript.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { isPrivateTurn } from '../private-turn.js';

const ADVISOR_CALLS_PER_REQUEST = 50;

function recordAdvisorCalls(
  sessionId: string,
  transcriptPath: string | undefined,
  cwd: string | undefined,
  platformSource: string,
): void {
  if (!transcriptPath) return;
  if (loadFromFileOnce().MEMINDEX_CAPTURE_ADVISOR_CALLS !== 'true') return;
  if (resolveRuntimeContext().runtime === 'server') return;

  const calls = extractAdvisorCalls(transcriptPath, { currentTurnOnly: true })
    .filter(call => !isPrivatePrompt(call.lastUserMessage ?? ''));
  if (calls.length === 0) return;

  logger.debug('HOOK', 'Stop: spooling advisor calls', { count: calls.length });
  for (let start = 0; start < calls.length; start += ADVISOR_CALLS_PER_REQUEST) {
    spoolHookEvent('advisor_calls', {
      contentSessionId: sessionId,
      platformSource,
      cwd,
      transcriptPath,
      calls: calls.slice(start, start + ADVISOR_CALLS_PER_REQUEST).map(call => ({
        toolUseId: call.toolUseId,
        advice: call.advice,
        advisorModel: call.advisorModel,
        occurredAtEpoch: call.occurredAtEpoch,
        lastUserMessage: call.lastUserMessage,
        transcriptByteOffset: call.transcriptByteOffset,
      })),
    });
  }
}

async function summarizeViaServer(
  runtime: ServerRuntimeContext,
  request: ServerSummaryRequest,
  onProgress: (progress: ServerSummaryRequest) => void,
  deadline?: number,
): Promise<HookResult> {
  await sendSummaryToServer(runtime.client, request, deadline === undefined ? undefined : () => ({ timeoutMs: Math.max(1, deadline - Date.now()) }), onProgress);
  logger.debug('HOOK', 'Summary request queued via server');
  await drainServerOutbox(runtime.client, serverOutboxFor(runtime), deadline === undefined ? undefined : { budgetMs: Math.max(0, Math.min(1500, deadline - Date.now())) });
  return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
}

export const summarizeHandler: EventHandler = {
  async execute(input: NormalizedHookInput): Promise<HookResult> {
    const deadline = geminiHookDeadline(input);
    if (input.cwd && !shouldTrackProject(input.cwd)) {
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    if (input.stopHookActive === true) {
      logger.debug('HOOK', 'Skipping summary: Stop hook re-entry detected (stop_hook_active)', {
        sessionId: input.sessionId,
      });
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    if (input.agentId) {
      logger.debug('HOOK', 'Skipping summary: subagent context detected', {
        sessionId: input.sessionId,
        agentId: input.agentId,
        agentType: input.agentType
      });
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const { sessionId, transcriptPath } = input;

    if (!sessionId) {
      logger.warn('HOOK', 'summarize: No sessionId provided, skipping');
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    if (input.platform === 'kimi' && input.hookEventName === 'PreCompact') {
      clearInjected(sessionId);
    }

    try {
      recordAdvisorCalls(sessionId, transcriptPath, input.cwd, normalizePlatformSource(input.platform));
    } catch (err) {
      logger.warn('HOOK', 'Advisor-call capture failed; continuing with summary', {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    let lastAssistantMessage = '';
    let observedModel: string | undefined;
    let turnId = input.turnId;
    const tailOptions = { includeTurnId: input.platform === 'claude-code' };

    if (input.lastAssistantMessage?.trim()) {
      lastAssistantMessage = stripMemoryTags(input.lastAssistantMessage);
      try {
        if (transcriptPath && input.platform === 'claude-code' && !turnId) {
          const turn = extractLastAssistantTurn(transcriptPath, true, tailOptions);
          observedModel = turn.model;
          turnId = turn.turnId;
        } else {
          observedModel = transcriptPath ? extractLastAssistantModel(transcriptPath) : undefined;
        }
      } catch (err) {
        logger.warn('HOOK', `Stop hook: could not read observed model from transcript for session ${sessionId}: ${err instanceof Error ? err.message : err}`);
      }
    } else {
      if (!transcriptPath) {
        logger.debug('HOOK', `No transcriptPath in Stop hook input for session ${sessionId} - skipping summary`);
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }

      try {
        const turn = extractLastAssistantTurn(transcriptPath, true, tailOptions);
        lastAssistantMessage = stripMemoryTags(turn.text);
        observedModel = turn.model;
        turnId ??= turn.turnId;
      } catch (err) {
        logger.warn('HOOK', `Stop hook: failed to extract last assistant message for session ${sessionId}: ${err instanceof Error ? err.message : err}`);
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
    }

    if (!lastAssistantMessage || !lastAssistantMessage.trim()) {
      logger.debug('HOOK', 'No assistant message available - skipping summary', {
        sessionId,
        transcriptPath
      });
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    logger.dataIn('HOOK', 'Stop: Requesting summary', {
      hasLastAssistantMessage: !!lastAssistantMessage
    });

    const platformSource = normalizePlatformSource(input.platform);

    const observedBilling = input.platform === 'claude-code' ? detectObservedBilling() : undefined;

    const runtime = resolveRuntimeContext();
    if (runtime.runtime === 'server') {
      if (isPrivateTurn(input)) {
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      const request: ServerSummaryRequest = {
        projectId: runtime.projectId,
        contentSessionId: sessionId,
        platformSource,
        lastAssistantMessage,
        occurredAtEpoch: Date.now(),
      };
      let progress = request;
      try {
        return await summarizeViaServer(runtime, request, done => { progress = done; }, deadline);
      } catch (error: unknown) {
        if (shouldHoldForServer(error)) {
          logServerFallback(error.kind, { status: error.status, message: error.message, route: '/v1/sessions/end', held: true });
          // Hold what is left to do, so a replay does not repeat steps the server already took.
          holdForServer({ op: 'summarize', request: progress }, serverOutboxFor(runtime));
          return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
        }
        if (isServerClientError(error) && error.isFallbackEligible()) {
          logServerFallback(error.kind, {
            status: error.status,
            message: error.message,
            route: '/v1/sessions/end',
          });
        } else {
          logger.error('HOOK', 'Server summarize failed (non-recoverable)', {
            error: error instanceof Error ? error.message : String(error),
          });
          return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
        }
      }
    }

    if (input.platform === 'claude-code' || input.platform === 'gemini') turnId ??= randomUUID();
    const capturePath = spoolHookEvent('summarize', {
      contentSessionId: sessionId,
      platformSource,
      lastAssistantMessage,
      observedModel,
      observedBilling,
      ...(turnId ? { turnId } : {}),
    }, input.spoolAtEpochMs);

    if (input.platform === 'claude-code' && input.hookEventName === 'PreCompact') {
      try {
        const response = await workerHttpRequest('/api/spool/nudge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ waitForSummary: true, contentSessionId: sessionId, platformSource, captureKey: basename(capturePath, '.json') }),
          timeoutMs: PRECOMPACT_SUMMARY_TIMEOUT_MS,
        });
        const outcome = await response.json() as { status?: string };
        if (!response.ok || outcome.status !== 'settled') {
          logger.warn('HOOK', 'PreCompact summary did not settle before the deadline', { sessionId, status: outcome.status });
        }
      } catch (error) {
        logger.warn('HOOK', 'PreCompact summary wait unavailable; capture remains in the normal pipeline', {
          sessionId, error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    logger.debug('HOOK', 'Summary request spooled, exiting hook');
    return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
  },
};
