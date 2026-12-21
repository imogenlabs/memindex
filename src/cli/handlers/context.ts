import { projectsQueryString } from '../../shared/project-list.js';
import { authenticatedViewerUrl, verifiedViewerLink } from '../../shared/worker-auth.js';
import { workerRestartUrl } from '../../shared/observer-health.js';
import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import {
  executeWithWorkerFallback,
  isWorkerFallback,
  getWorkerPort,
  getViewerBaseUrl,
  getViewerSshTunnelHint,
  consumeWorkerOutageNotice,
} from '../../shared/worker-utils.js';
import { getProjectContext } from '../../utils/project-name.js';
import { HOOK_EXIT_CODES, HOOK_TIMEOUTS } from '../../shared/hook-constants.js';
import { logger } from '../../utils/logger.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { readStaleMarker } from '../../shared/oauth-token.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { MEMORY_PLUGIN_INSTRUCTIONS } from '../../shared/memory-instructions.js';
import { resolveRuntimeContext, type ServerRuntimeContext } from '../../services/hooks/runtime-selector.js';
import type { ContextInput } from '../../services/context/types.js';
import { geminiHookDeadline, serverSessionStartBudgetMs, unwaitedHookDeadline, unwaitedHookWorkerOptions } from '../../shared/host-hook-limits.js';
import {
  contextCacheKeys, fillContextPlaceholders, readContextCache,
  readContextProjectCatalog, saveContextProjectCatalog,
} from '../../shared/context-cache.js';
import { sendBranchToHosting } from '../../shared/event-branch.js';
import { currentBranch, mergeStateToken } from '../../shared/git-branch.js';
import { endlessModePointer } from './endless-mode.js';
import { sessionStartOfferLine } from '../../npx-cli/install/hosting-offer.js';
import { probeHostFor, sessionStartSaveWarning } from '../../shared/save-status.js';
import { parseProviderBySource } from '../../shared/note-writer-switches.js';
import { clearTimelinePending } from '../../shared/codex-compaction-gate.js';
import { DATA_DIR } from '../../shared/paths.js';
import { CONTEXT_OUTPUT_LIMIT } from '../../services/context/ContextBudget.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { codexScreenList } from '../../shared/codex-screen-list.js';
import { currentHealthNotice } from '../../shared/health-notice.js';

export function sessionStartBannerFooter(viewerUrl: string, hostingOffer: string | null, tunnelHint: string | null): string {
  return `\n\nView Observations Live @ ${viewerUrl}${hostingOffer ? `\n${hostingOffer}` : ''}${tunnelHint ? `\n${tunnelHint}` : ''}`;
}

/**
 * The user-visible SessionStart `systemMessage`: the once-per-session
 * worker-outage notice, the terminal preview, then the footer. Claude Code
 * replaces a field over CONTEXT_OUTPUT_LIMIT with a saved-to-disk stub
 * (#5079), and neither the notice nor a server-runtime viewer URL is bounded
 * by the preview reserve, so the message is measured whole: when it
 * is over, the preview is cut at a line boundary until it fits. The notice and
 * the footer are never cut. With no preview (banner off) the notice is the
 * whole message.
 */
export function composeSessionStartSystemMessage(
  preview: string | null,
  footer: string,
  workerOutageNotice: string | null,
  limit: number = CONTEXT_OUTPUT_LIMIT,
): string | undefined {
  if (preview === null) return workerOutageNotice ?? undefined;
  const noticePrefix = workerOutageNotice ? `${workerOutageNotice}\n\n` : '';
  const previewRoom = limit - noticePrefix.length - footer.length;
  let fittedPreview = preview;
  if (preview.length > previewRoom) {
    const previewCutToRoom = previewRoom > 0 ? preview.slice(0, previewRoom) : '';
    const lastLineBreak = previewCutToRoom.lastIndexOf('\n');
    fittedPreview = lastLineBreak > 0 ? previewCutToRoom.slice(0, lastLineBreak) : '';
    logger.debug('HOOK', 'SessionStart terminal preview cut at a line boundary to keep systemMessage within the field cap', {
      previewChars: preview.length,
      keptPreviewChars: fittedPreview.length,
      noticeChars: noticePrefix.length,
      footerChars: footer.length,
      limit,
    });
  }
  const systemMessage = `${noticePrefix}${fittedPreview}${footer}`;
  if (systemMessage.length > limit) {
    logger.warn('HOOK', 'SessionStart systemMessage is over the field cap even with no preview', {
      systemMessageChars: systemMessage.length,
      limit,
    });
  }
  return systemMessage;
}

function composeSessionStartContext(body: string, instructions: string, preserveTail = false): string {
  const bodyBudget = CONTEXT_OUTPUT_LIMIT - instructions.length - (instructions ? 2 : 0);
  let boundedBody = retainTextHeadTail(body, bodyBudget, 0).head;
  if (preserveTail && body.length > bodyBudget) {
    const marker = '\n[…]\n';
    const available = Math.max(0, bodyBudget - marker.length);
    const { head, tail } = retainTextHeadTail(body, Math.ceil(available / 2), Math.floor(available / 2));
    boundedBody = head + marker + tail;
  }
  return [boundedBody, instructions].filter(Boolean).join('\n\n');
}

async function renderSessionStartFromServer(
  runtime: ServerRuntimeContext,
  contextInput: ContextInput,
  withColoredTerminalRender: boolean,
  modeId: string,
  host: string | undefined,
  deadline?: number,
): Promise<{ model: string; terminal: string }> {
  const [{ generateServerSessionStartContext }, { ModeManager }] = await Promise.all([
    import('../../services/context/ContextBuilder.js'),
    import('../../services/domain/ModeManager.js'),
  ]);
  ModeManager.getInstance().loadMode(modeId);
  const { model, terminal } = await generateServerSessionStartContext(runtime, contextInput, {
    withTerminalRender: withColoredTerminalRender,
    timeoutMs: Math.min(serverSessionStartBudgetMs(host), deadline === undefined ? Infinity : Math.max(1, deadline - Date.now())),
  });
  return { model, terminal: terminal ?? model };
}

function allProjectScope(projects: string[], checkoutProjects: string[]): string[] {
  return [...new Set(projects.filter(project => !checkoutProjects.includes(project)))].sort().concat(checkoutProjects);
}

function storedCatalogScope(
  settings: { MEMINDEX_CONTEXT_PROJECTS?: string; MEMINDEX_EXCLUDED_PROJECTS?: string },
  checkoutProjects: string[],
): string[] | null {
  if (settings.MEMINDEX_CONTEXT_PROJECTS !== 'all' || settings.MEMINDEX_EXCLUDED_PROJECTS?.trim()) return null;
  const stored = readContextProjectCatalog();
  return stored ? allProjectScope(stored, checkoutProjects) : null;
}

export async function resolveSessionStartProjects(
  settings: { MEMINDEX_CONTEXT_PROJECTS?: string; MEMINDEX_EXCLUDED_PROJECTS?: string },
  checkoutProjects: string[],
  runtime: 'worker' | 'server',
  deadline?: number,
): Promise<string[]> {
  if (settings.MEMINDEX_CONTEXT_PROJECTS !== 'all' || runtime === 'server') return checkoutProjects;
  // The catalog has names only, so it cannot enforce path-based exclusions.
  if (/[\\/]/.test(settings.MEMINDEX_EXCLUDED_PROJECTS ?? '')) return checkoutProjects;
  try {
    const catalog = await executeWithWorkerFallback<{ projects?: unknown }>('/api/projects', 'GET', undefined, {
      workerStartupTimeoutMs: Math.min(HOOK_TIMEOUTS.POST_SPAWN_WAIT, deadline === undefined ? Infinity : Math.max(0, deadline - Date.now())),
      timeoutMs: Math.min(2_000, deadline === undefined ? Infinity : Math.max(1, deadline - Date.now())),
      ...(deadline === undefined ? {} : { deadlineEpochMs: deadline }),
    });
    if (isWorkerFallback(catalog) || !Array.isArray(catalog?.projects)) return checkoutProjects;
    const projects = catalog.projects.filter((project): project is string => typeof project === 'string' && project.trim().length > 0);
    saveContextProjectCatalog(projects);
    return allProjectScope(projects.filter(project => !isProjectExcluded(project, settings.MEMINDEX_EXCLUDED_PROJECTS ?? '')), checkoutProjects);
  } catch (error) {
    logger.debug('HOOK', 'Project catalog unavailable; using checkout context', {
      error: error instanceof Error ? error.message : String(error),
    });
    return checkoutProjects;
  }
}

export const contextHandler: EventHandler = {
  async execute(input: NormalizedHookInput): Promise<HookResult> {
    const deadline = geminiHookDeadline(input);
    const unwaitedDeadline = unwaitedHookDeadline(input);
    // Devin drops context replies that name a different lifecycle event.
    const hookEventName = input.platform === 'devin' && input.hookEventName === 'PostCompaction'
      ? 'PostCompaction' : 'SessionStart';
    const emptyResult: HookResult = {
      hookSpecificOutput: { hookEventName, additionalContext: '' },
      exitCode: HOOK_EXIT_CODES.SUCCESS,
    };

    if (input.platform === 'codex') clearTimelinePending(input.sessionId, input.agentId);

    const cwd = input.cwd ?? process.cwd();

    if (!shouldTrackProject(cwd)) {
      return emptyResult;
    }

    const settings = loadFromFileOnce();
    const memoryInstructions = settings.MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED === 'false' ? '' : MEMORY_PLUGIN_INSTRUCTIONS;

    const bottlePointer = await endlessModePointer(input, cwd, settings as unknown as Record<string, unknown>);
    if (bottlePointer !== null) {
      return {
        hookSpecificOutput: {
          hookEventName,
          additionalContext: composeSessionStartContext(bottlePointer, memoryInstructions, true),
        },
      };
    }

    if (input.platform === 'claude-code' && input.sessionSource === 'resume') {
      return emptyResult;
    }

    const context = getProjectContext(cwd);
    const sessionSource = input.sessionSource ?? 'startup';
    const sourceParam = sessionSource === 'startup' ? '' : `&source=${sessionSource}`;
    const branch = settings.MEMINDEX_BRANCH_MEMORY_ENABLED === 'false' ? null : currentBranch(cwd);

    emptyResult.hookSpecificOutput!.additionalContext = memoryInstructions;
    // Codex shows a SessionStart systemMessage under the prompt as "Hook ·" and
    // still hands the model the additionalContext (measured on Codex 0.177.3:
    // 9,000 characters of context beside an 8,000 character systemMessage
    // reached the model whole; longer context is cut to its start and end,
    // never dropped). Subagent starts and the timeline re-sent after
    // compaction stay off screen.
    const showTerminalOutput =
      settings.MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT === 'true'
      && (input.platform !== 'codex' || input.hookEventName === 'SessionStart');

    const runtime = resolveRuntimeContext();
    const serverRuntime = runtime.runtime === 'server' ? runtime : null;
    const normalizedPlatformSource = input.platform
      ? normalizePlatformSource(input.platform)
      : undefined;
    const platformSourceParam = input.platform && settings.MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES !== 'true'
      ? `&platformSource=${encodeURIComponent(normalizedPlatformSource!)}`
      : '';
    const showLastMessage = settings.MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE === 'true';
    const preferLiveContext = showLastMessage
      || (input.platform === 'claude-code' && input.sessionSource === 'compact');
    const fallbackSetting = String(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER ?? '').trim();
    const providerMap = parseProviderBySource(settings.MEMINDEX_PROVIDER_BY_SOURCE);
    const usesClaudeCredentials = (settings.MEMINDEX_PROVIDER || 'claude') === 'claude'
      || fallbackSetting === 'claude' || fallbackSetting === ''
      || (providerMap.ok && Object.values(providerMap.map).includes('claude'));
    const staleReason = usesClaudeCredentials ? readStaleMarker() : null;
    const staleHint = staleReason
      ? `[memindex] Claude Code OAuth token is stale: ${staleReason}\nRun /login in Claude Code (or \`claude auth login\` in a terminal) to refresh it.`
      : '';
    const bodyRoom = CONTEXT_OUTPUT_LIMIT - memoryInstructions.length - (memoryInstructions ? 2 : 0)
      - staleHint.length - (staleHint ? 2 : 0);
    const cacheNowEpochMs = Date.now();
    const mergeToken = branch ? mergeStateToken(cwd) : null;
    const readCachedVariant = (projects: string[], colors: boolean): string | null => {
      if (serverRuntime) return null;
      const keys = contextCacheKeys(projects, platformSourceParam ? normalizedPlatformSource : undefined, colors, cwd, branch, mergeToken);
      const cached = readContextCache(keys, cacheNowEpochMs);
      if (!cached) return null;
      const filled = fillContextPlaceholders(cached.body, cacheNowEpochMs, cached.placeholderNonce, sessionSource);
      // Try a smaller candidate instead of cutting an all-project block to fit.
      if (!colors && filled.length > bodyRoom) return null;
      logger.debug('HOOK', 'SessionStart context served from the context cache', {
        colors,
        renderedAgoMs: cacheNowEpochMs - cached.renderedAtEpochMs,
      });
      return filled;
    };
    const priorScope = serverRuntime ? null : storedCatalogScope(settings, context.allProjects);
    const storedHit = priorScope && !preferLiveContext ? readCachedVariant(priorScope, false) : null;
    const scopeProjects = priorScope && storedHit !== null
      ? priorScope
      : await resolveSessionStartProjects(settings, context.allProjects, runtime.runtime, deadline ?? unwaitedDeadline);
    // A successful live lookup replaces the stored list. On an outage its old
    // all-project variant is still tried before the current checkout's variant.
    const fallbackScope = serverRuntime ? null : storedCatalogScope(settings, context.allProjects);
    const cacheCandidates = fallbackScope ? [fallbackScope, scopeProjects] : [scopeProjects];
    const readCachedRender = (colors: boolean): string | null => {
      for (const projects of cacheCandidates) {
        const filled = readCachedVariant(projects, colors);
        if (filled !== null) return filled;
      }
      return null;
    };
    const projectsQuery = projectsQueryString(scopeProjects);
    const sessionParam = showLastMessage && input.sessionId ? `&sessionId=${encodeURIComponent(input.sessionId)}` : '';
    const apiPath = `/api/context/inject?${projectsQuery}${platformSourceParam}&cwd=${encodeURIComponent(cwd)}${sourceParam}${sessionParam}`;
    const colorApiPath = input.platform === 'claude-code' ? `${apiPath}&colors=true` : apiPath;

    const serverRender = serverRuntime
      ? await renderSessionStartFromServer(
          serverRuntime,
          {
            session_id: input.sessionId,
            cwd,
            projects: scopeProjects,
            source: sessionSource,
            branch: sendBranchToHosting(settings) ? branch : null,
            ...(platformSourceParam ? { platformSource: normalizedPlatformSource } : {}),
          },
          showTerminalOutput && input.platform === 'claude-code',
          settings.MEMINDEX_MODE,
          input.platform,
          deadline,
        )
      : null;

    const cachedModelContext = preferLiveContext ? null : storedHit ?? readCachedRender(false);

    const workerOptions = unwaitedDeadline !== undefined
      ? unwaitedHookWorkerOptions(unwaitedDeadline)
      : input.platform === 'codex'
      ? { workerStartupTimeoutMs: HOOK_TIMEOUTS.POST_SPAWN_WAIT, timeoutMs: 2_000 }
      : deadline === undefined ? undefined : {
          deadlineEpochMs: deadline,
          workerStartupTimeoutMs: Math.min(HOOK_TIMEOUTS.POST_SPAWN_WAIT, Math.max(0, deadline - Date.now())),
          timeoutMs: Math.max(1, deadline - Date.now()),
        };
    let workerOutageNotice: string | null = null;
    let contextResult = serverRender
      ? serverRender.model
      : cachedModelContext ?? await executeWithWorkerFallback<string>(apiPath, 'GET', undefined, workerOptions);
    if (preferLiveContext && isWorkerFallback(contextResult)) {
      const cachedFallback = readCachedRender(false);
      if (cachedFallback !== null) {
        contextResult = cachedFallback;
        workerOutageNotice = await consumeWorkerOutageNotice(input.sessionId, { bounded: unwaitedDeadline !== undefined });
      }
    }
    // Resolve again after startup may have selected a replacement port.
    const port = getWorkerPort();
    // Hosting installs have no local worker to ask.
    const saveWarning = serverRuntime ? null : await sessionStartSaveWarning(
      DATA_DIR, probeHostFor(settings.MEMINDEX_WORKER_HOST), port, Date.now(), unwaitedDeadline,
    );
    if (isWorkerFallback(contextResult)) {
      const outageNotice = await consumeWorkerOutageNotice(input.sessionId, { bounded: unwaitedDeadline !== undefined });
      const notice = [saveWarning, outageNotice].filter(Boolean).join('\n\n');
      const fallbackContext = [outageNotice, memoryInstructions].filter(Boolean).join('\n\n');
      return {
        ...emptyResult,
        hookSpecificOutput: { hookEventName, additionalContext: fallbackContext },
        ...(notice ? { systemMessage: notice } : {}),
      };
    }

    let additionalContext: string;
    if (typeof contextResult === 'string') {
      additionalContext = contextResult.trim();
    } else if (contextResult === undefined) {
      additionalContext = '';
    } else {
      logger.warn('HOOK', 'Context response was not a string', { type: typeof contextResult });
      return emptyResult;
    }

    if (staleHint) {
      additionalContext = additionalContext
        ? `${staleHint}\n\n${additionalContext}`
        : staleHint;
    }

    let coloredTimeline = '';
    if (showTerminalOutput) {
      const colors = input.platform === 'claude-code';
      const colorResult = serverRender
        ? serverRender.terminal
        : (preferLiveContext ? null : readCachedRender(colors))
          ?? await executeWithWorkerFallback<string>(colorApiPath, 'GET', undefined, workerOptions);
      if (!isWorkerFallback(colorResult) && typeof colorResult === 'string') {
        coloredTimeline = colorResult.trim();
      } else if (preferLiveContext && isWorkerFallback(colorResult)) {
        coloredTimeline = readCachedRender(colors)?.trim() ?? '';
      }
    }

    const platform = input.platform;
    const contextNotices = [memoryInstructions, workerOutageNotice].filter(Boolean).join('\n\n');
    additionalContext = composeSessionStartContext(additionalContext, contextNotices);

    const displayContent = coloredTimeline || (platform === 'antigravity-cli' ? additionalContext : '');

    if (platform === 'codex') {
      // Codex prints the systemMessage in full under the first prompt, so the
      // screen gets the short list and the hosting offer; the model still gets
      // the full context above. No viewer link: it carries the worker secret.
      const shortList = showTerminalOutput && displayContent ? codexScreenList(displayContent) : null;
      const codexOffer = showTerminalOutput && !serverRuntime
        ? sessionStartOfferLine(settings.MEMINDEX_HOSTING_OFFER, false)
        : '';
      // The full render carried outage warnings (observer, quota cooldown,
      // cloud sync) that the short list leaves out; show them on their own.
      const healthNotice = serverRuntime ? '' : currentHealthNotice();
      const codexNotices = [saveWarning, workerOutageNotice, healthNotice].filter(Boolean).join('\n\n');
      const codexMessage = [codexNotices, shortList, codexOffer].filter(Boolean).join('\n\n');
      return {
        hookSpecificOutput: { hookEventName, additionalContext },
        ...(codexMessage ? { systemMessage: codexMessage } : {}),
      };
    }

    const printsLinks = !serverRuntime && showTerminalOutput && Boolean(displayContent);
    const viewerUrl = serverRuntime
      ? serverRuntime.serverBaseUrl
      : printsLinks ? await verifiedViewerLink(getViewerBaseUrl(port)) : getViewerBaseUrl(port);
    const restartLink = printsLinks ? authenticatedViewerUrl(workerRestartUrl()) : workerRestartUrl();
    const tunnelHint = serverRuntime ? '' : getViewerSshTunnelHint(port);
    // The hosting offer sits right under the live-view link, where people read.
    const hostingOffer = showTerminalOutput && !serverRuntime
      ? sessionStartOfferLine(settings.MEMINDEX_HOSTING_OFFER, platform === 'claude-code')
      : '';
    const preview = showTerminalOutput && displayContent
      ? serverRuntime ? displayContent : displayContent.replace(workerRestartUrl(), restartLink)
      : null;
    const notices = [saveWarning, workerOutageNotice].filter(Boolean).join('\n\n') || null;
    const systemMessage = preview === null
      ? [notices, hostingOffer].filter(Boolean).join('\n\n') || undefined
      : composeSessionStartSystemMessage(preview, sessionStartBannerFooter(viewerUrl, hostingOffer, tunnelHint), notices);

    return {
      hookSpecificOutput: {
        hookEventName,
        additionalContext
      },
      systemMessage
    };
  }
};
