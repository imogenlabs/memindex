import { readJsonFromStdin } from './stdin-reader.js';
import { getPlatformAdapter } from './adapters/index.js';
import { AdapterRejectedInput } from './adapters/errors.js';
import { getEventHandler } from './handlers/index.js';
import type { HookResult } from './types.js';
import { HOOK_EXIT_CODES, isToolHookDisabledByEnv } from '../shared/hook-constants.js';
import {
  installHookStderrBuffer,
  emitModelContext,
  emitDiagnostic,
  exitGraceful,
  resetHookIoState,
  HookStdoutError,
} from '../shared/hook-io.js';
import {
  recordWorkerUnreachable,
  resetWorkerUnreachableState,
  setActiveHookType,
  getActiveHookType,
  isWorkerUnavailableError,
} from '../shared/worker-utils.js';
import { captureCliEvent } from '../services/telemetry/cli-telemetry.js';
import { settleHookSpoolNudges } from './spool-hook-event.js';
import { canonicalIntegrationId } from '../shared/integration-id.js';
import { logger } from '../utils/logger.js';
import { geminiHookDeadline } from '../shared/host-hook-limits.js';

export interface HookCommandOptions {
  skipExit?: boolean;
  stdinSafetyTimeoutMs?: number;
}

export function buildNoOpResult(event: string): HookResult {
  const result: HookResult = { continue: true, suppressOutput: true };
  if (event === 'context') {
    result.hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext: '' };
  }
  return result;
}

export function isNonBlockingHookInputError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (lower.startsWith('malformed json at stdin eof:') || lower.startsWith('incomplete json after ')) {
    return true;
  }

  return lower.includes('transcript path') &&
    (lower.includes('missing') || lower.includes('does not exist'));
}

async function executeHookPipeline(
  adapter: ReturnType<typeof getPlatformAdapter>,
  handler: ReturnType<typeof getEventHandler>,
  platform: string,
  options: HookCommandOptions
): Promise<number> {
  const hookDeadlineEpochMs = geminiHookDeadline({ platform });
  const rawInput = await readJsonFromStdin({ safetyTimeoutMs: options.stdinSafetyTimeoutMs });
  const inputs = adapter.normalizeInputs?.(rawInput) ?? [adapter.normalizeInput(rawInput)];
  let result: HookResult = { continue: true, suppressOutput: true };
  for (const input of inputs) {
    input.platform = platform;
    if (hookDeadlineEpochMs !== undefined) input.hookDeadlineEpochMs = hookDeadlineEpochMs;
    result = await handler.execute(input);
  }

  emitModelContext(adapter, result);
  const exitCode = result.exitCode ?? HOOK_EXIT_CODES.SUCCESS;
  await settleHookSpoolNudges();
  await exitGraceful(options);
  return exitCode;
}

export async function hookCommand(rawPlatform: string, event: string, options: HookCommandOptions = {}): Promise<number> {
  const platform = canonicalIntegrationId(rawPlatform);
  resetHookIoState();
  resetWorkerUnreachableState();
  setActiveHookType(event);

  // Grok auto-discovers Claude plugins as well as its native hooks. Its runner
  // stamps GROK_HOOK_EVENT on both invocations; only the native Grok adapter
  // may record them. Skip before reading stdin or initializing a session so
  // installing both integrations cannot create duplicate observations/prompts.
  if (platform === 'claude-code' && process.env.GROK_HOOK_EVENT) {
    await exitGraceful(options);
    return HOOK_EXIT_CODES.SUCCESS;
  }

  if (isToolHookDisabledByEnv(event)) {
    const adapter = getPlatformAdapter(platform);
    emitModelContext(adapter, buildNoOpResult(event));
    await exitGraceful(options);
    return HOOK_EXIT_CODES.SUCCESS;
  }

  const stderrBuffer = installHookStderrBuffer();

  const adapter = getPlatformAdapter(platform);
  const handler = getEventHandler(event);

  try {
    return await executeHookPipeline(adapter, handler, platform, options);
  } catch (error) {
    if (error instanceof HookStdoutError) throw error;
    if (error instanceof AdapterRejectedInput) {
      logger.warn('HOOK', `Adapter rejected input (${error.reason}), skipping hook`);
      emitModelContext(adapter, buildNoOpResult(event));
      await exitGraceful(options);
      return HOOK_EXIT_CODES.SUCCESS;
    }
    if (isNonBlockingHookInputError(error)) {
      logger.warn('HOOK', `Hook input unavailable, skipping hook: ${error instanceof Error ? error.message : error}`);
      emitModelContext(adapter, buildNoOpResult(event));
      await exitGraceful(options);
      return HOOK_EXIT_CODES.SUCCESS;
    }
    if (isWorkerUnavailableError(error)) {
      logger.warn('HOOK', `Worker unavailable, skipping hook: ${error instanceof Error ? error.message : error}`);
      await recordWorkerUnreachable();
      await exitGraceful(options);
      return HOOK_EXIT_CODES.SUCCESS;
    }

    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error('HOOK', `Hook error: ${errorMessage}`, {}, error instanceof Error ? error : undefined);
    {
      const hookType = getActiveHookType();
      await captureCliEvent('hook_failed', {
        ...(hookType !== null ? { hook_type: hookType } : {}),
        error_mode: 'blocking_error',
        threshold_tripped: false,
      });
    }
    emitDiagnostic(`memindex: hook error, continuing without memory: ${errorMessage}\n`);
    emitModelContext(adapter, buildNoOpResult(event));
    await exitGraceful(options);
    return HOOK_EXIT_CODES.SUCCESS;
  } finally {
    stderrBuffer.restore();
  }
}

export { isWorkerUnavailableError } from '../shared/worker-utils.js';
