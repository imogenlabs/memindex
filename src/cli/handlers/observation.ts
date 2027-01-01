import { isShellCommandSkipped, shellCommandOf } from '../../shared/shell-command-skip.js';
import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import { spoolHookEvent } from '../spool-hook-event.js';
import { geminiHookDeadline } from '../../shared/host-hook-limits.js';
import { logger } from '../../utils/logger.js';
import { getRedactionConfig, redactCredentialReaderResponse } from '../../utils/redaction.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { shouldSkipAgentObservation } from '../../shared/should-skip-agent-observation.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { hookEventBranch } from '../../shared/event-branch.js';
import { isToolSkipped } from '../../shared/is-tool-skipped.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { resolveRuntimeContext, logServerFallback } from '../../services/hooks/runtime-selector.js';
import { isServerClientError, type ServerRecordEventRequest } from '../../services/hooks/server-client.js';
import { drainServerOutbox, holdForServer, serverOutboxFor, shouldHoldForServer } from '../../services/hooks/server-outbox.js';
import { isRecursiveMemoryTool, isExplicitMemoryWrite } from '../../shared/memory-retrieval-tools.js';
import { isPrivateTurn } from '../private-turn.js';

// Keep the server attempt within the five-second Codex observation hook budget.
const SERVER_OBSERVATION_TIMEOUT_MS = 2_000;

function spoolObservation(input: NormalizedHookInput, platformSource: string): HookResult {
  const toolResponse = redactCredentialReaderResponse(
    shellCommandOf(input.toolName!, input.toolInput),
    getRedactionConfig(),
  ) ?? input.toolResponse;
  spoolHookEvent('observation', {
    contentSessionId: input.sessionId,
    platformSource,
    toolName: input.toolName!,
    nativeToolName: input.nativeToolName,
    toolInput: input.toolInput,
    toolResponse,
    cwd: input.cwd,
    agentId: input.agentId,
    agentType: input.agentType,
    toolUseId: input.toolUseId,
  }, input.spoolAtEpochMs);
  return { continue: true, suppressOutput: true };
}

export const observationHandler: EventHandler = {
  async execute(input: NormalizedHookInput): Promise<HookResult> {
    const deadline = geminiHookDeadline(input);
    const { sessionId, cwd, toolName, toolInput, toolResponse } = input;
    const platformSource = normalizePlatformSource(input.platform);

    if (!toolName) {
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    if (isRecursiveMemoryTool(toolName)) {
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    logger.dataIn('HOOK', `PostToolUse: ${toolName}`, {});

    if (!cwd) {
      throw new Error(`Missing cwd in PostToolUse hook input for session ${sessionId}, tool ${toolName}`);
    }

    if (!shouldTrackProject(cwd)) {
      logger.debug('HOOK', 'Project excluded from tracking, skipping observation', { cwd, toolName });
      return { continue: true, suppressOutput: true };
    }

    const skip = shouldSkipAgentObservation(input.agentId, input.agentType, loadFromFileOnce());
    if (skip.skip) {
      logger.debug('HOOK', `Skipping observation: ${skip.reason}`, {
        toolName,
        agentId: input.agentId,
        agentType: input.agentType,
      });
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    if (isExplicitMemoryWrite(toolName)) {
      return spoolObservation(input, platformSource);
    }

    const runtime = resolveRuntimeContext();
    if (runtime.runtime === 'server') {
      if (isPrivateTurn(input)) {
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      if (isToolSkipped(toolName, loadFromFileOnce().MEMINDEX_SKIP_TOOLS, input.nativeToolName)) {
        logger.debug('HOOK', 'Server runtime: tool excluded by MEMINDEX_SKIP_TOOLS', { toolName });
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      if (isShellCommandSkipped(toolName, toolInput, loadFromFileOnce())) {
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      const event: ServerRecordEventRequest = {
        projectId: runtime.projectId,
        contentSessionId: sessionId,
        platformSource,
        sourceType: 'hook',
        eventType: 'tool_use',
        occurredAtEpoch: Date.now(),
        payload: {
          tool_name: toolName,
          tool_input: toolInput,
          tool_response: redactCredentialReaderResponse(shellCommandOf(toolName, toolInput), getRedactionConfig()) ?? toolResponse,
          cwd,
          agentId: input.agentId,
          agentType: input.agentType,
          platformSource,
          tool_use_id: input.toolUseId,
        },
        ...hookEventBranch(cwd),
      };
      try {
        await runtime.client.recordEvent(event, input.platform === 'codex' ? { timeoutMs: SERVER_OBSERVATION_TIMEOUT_MS }
          : deadline === undefined ? undefined : { timeoutMs: Math.max(1, deadline - Date.now()) });
        logger.debug('HOOK', 'Observation sent successfully via server', { toolName });
        await drainServerOutbox(runtime.client, serverOutboxFor(runtime), deadline === undefined ? undefined : { budgetMs: Math.max(0, Math.min(1500, deadline - Date.now())) });
        return { continue: true, suppressOutput: true };
      } catch (error: unknown) {
        if (shouldHoldForServer(error)) {
          logServerFallback(error.kind, { status: error.status, message: error.message, route: '/v1/events', held: true });
          holdForServer({ op: 'event', request: event }, serverOutboxFor(runtime));
          return { continue: true, suppressOutput: true };
        }
        if (isServerClientError(error) && error.isFallbackEligible()) {
          logServerFallback(error.kind, { status: error.status, message: error.message, route: '/v1/events' });
        } else {
          logger.error('HOOK', 'Server event failed (non-recoverable)', {
            error: error instanceof Error ? error.message : String(error),
          });
          return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
        }
      }
    }

    return spoolObservation(input, platformSource);
  },
};
