import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import {
  executeWithWorkerFallback as defaultExecuteWithWorkerFallback,
  getSessionInitRequestTimeoutMs as defaultGetSessionInitRequestTimeoutMs,
  isWorkerFallback as defaultIsWorkerFallback,
  consumeWorkerOutageNotice as defaultConsumeWorkerOutageNotice,
  type WorkerFallbackOptions,
} from '../../shared/worker-utils.js';
import { getProjectContextAsync, getProjectWriteContextAsync } from '../../utils/project-name.js';
import { logger } from '../../utils/logger.js';
import { HOOK_EXIT_CODES, HOOK_TIMEOUTS } from '../../shared/hook-constants.js';
import { shouldTrackProject as defaultShouldTrackProject } from '../../shared/should-track-project.js';
import { loadFromFileOnce as defaultLoadFromFileOnce } from '../../shared/hook-settings.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { unwaitedHookDeadline, unwaitedHookWorkerOptions } from '../../shared/host-hook-limits.js';
import { SERVER_CONTEXT_MAX_LIMIT } from '../../shared/server-context-limits.js';
import { isCodexInternalPrompt, isInternalProtocolPayload, stripT3CodeInstructions } from '../../utils/tag-stripping.js';
import {
  resolveRuntimeContext as defaultResolveRuntimeContext,
  logServerFallback as defaultLogServerFallback,
  type ServerRuntimeContext,
} from '../../services/hooks/runtime-selector.js';
import { isServerClientError, type ServerStartSessionRequest } from '../../services/hooks/server-client.js';
import {
  consumeServerOutageNotice as defaultConsumeServerOutageNotice,
  holdForServer as defaultHoldForServer,
  serverOutboxFor,
  shouldHoldForServer,
} from '../../services/hooks/server-outbox.js';

interface SessionInitResponse {
  sessionDbId: number;
  promptNumber: number;
  skipped?: boolean;
  reason?: string;
  contextInjected?: boolean;
}

interface SemanticContextResponse {
  context: string;
  count: number;
}

const defaultDependencies = {
  executeWithWorkerFallback: defaultExecuteWithWorkerFallback,
  getSessionInitRequestTimeoutMs: defaultGetSessionInitRequestTimeoutMs,
  isWorkerFallback: defaultIsWorkerFallback,
  consumeWorkerOutageNotice: defaultConsumeWorkerOutageNotice,
  loadFromFileOnce: defaultLoadFromFileOnce,
  resolveRuntimeContext: defaultResolveRuntimeContext,
  logServerFallback: defaultLogServerFallback,
  holdForServer: defaultHoldForServer,
  consumeServerOutageNotice: defaultConsumeServerOutageNotice,
  shouldTrackProject: defaultShouldTrackProject,
  readHookEnvironment: (): NodeJS.ProcessEnv => process.env,
};

let dependencies = defaultDependencies;

const SESSION_INIT_SERVER_TIMEOUT_DIVISOR = 2;
const SERVER_SEMANTIC_QUERY_MAX_TERMS = 12;
const PRIVATE_BLOCK_RE = /<private\b[^>]*>[\s\S]*?<\/private\s*>/gi;
const SERVER_SEMANTIC_CONTEXT_MAX_CHARS = 10_000;
const SESSION_INIT_MIN_REMAINING_TIMEOUT_MS = 500;
const CODEX_SESSION_INIT_REQUEST_TIMEOUT_MS = 2_000;

export function setSessionInitDependenciesForTesting(
  overrides: Partial<typeof defaultDependencies> = {},
): void {
  dependencies = { ...defaultDependencies, ...overrides };
}

export class SessionPromptNotRecordedError extends Error {
  constructor(readonly reason: string) {
    super(`session-init did not record the prompt (${reason})`);
    this.name = 'SessionPromptNotRecordedError';
  }
}

export const sessionInitHandler: EventHandler = {
  execute(input: NormalizedHookInput): Promise<HookResult> {
    return sessionInit.run(input, false);
  },
};

export function recordSessionPrompt(input: NormalizedHookInput): Promise<HookResult> {
  return sessionInit.run(input, true);
}

export const isQwenTranscriptPath = (transcriptPath: string | undefined): boolean => {
  if (!transcriptPath) return false;
  return transcriptPath.replace(/\\/g, '/').includes('/.qwen/');
};

export const isQwenCodeHookEvent = (
  transcriptPath: string | undefined,
  environment: NodeJS.ProcessEnv = process.env,
): boolean => {
  if (!transcriptPath) return false;
  if (environment.QWEN_PROJECT_DIR) return true;
  return isQwenTranscriptPath(transcriptPath);
};

const sessionInit = {
  async run(input: NormalizedHookInput, requireRecordedPrompt: boolean): Promise<HookResult> {
    const eventOccurredAtEpochMs = input.spoolAtEpochMs ?? Date.now();
    const { sessionId } = input;
    const rawPrompt = input.prompt && stripT3CodeInstructions(input.prompt);
    const submittedPrompt = input.submittedPrompt && stripT3CodeInstructions(input.submittedPrompt);
    const cwd = input.cwd ?? process.cwd();  

    if (!sessionId) {
      logger.warn('HOOK', 'session-init: No sessionId provided, skipping (Codex CLI or unknown platform)');
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    if (!dependencies.shouldTrackProject(cwd)) {
      logger.info('HOOK', 'Project excluded from tracking', { cwd });
      return { continue: true, suppressOutput: true };
    }

    if (rawPrompt && isInternalProtocolPayload(rawPrompt)) {
      logger.debug('HOOK', 'session-init: skipping internal protocol payload', {
        preview: rawPrompt.slice(0, 80),
      });
      return { continue: true, suppressOutput: true };
    }

    if (rawPrompt && normalizePlatformSource(input.platform) === 'codex' && isCodexInternalPrompt(rawPrompt)) {
      logger.debug('HOOK', 'session-init: skipping a Codex internal helper prompt', {
        reason: 'internal_system_prompt',
        preview: rawPrompt.slice(0, 80),
      });
      return { continue: true, suppressOutput: true };
    }

    if (submittedPrompt === null) {
      logger.debug('HOOK', 'session-init: host reported no user-submitted text; not storing a prompt', {
        sessionId,
      });
      return { continue: true, suppressOutput: true };
    }

    if (
      submittedPrompt === undefined &&
      !rawPrompt?.trim() &&
      isQwenCodeHookEvent(input.transcriptPath, dependencies.readHookEnvironment())
    ) {
      logger.debug('HOOK', 'session-init: Qwen send carried no submitted_prompt and no prompt text; not storing a prompt', {
        sessionId,
      });
      return { continue: true, suppressOutput: true };
    }

    const effectivePrompt = submittedPrompt ?? rawPrompt;
    const prompt = (!effectivePrompt || !effectivePrompt.trim()) ? '[media prompt]' : effectivePrompt;

    const projectContext = await getProjectWriteContextAsync(cwd);
    const project = projectContext.primary;
    // The temporary write fallback must not change semantic recall scope.
    const recallContext = projectContext.allProjects.includes(project) ? projectContext : await getProjectContextAsync(cwd);
    const platformSource = normalizePlatformSource(input.platform);
    const settings = dependencies.loadFromFileOnce();
    const semanticInject = isSemanticInjectOn(settings);

    const runtime = dependencies.resolveRuntimeContext();
    const sessionInitStartedAt = Date.now();
    const sessionInitTimeoutMs = dependencies.getSessionInitRequestTimeoutMs();
    const unwaitedDeadline = unwaitedHookDeadline(
      { platform: platformSource, hookDeadlineEpochMs: input.hookDeadlineEpochMs },
      sessionInitStartedAt,
    );
    if (runtime.runtime === 'server') {
      const startRequest = buildServerSessionStartRequest(runtime, input, sessionId, platformSource, project, prompt);
      try {
        await startServerSession(
          runtime,
          startRequest,
          Math.max(
            SESSION_INIT_MIN_REMAINING_TIMEOUT_MS,
            Math.floor(sessionInitTimeoutMs / SESSION_INIT_SERVER_TIMEOUT_DIVISOR),
          ),
        );
        const additionalContext = semanticInject
          ? await readServerSemanticContext(runtime, prompt, recallContext.allProjects, platformSource, settings, sessionInitStartedAt, sessionInitTimeoutMs)
          : '';
        if (additionalContext) {
          return {
            continue: true,
            suppressOutput: true,
            hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext },
          };
        }
        return { continue: true, suppressOutput: true };
      } catch (error: unknown) {
        if (shouldHoldForServer(error)) {
          dependencies.logServerFallback(error.kind, {
            status: error.status,
            message: error.message,
            route: '/v1/sessions/start',
            held: true,
          });
          const outbox = serverOutboxFor(runtime);
          dependencies.holdForServer({ op: 'session_start', request: startRequest }, outbox);
          const outageNotice = dependencies.consumeServerOutageNotice(sessionId, outbox);
          // Hosts that show no systemMessage (Kimi, Grok, Muse) still pass context on.
          return {
            continue: true,
            suppressOutput: true,
            exitCode: HOOK_EXIT_CODES.SUCCESS,
            ...(outageNotice ? {
              systemMessage: outageNotice,
              hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: outageNotice },
            } : {}),
          };
        }
        if (isServerClientError(error) && error.isFallbackEligible()) {
          dependencies.logServerFallback(error.kind, {
            status: error.status,
            message: error.message,
            route: '/v1/sessions/start',
          });
        } else {
          logger.error('HOOK', 'Server session-start failed (non-recoverable)', {
            error: error instanceof Error ? error.message : String(error),
          });
          return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
        }
      }
    }

    if (isReadOnlyRecall(dependencies.readHookEnvironment())) {
      const recalled = semanticInject
        ? await readWorkerSemanticContext(settings, prompt, recallContext.primary, recallContext.allProjects, platformSource, sessionInitStartedAt, sessionInitTimeoutMs, unwaitedDeadline)
        : '';
      return recalled
        ? { continue: true, suppressOutput: true, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: recalled } }
        : { continue: true, suppressOutput: true };
    }

    logger.debug('HOOK', 'session-init: Calling /api/sessions/init', { contentSessionId: sessionId, project });
    const initTimeoutMs = remainingSessionInitTimeoutMs(sessionInitStartedAt, sessionInitTimeoutMs);
    if (initTimeoutMs < SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) {
      logger.warn('HOOK', 'session-init: skipping the worker call because the prompt budget is spent', {
        contentSessionId: sessionId,
        project,
        remainingMs: initTimeoutMs,
      });
      if (requireRecordedPrompt) throw new SessionPromptNotRecordedError('budget_exhausted');
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const initResult = await dependencies.executeWithWorkerFallback<SessionInitResponse>(
      '/api/sessions/init',
      'POST',
      {
        contentSessionId: sessionId,
        project,
        prompt,
        platformSource,
        cwd,
        projectKeySource: projectContext.keySource,
        eventOccurredAtEpochMs,
      },
      workerSessionInitOptions(platformSource, initTimeoutMs, unwaitedDeadline),
    );

    if (dependencies.isWorkerFallback(initResult)) {
      if (requireRecordedPrompt) {
        throw new SessionPromptNotRecordedError('reason' in initResult ? initResult.reason : 'worker_fallback');
      }
      const outageNotice = await dependencies.consumeWorkerOutageNotice(sessionId, { bounded: unwaitedDeadline !== undefined });
      return {
        continue: true,
        suppressOutput: true,
        exitCode: HOOK_EXIT_CODES.SUCCESS,
        ...(outageNotice ? {
          systemMessage: outageNotice,
          hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: outageNotice },
        } : {}),
      };
    }

    if (typeof initResult?.sessionDbId !== 'number') {
      logger.failure('HOOK', 'Session initialization returned malformed response', { contentSessionId: sessionId, project });
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const sessionDbId = initResult.sessionDbId;
    const promptNumber = initResult.promptNumber;

    logger.debug('HOOK', 'session-init: Received from /api/sessions/init', { sessionDbId, promptNumber, skipped: initResult.skipped, contextInjected: initResult.contextInjected });

    logger.debug('HOOK', `[ALIGNMENT] Hook Entry | contentSessionId=${sessionId} | prompt#=${promptNumber} | sessionDbId=${sessionDbId}`);

    if (initResult.skipped && initResult.reason === 'private') {
      logger.info('HOOK', `INIT_COMPLETE | sessionDbId=${sessionDbId} | promptNumber=${promptNumber} | skipped=true | reason=private`, {
        sessionId: sessionDbId
      });
      return { continue: true, suppressOutput: true };
    }

    const additionalContext = semanticInject
      ? await readWorkerSemanticContext(settings, prompt, recallContext.primary, recallContext.allProjects, platformSource, sessionInitStartedAt, sessionInitTimeoutMs, unwaitedDeadline)
      : '';

    logger.info('HOOK', `INIT_COMPLETE | sessionDbId=${sessionDbId} | promptNumber=${promptNumber} | project=${project}`, {
      sessionId: sessionDbId
    });

    if (additionalContext) {
      return {
        continue: true,
        suppressOutput: true,
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext
        }
      };
    }

    return { continue: true, suppressOutput: true };
  }
};

function buildServerSessionStartRequest(
  runtime: ServerRuntimeContext,
  input: NormalizedHookInput,
  sessionId: string,
  platformSource: string,
  project: string,
  prompt: string,
): ServerStartSessionRequest {
  return {
    projectId: runtime.projectId,
    externalSessionId: sessionId,
    contentSessionId: sessionId,
    agentId: input.agentId ?? null,
    agentType: input.agentType ?? null,
    platformSource,
    metadata: { project, prompt },
  };
}

async function startServerSession(
  runtime: ServerRuntimeContext,
  request: ServerStartSessionRequest,
  timeoutMs: number,
): Promise<void> {
  await runtime.client.startSession(request, { timeoutMs });
  logger.info('HOOK', 'session-init: server session started', {
    contentSessionId: request.contentSessionId,
    project: request.metadata?.project,
  });
}

export function buildServerSemanticQuery(prompt: string): string | null {
  const words = prompt.replace(PRIVATE_BLOCK_RE, ' ').toLowerCase().match(/[\p{L}\p{N}_]{4,}/gu) ?? [];
  const distinct = [...new Set(words)].slice(0, SERVER_SEMANTIC_QUERY_MAX_TERMS);
  return distinct.length > 0 ? distinct.join(' or ') : null;
}

async function readServerSemanticContext(
  runtime: ServerRuntimeContext,
  prompt: string,
  folderProjects: string[],
  platformSource: string,
  settings: { MEMINDEX_SEMANTIC_INJECT_LIMIT?: string },
  startedAt: number,
  budgetMs: number,
): Promise<string> {
  if (prompt.length < 20 || prompt === '[media prompt]') return '';
  const query = buildServerSemanticQuery(prompt);
  if (!query) return '';
  const timeoutMs = remainingSessionInitTimeoutMs(startedAt, budgetMs);
  if (timeoutMs < SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) {
    logger.warn('HOOK', 'session-init: skipping server semantic injection because the prompt budget is spent', {
      remainingMs: timeoutMs,
    });
    return '';
  }
  try {
    const result = await runtime.client.contextObservations({
      projectId: runtime.projectId,
      query,
      limit: Math.min(SERVER_CONTEXT_MAX_LIMIT, parseSemanticInjectLimit(settings.MEMINDEX_SEMANTIC_INJECT_LIMIT || '5')),
      platformSource,
      ...(folderProjects.length > 0 ? { folderProjects: folderProjects.slice(0, 20) } : {}),
    }, { timeoutMs });
    const count = Array.isArray(result?.observations) ? result.observations.length : 0;
    logger.debug('HOOK', `Server semantic injection: ${count} observations for prompt`, { count });
    return typeof result?.context === 'string' ? result.context.slice(0, SERVER_SEMANTIC_CONTEXT_MAX_CHARS) : '';
  } catch (error) {
    logger.warn('HOOK', 'session-init: server semantic context unavailable', {
      error: error instanceof Error ? error.message : String(error),
    });
    return '';
  }
}

function isSemanticInjectOn(settings: { MEMINDEX_SEMANTIC_INJECT?: string; MEMINDEX_MODE?: string }): boolean {
  const value = String(settings.MEMINDEX_SEMANTIC_INJECT).toLowerCase();
  if (value === 'auto') return String(settings.MEMINDEX_MODE).toLowerCase() === 'personal';
  return value === 'true';
}

function isReadOnlyRecall(env: NodeJS.ProcessEnv): boolean {
  const value = String(env.MEMINDEX_READ_ONLY ?? '').toLowerCase();
  return value === '1' || value === 'true';
}

async function readWorkerSemanticContext(
  settings: { MEMINDEX_SEMANTIC_INJECT_LIMIT?: string; MEMINDEX_SEMANTIC_INJECT_FORMAT?: string },
  prompt: string,
  project: string,
  allProjects: string[],
  platformSource: string,
  startedAt: number,
  budgetMs: number,
  unwaitedDeadline: number | undefined,
): Promise<string> {
  if (!prompt || prompt.length < 20 || prompt === '[media prompt]') return '';
  const timeoutMs = remainingSessionInitTimeoutMs(startedAt, budgetMs);
  if (timeoutMs < SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) {
    logger.warn('HOOK', 'session-init: skipping semantic injection because the prompt budget is spent', { project, remainingMs: timeoutMs });
    return '';
  }
  const semanticOptions = workerSessionInitOptions(platformSource, timeoutMs, unwaitedDeadline);
  const result = await dependencies.executeWithWorkerFallback<SemanticContextResponse>(
    '/api/context/semantic',
    'POST',
    { q: prompt, project, projects: allProjects, limit: settings.MEMINDEX_SEMANTIC_INJECT_LIMIT || '5', format: settings.MEMINDEX_SEMANTIC_INJECT_FORMAT, platformSource, budgetMs: semanticOptions.timeoutMs ?? timeoutMs },
    semanticOptions,
  );
  if (dependencies.isWorkerFallback(result) || !result?.context) return '';
  logger.debug('HOOK', `Semantic injection: ${result.count} matches for prompt`, { project, count: result.count });
  return result.context;
}

function parseSemanticInjectLimit(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 5;
  return parsed;
}

function remainingSessionInitTimeoutMs(startedAt: number, timeoutMs: number): number {
  return Math.max(0, timeoutMs - (Date.now() - startedAt));
}

function workerSessionInitOptions(platformSource: string, budgetLeftMs: number, unwaitedDeadline: number | undefined): WorkerFallbackOptions {
  if (unwaitedDeadline !== undefined) {
    return unwaitedHookWorkerOptions(Math.min(unwaitedDeadline, Date.now() + budgetLeftMs));
  }
  if (platformSource === 'codex') {
    return {
      workerStartupTimeoutMs: HOOK_TIMEOUTS.POST_SPAWN_WAIT,
      timeoutMs: Math.min(CODEX_SESSION_INIT_REQUEST_TIMEOUT_MS, budgetLeftMs),
    };
  }
  return { timeoutMs: budgetLeftMs };
}
