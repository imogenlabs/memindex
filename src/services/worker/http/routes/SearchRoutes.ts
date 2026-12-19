import { HOOK_TIMEOUTS } from '../../../../shared/hook-constants.js';

import express, { Request, Response } from 'express';
import * as fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { SearchManager } from '../../SearchManager.js';
import type { SearchTelemetryEnvelope } from '../../SearchManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { resolveDateBound } from '../../../../shared/date-bounds.js';
import { AppError } from '../../../server/ErrorHandler.js';
import { parseProjectList } from '../../../../shared/project-list.js';
import { scopedProjects } from '../../../sqlite/project-read-keys.js';
import { validateBody } from '../middleware/validateBody.js';
import { logger } from '../../../../utils/logger.js';
import { groupByDate } from '../../../../shared/timeline-formatting.js';
import { hasContextMemory } from '../../../context/ObservationCompiler.js';
import { unwrapLeadingFieldLabel } from '../../../../shared/semantic-context.js';
import { observerHealthWarning, withObserverHealthWarning } from '../../../context/ContextBuilder.js';
import type { ContextInjectStats } from '../../../context/ContextBuilder.js';
import {
  ALL_PLATFORM_SOURCES_CACHE_KEY,
  contextCacheKeys,
  fillContextPlaceholders,
  type ContextCacheKeys,
} from '../../../../shared/context-cache.js';
import type { ContextCacheService, ContextVariantRender } from '../../ContextCacheService.js';
import type { ContextReadWorkerClient } from '../../../context/ContextReadWorkerClient.js';
import type { WorkStateEntry } from '../../../sqlite/work-state.js';

interface ContextInjectRender {
  body: string;
  stats: ContextInjectStats | null;
  cacheable: boolean;
  readKeys?: string[];
}
import { buildWorkStateContextSection } from '../../../context/sections/WorkStateRenderer.js';
import { isWorkStateEnabled } from '../../../../shared/work-state-setting.js';
import { BRANCH_NAME_MAX_LENGTH, currentBranch, mergeStateToken } from '../../../../shared/git-branch.js';
import { promoteMergedBranchPins } from '../../branch-promotion.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { getViewerBaseUrl } from '../../../../shared/worker-utils.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { GLOBAL_PROJECT } from '../../../../shared/global-project.js';
import { currentContextFreshness } from '../../../../shared/context-freshness.js';
import { currentUserSettingsSaveCount } from '../../../../shared/context-invalidation.js';
import { getProjectContextAsync } from '../../../../utils/project-name.js';
import { requestPathProblem } from '../../../../shared/local-checkout-path.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import type { ObservationSearchResult, SessionSummarySearchResult } from '../../../sqlite/types.js';
import { captureEvent } from '../../../telemetry/telemetry.js';
import { telemetryBuffer } from '../../../telemetry/buffer.js';
import { ProgressiveMemorySearch } from '../../ProgressiveMemorySearch.js';
import { progressiveSearchToolResult, progressiveSearchToolError, type ProgressiveSearchInput } from '../../../../shared/progressive-search.js';

const ONBOARDING_EXPLAINER_PATH: string = path.resolve(__dirname, '../skills/how-it-works/onboarding-explainer.md');

let onboardingExplainerCache: { text: string | null } | undefined;

function getOnboardingExplainer(): string | null {
  if (onboardingExplainerCache) {
    return onboardingExplainerCache.text;
  }
  let text: string | null;
  try {
    text = fs.readFileSync(ONBOARDING_EXPLAINER_PATH, 'utf-8');
    logger.debug('SYSTEM', 'Cached onboarding explainer on first request', {
      path: ONBOARDING_EXPLAINER_PATH,
      bytes: Buffer.byteLength(text, 'utf-8'),
    });
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Onboarding explainer not present, /api/onboarding/explainer will 404', {
      path: ONBOARDING_EXPLAINER_PATH,
      message: error instanceof Error ? error.message : String(error),
    });
    text = null;
  }
  onboardingExplainerCache = { text };
  return text;
}

const SETTINGS_CACHE_TTL_MS = 5000;

const WELCOME_HINT_TEMPLATE = `# memindex status

This project has no memory yet. The current session will seed it; subsequent sessions will receive auto-injected context for relevant past work.

Memory injection starts on your second session in a project.

Live activity: {viewer_url}
How it works: \`/how-it-works\`

This message disappears once the first observation or session summary lands.
`;

// Keep time for keyword lookup, formatting and delivery before the hook stops waiting.
const SEMANTIC_FALLBACK_RESERVE_MS = 500;

const semanticContextSchema = z.object({
  q: z.string().optional(),
  project: z.string().optional(),
  projects: z.union([z.array(z.string()), z.string()]).optional(),
  limit: z.union([z.string(), z.number()]).optional(),
  format: z.string().optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
  cwd: z.string().optional(),
  budgetMs: z.number().int().nonnegative().max(HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX).optional(),
}).passthrough().default({});

export class SearchRoutes extends BaseRouteHandler {
  private progressiveSearch?: ProgressiveMemorySearch;
  private cachedSettings: ReturnType<typeof SettingsDefaultsManager.loadFromFile> | null = null;
  private cachedSettingsAt = 0;
  private cachedSettingsSaveCount = -1;
  private readonly projectsKnownNonEmpty = new Set<string>();
  private projectsKnownNonEmptyGeneration: number | undefined;

  constructor(
    private searchManager: SearchManager,
    private contextCache: (Pick<ContextCacheService, 'recordLiveRender' | 'removalGenerationNow' | 'warmVariant'> & Partial<Pick<ContextCacheService, 'beginRenderSequence' | 'invalidationGenerationNow'>>) | null = null,
    // Cloud sync's pull loop (null when sync is off). Structural so tests can stub it.
    private syncClient: { pullOnce(options?: { timeoutMs?: number }): Promise<void>; isSocketLive(): boolean } | null = null,
    private contextReader: ContextReadWorkerClient | null = null,
  ) {
    super();
  }

  private getCachedSettings(): ReturnType<typeof SettingsDefaultsManager.loadFromFile> {
    const now = Date.now();
    const saveCount = currentUserSettingsSaveCount();
    if (this.cachedSettings && now - this.cachedSettingsAt < SETTINGS_CACHE_TTL_MS && this.cachedSettingsSaveCount === saveCount) {
      return this.cachedSettings;
    }
    this.cachedSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false);
    this.cachedSettingsAt = now;
    this.cachedSettingsSaveCount = saveCount;
    return this.cachedSettings;
  }

  private showLastMessageEnabled(): boolean {
    return (process.env.MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE
      ?? this.getCachedSettings().MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE) === 'true';
  }

  private async projectsHaveObservations(
    sessionStore: ReturnType<SearchManager['getSessionStore']>,
    projects: string[],
    platformSource?: string,
  ): Promise<boolean> {
    const removalGeneration = this.contextCache?.removalGenerationNow();
    if (removalGeneration !== this.projectsKnownNonEmptyGeneration) {
      this.projectsKnownNonEmpty.clear();
      this.projectsKnownNonEmptyGeneration = removalGeneration;
    }
    const cacheKey = platformSource ? `${platformSource}\0${projects.join('\0')}` : projects.join('\0');
    if (removalGeneration !== undefined && this.projectsKnownNonEmpty.has(cacheKey)) {
      return true;
    }
    const hasObservations = this.contextReader
      ? await this.contextReader.hasObservations(projects, platformSource)
      : hasContextMemory(sessionStore, projects, platformSource)
        || hasContextMemory(sessionStore, [GLOBAL_PROJECT], undefined, { includeSummaries: false });
    if (hasObservations && removalGeneration !== undefined && removalGeneration === this.contextCache?.removalGenerationNow()) {
      this.projectsKnownNonEmpty.add(cacheKey);
    }
    return hasObservations;
  }

  private async readWorkStateEntries(projects: string[]): Promise<WorkStateEntry[]> {
    if (this.contextReader) return this.contextReader.workState(projects);
    return this.searchManager.getSessionStore().getWorkStateEntries(projects);
  }

  setupRoutes(app: express.Application): void {
    const KNOWN_SEARCH_ENDPOINTS = new Set([
      'unified', 'observations', 'by-file',
    ]);
    app.use('/api/search', (req: Request, res: Response, next: express.NextFunction) => {
      const searchStartedAt = Date.now();
      const segment = req.path === '/' ? 'unified' : req.path.slice(1).split('/')[0];
      const endpoint = KNOWN_SEARCH_ENDPOINTS.has(segment) ? segment : 'other';
      res.once('finish', () => {
        captureEvent('search_performed', {
          endpoint,
          outcome: res.statusCode < 400 ? 'ok' : 'error',
          duration_ms: Date.now() - searchStartedAt,
          ...(res.locals.searchTelemetry ?? {}),
        });
      });
      next();
    });

    app.get('/api/search', this.handleUnifiedSearch.bind(this));
    app.post('/api/mem-search', this.handleProgressiveSearch.bind(this));
    app.get('/api/timeline', this.handleUnifiedTimeline.bind(this));

    app.get('/api/search/observations', this.handleSearchObservations.bind(this));
    app.get('/api/search/by-file', this.handleSearchByFile.bind(this));

    app.get('/api/context/recent', this.handleGetRecentContext.bind(this));
    app.get('/api/context/preview', this.handleContextPreview.bind(this));
    app.get('/api/context/inject', this.handleContextInject.bind(this));
    app.post('/api/context/semantic', validateBody(semanticContextSchema), this.handleSemanticContext.bind(this));
    app.get('/api/onboarding/explainer', this.handleOnboardingExplainer.bind(this));

    app.get('/api/timeline/by-query', this.handleGetTimelineByQuery.bind(this));
  }

  private handleUnifiedSearch = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const searchTelemetry: SearchTelemetryEnvelope = {};
    res.locals.searchTelemetry = searchTelemetry;
    const result = await this.searchManager.search(this.searchArgsFromRequest(req), searchTelemetry);
    res.json(result);
  });

  private handleProgressiveSearch = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    this.progressiveSearch ??= new ProgressiveMemorySearch(this.searchManager, this.searchManager.getSessionStore());
    const { searchScope, projects, ...input } = req.body ?? {};
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const scope = typeof searchScope === 'string' ? `worker/${searchScope}` : 'worker/global';
    try {
      res.json(progressiveSearchToolResult(await this.progressiveSearch.run(input as ProgressiveSearchInput, scope, projects, platformSource)));
    } catch (error) {
      logger.warn('HTTP', 'Progressive memory search failed', { projectCount: Array.isArray(projects) ? projects.length : projects ? 1 : 0 }, error instanceof Error ? error : new Error(String(error)));
      res.json(progressiveSearchToolError(error));
    }
  });

  private handleUnifiedTimeline = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await this.searchManager.timeline(this.searchArgsFromRequest(req));
    res.json(result);
  });

  private handleSearchObservations = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await this.searchManager.searchObservations(this.searchArgsFromRequest(req));
    res.json(result);
  });

  private handleSearchByFile = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const orchestrator = this.searchManager.getOrchestrator();
    const formatter = this.searchManager.getFormatter();
    const query = this.searchArgsFromRequest(req);
    const rawFilePath = query.filePath ?? query.files;
    const filePath = Array.isArray(rawFilePath)
      ? rawFilePath[0]
      : (query.filePath === undefined && typeof rawFilePath === 'string' && rawFilePath.includes(','))
        ? rawFilePath.split(',')[0].trim()
        : rawFilePath;

    const { observations, sessions } = await orchestrator.findByFile(filePath, query);
    const totalResults = observations.length + sessions.length;

    if (totalResults === 0) {
      res.json({
        content: [{
          type: 'text' as const,
          text: `No results found for file "${filePath}"`
        }]
      });
      return;
    }

    const combined: Array<{
      type: 'observation' | 'session';
      data: ObservationSearchResult | SessionSummarySearchResult;
      epoch: number;
      created_at: string;
    }> = [
      ...observations.map((obs: ObservationSearchResult) => ({
        type: 'observation' as const,
        data: obs,
        epoch: obs.created_at_epoch,
        created_at: obs.created_at
      })),
      ...sessions.map((sess: SessionSummarySearchResult) => ({
        type: 'session' as const,
        data: sess,
        epoch: sess.created_at_epoch,
        created_at: sess.created_at
      }))
    ];

    const order = query.orderBy === 'date_asc' ? 'asc' : 'desc';
    combined.sort((a, b) => order === 'asc' ? a.epoch - b.epoch : b.epoch - a.epoch);
    const resultsByDate = groupByDate(combined, item => item.created_at, { order });

    const lines: string[] = [];
    lines.push(`Found ${totalResults} result(s) for file "${filePath}"`);
    lines.push('');

    for (const [day, dayResults] of resultsByDate) {
      lines.push(`### ${day}`);
      lines.push('');
      lines.push(formatter.formatTableHeader());
      for (const result of dayResults) {
        if (result.type === 'observation') {
          lines.push(formatter.formatObservationIndex(result.data as ObservationSearchResult, 0));
        } else {
          lines.push(formatter.formatSessionIndex(result.data as SessionSummarySearchResult, 0));
        }
      }
      lines.push('');
    }

    res.json({
      content: [{
        type: 'text' as const,
        text: lines.join('\n')
      }]
    });
  });

  private handleGetRecentContext = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await this.searchManager.getRecentContext(this.searchArgsFromRequest(req));
    res.json(result);
  });

  private handleContextPreview = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const projectName = req.query.project as string;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    if (!projectName) {
      this.badRequest(res, 'Project parameter is required');
      return;
    }

    const { generateContext } = await import('../../../context-generator.js');

    const cwd = `/preview/${projectName}`;

    const contextText = await generateContext(
      {
        session_id: 'preview-' + Date.now(),
        cwd: cwd,
        projects: [projectName],
        ...(platformSource ? { platformSource } : {})
      },
      true,
      { execution: this.contextReader ? 'worker' : 'inline', reader: this.contextReader ?? undefined }
    );

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(contextText);
  });

  private handleContextInject = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    let projectsParam: unknown = req.query.projects || (req.query.project ? [req.query.project].flat() : undefined);
    const requestedCwd = typeof req.query.cwd === 'string' ? req.query.cwd : '';
    const hostCwd = requestedCwd.trim() && requestPathProblem(requestedCwd.trim()) === null ? requestedCwd : '';
    if (requestedCwd.trim() && !hostCwd) {
      logger.debug('HTTP', 'Context inject ignores a cwd that is a network share, a device path or relative', { cwd: requestedCwd.slice(0, 200) });
    }
    const showLastMessage = this.showLastMessageEnabled();
    const hostSessionId = showLastMessage && typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
    if (requestedCwd.trim()) {
      const excludedProjects = process.env.MEMINDEX_EXCLUDED_PROJECTS
        ?? this.getCachedSettings().MEMINDEX_EXCLUDED_PROJECTS;
      if (isProjectExcluded(requestedCwd, excludedProjects)) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.send('');
        return;
      }
    }
    if (!projectsParam && hostCwd.trim()) {
      const resolvedProjects = this.contextReader
        ? await this.contextReader.projectsForCwd(hostCwd)
        : (await getProjectContextAsync(hostCwd)).allProjects;
      projectsParam = resolvedProjects;
    }
    const forHuman = req.query.colors === 'true';
    const full = req.query.full === 'true';
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const source = SearchRoutes.sessionSourceFrom(req.query.source);
    const requestedBranch = typeof req.query.branch === 'string' && req.query.branch.trim() ? req.query.branch.trim().slice(0, BRANCH_NAME_MAX_LENGTH) : null;
    const branch = !this.branchMemoryEnabled() ? null : requestedBranch ?? (hostCwd.trim() ? currentBranch(hostCwd) : null);

    if (!projectsParam) {
      this.badRequest(res, 'Project(s) parameter is required');
      return;
    }

    const projects = SearchRoutes.parseProjectsParam(projectsParam);

    if (projects.length === 0) {
      this.badRequest(res, 'At least one project is required');
      return;
    }

    const injectStartedAt = Date.now();
    if (this.syncClient && !this.syncClient.isSocketLive()) {
      void this.syncClient.pullOnce();
    }
    const renderSequenceAtStart = this.contextCache?.beginRenderSequence?.();
    const removalGenerationAtRenderStart = this.contextCache?.removalGenerationNow();
    const invalidationGenerationAtStart = this.contextCache?.invalidationGenerationNow?.();
    let freshnessAtRenderStart: string;
    let rendered: ContextInjectRender;
    try {
      freshnessAtRenderStart = this.contextReader
        ? await this.contextReader.freshness(projects)
        : currentContextFreshness(projects);
      rendered = await this.renderContextInjectBody({ projects, platformSource, forHuman, full, cwd: hostCwd || undefined, sessionId: hostSessionId, includePriorMessage: showLastMessage, branch });
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      telemetryBuffer.record('context_injected', null, {
        outcome: 'error',
        duration_ms: Date.now() - injectStartedAt,
      });
      logger.error('HTTP', 'Context injection failed', { projects, platformSource, full }, normalizedError);
      throw error;
    }

    if (rendered.stats) {
      const settingsSnapshot = this.getCachedSettings();
      telemetryBuffer.record('context_injected', null, {
        outcome: 'ok',
        duration_ms: Date.now() - injectStartedAt,
        mode: settingsSnapshot.MEMINDEX_MODE,
        provider: settingsSnapshot.MEMINDEX_PROVIDER,
        ...rendered.stats,
      });
    }

    const respondedAtEpochMs = Date.now();
    if (!full && this.contextCache) {
      try {
        const keys = contextCacheKeys(projects, platformSource, forHuman, hostCwd || undefined, branch, branch ? mergeStateToken(hostCwd) : null);
        if (showLastMessage) {
          await this.contextCache.warmVariant(keys, rendered.readKeys);
        } else {
          await this.contextCache.recordLiveRender(
            keys,
            {
              body: rendered.body, cacheable: rendered.cacheable,
              ...(rendered.readKeys ? { readKeys: rendered.readKeys } : {}),
              ...(invalidationGenerationAtStart !== undefined ? { invalidationGenerationAtStart } : {}),
            },
            respondedAtEpochMs,
            removalGenerationAtRenderStart,
            freshnessAtRenderStart,
            renderSequenceAtStart,
          );
        }
      } catch (error) {
        logger.warn('CONTEXT_CACHE', 'Could not cache rendered context; serving the live result', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(fillContextPlaceholders(rendered.body, respondedAtEpochMs, undefined, source));
  });

  async renderContextVariant(keys: ContextCacheKeys): Promise<ContextVariantRender> {
    const rendered = await this.renderContextInjectBody({
      projects: keys.projects,
      cwd: keys.cwd,
      platformSource: keys.platformSource === ALL_PLATFORM_SOURCES_CACHE_KEY ? undefined : keys.platformSource,
      forHuman: keys.colors,
      full: false,
      includePriorMessage: false,
      branch: keys.branch ?? null,
    });
    return { body: rendered.body, cacheable: rendered.cacheable, ...(rendered.readKeys ? { readKeys: rendered.readKeys } : {}) };
  }

  private async renderContextInjectBody(request: {
    projects: string[];
    platformSource: string | undefined;
    forHuman: boolean;
    full: boolean;
    cwd?: string;
    sessionId?: string;
    includePriorMessage: boolean;
    branch?: string | null;
  }): Promise<ContextInjectRender> {
    const { projects, platformSource, forHuman, full } = request;
    const sessionDb = this.searchManager.getSessionStore().db;
    const promotion = this.branchMemoryEnabled() ? await promoteMergedBranchPins(sessionDb, projects, request.cwd) : { moved: 0, complete: true };
    const cacheable = !request.includePriorMessage && observerHealthWarning(false) === '' && promotion.complete;

    const settings = this.getCachedSettings();
    const workStateEnabled = isWorkStateEnabled(
      process.env.MEMINDEX_WORK_STATE_ENABLED ?? settings.MEMINDEX_WORK_STATE_ENABLED,
    );
    const workStateSection = forHuman || !workStateEnabled
      ? ''
      : buildWorkStateContextSection(await this.readWorkStateEntries(projects), 'placeholders');
    const withWorkState = (text: string): string =>
      workStateSection && text ? `${workStateSection}\n\n${text}` : workStateSection || text;

    const hintEnabledRaw = process.env.MEMINDEX_WELCOME_HINT_ENABLED ?? settings.MEMINDEX_WELCOME_HINT_ENABLED;
    const hintEnabled = String(hintEnabledRaw ?? '').toLowerCase() === 'true';
    if (hintEnabled && !full && !forHuman) {
      const sessionStore = this.searchManager.getSessionStore();
      if (!await this.projectsHaveObservations(sessionStore, projects, platformSource)) {
        const port = process.env.MEMINDEX_WORKER_PORT ?? settings.MEMINDEX_WORKER_PORT;
        const viewerUrl = getViewerBaseUrl(port);
        const hintBody = WELCOME_HINT_TEMPLATE
          .replace('{viewer_url}', viewerUrl);
        return { body: withWorkState(withObserverHealthWarning(hintBody, forHuman)), stats: null, cacheable };
      }
    }

    const { generateContextWithStats } = await import('../../../context-generator.js');

    const primaryProject = projects[projects.length - 1];
    const cwd = request.cwd ?? `/context/${primaryProject}`;

    const contextResult = await generateContextWithStats({
      session_id: request.sessionId ?? 'context-inject-' + Date.now(),
      cwd: cwd,
      projects: projects,
      ...(platformSource ? { platformSource } : {}),
      full,
      reserveChars: workStateSection ? workStateSection.length + 2 : 0,
      timePlaceholders: true,
      terminalPanel: forHuman,
      includePriorMessage: request.includePriorMessage,
      ...(request.branch !== undefined ? { branch: request.branch } : {}),
    }, forHuman, { execution: this.contextReader ? 'worker' : 'inline', reader: this.contextReader ?? undefined });
    return { body: withWorkState(contextResult.text), stats: contextResult.stats, cacheable, ...(contextResult.readKeys ? { readKeys: contextResult.readKeys } : {}) };
  }

  private static sessionSourceFrom(value: unknown): string {
    return value === 'resume' || value === 'clear' || value === 'compact' ? value : 'startup';
  }

  private branchMemoryEnabled(): boolean {
    return (process.env.MEMINDEX_BRANCH_MEMORY_ENABLED ?? this.getCachedSettings().MEMINDEX_BRANCH_MEMORY_ENABLED) !== 'false';
  }

  private handleSemanticContext = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const receivedAt = Date.now();
    const query = SearchRoutes.firstString(req.body?.q) ?? SearchRoutes.firstString(req.query.q) ?? '';
    let project = SearchRoutes.firstString(req.body?.project) ?? SearchRoutes.firstString(req.query.project);
    let projects = SearchRoutes.parseProjectsParam(req.body?.projects ?? req.query.projects);
    const limit = Math.min(Math.max(parseInt(String(req.body?.limit || req.query.limit || '5'), 10) || 5, 1), 20);
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    if (!query || query.length < 20) {
      res.json({ context: '', count: 0 });
      return;
    }

    const requestedCwd = typeof req.body?.cwd === 'string' ? req.body.cwd.trim() : '';
    const hostCwd = requestedCwd && requestPathProblem(requestedCwd) === null ? requestedCwd : '';
    if (requestedCwd) {
      const excludedProjects = process.env.MEMINDEX_EXCLUDED_PROJECTS
        ?? this.getCachedSettings().MEMINDEX_EXCLUDED_PROJECTS;
      if (isProjectExcluded(requestedCwd, excludedProjects)) {
        res.json({ context: '', count: 0 });
        return;
      }
    }
    if (hostCwd) {
      if (!project && projects.length === 0) {
        const checkout = await getProjectContextAsync(hostCwd);
        project = checkout.primary;
        projects = checkout.allProjects;
      }
    }

    const format = SearchRoutes.firstString(req.body?.format) ?? SearchRoutes.firstString(req.query.format);
    const indexOnly = format === 'index';

    let result: any;
    try {
      const searchArgs = {
        query,
        type: indexOnly ? 'observations' : ['observations', 'sessions', 'prompts'],
        project,
        ...(projects.length > 0 ? { projects } : {}),
        limit: String(limit),
        format: 'json',
        ...(platformSource ? { platformSource } : {}),
      };
      const budgetMs = req.body?.budgetMs;
      // Nobody asked for these rows, so an old keyword match stays out of the
      // prompt: the keyword leg keeps the semantic recency window (#6539).
      result = budgetMs === undefined
        ? await this.searchManager.search(searchArgs, undefined, { keywordRecencyWindow: true })
        : await this.searchManager.search(searchArgs, undefined, {
            recencyWindow: true,
            keywordRecencyWindow: true,
            chromaDeadlineMs: receivedAt + budgetMs - SEMANTIC_FALLBACK_RESERVE_MS,
          });
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      logger.error('HTTP', 'Semantic context query failed', { query, project, platformSource }, normalizedError);
      res.json({ context: '', count: 0 });
      return;
    }

    const observations = result?.observations || [];
    const sessions = indexOnly ? [] : (result?.sessions || []);
    const prompts = indexOnly ? [] : (result?.prompts || []);
    if (!observations.length && !sessions.length && !prompts.length) {
      res.json({ context: '', count: 0 });
      return;
    }

    if (indexOnly) {
      const lines: string[] = ['## Relevant Past Work (semantic match)\n'];
      for (const obs of observations.slice(0, limit)) {
        const date = obs.created_at?.slice(0, 10) || '';
        const indexTitle = unwrapLeadingFieldLabel(obs.title, 'title', true);
        const indexSubtitle = obs.subtitle ? unwrapLeadingFieldLabel(obs.subtitle, 'subtitle', true) : '';
        lines.push(`- #${obs.id} ${indexTitle || 'Observation'}${indexSubtitle ? ` — ${indexSubtitle}` : ''} (${date})`);
      }
      lines.push('', 'Call get_observations with the ids above to read the full details of any that bear on this prompt.');
      res.json({ context: lines.join('\n'), count: observations.length });
      return;
    }

    const entries = SearchRoutes.interleaveRecall(observations, sessions, prompts, limit);
    const lines: string[] = ['## Relevant Past Work (semantic match)\n'];
    let used = 0;
    let kept = 0;
    for (const entry of entries) {
      if (used + entry.length > SearchRoutes.RECALL_MAX_CHARS && kept > 0) break;
      lines.push(entry, '');
      used += entry.length;
      kept += 1;
    }

    res.json({ context: lines.join('\n'), count: kept });
  });

  private static readonly RECALL_MAX_CHARS = 4000;
  private static readonly RECALL_ITEM_MAX_CHARS = 700;

  private static interleaveRecall(observations: any[], sessions: any[], prompts: any[], limit: number): string[] {
    const cap = (text: string): string => text.length > SearchRoutes.RECALL_ITEM_MAX_CHARS
      ? `${text.slice(0, SearchRoutes.RECALL_ITEM_MAX_CHARS)}...`
      : text;
    const day = (row: any): string => row.created_at?.slice(0, 10) || '';
    const fromObservation = (obs: any): string => {
      const title = unwrapLeadingFieldLabel(obs.title, 'title', true);
      return [`### ${title || 'Observation'} (${day(obs)})`, obs.narrative].filter(Boolean).join('\n');
    };
    const fromSession = (row: any): string => {
      const fields: Array<[string, unknown]> = [
        ['Asked', row.request], ['Learned', row.learned], ['Done', row.completed], ['Next', row.next_steps], ['Notes', row.notes],
      ];
      const body = fields.filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => `${k}: ${String(v).trim()}`);
      return body.length ? [`### Remembered (${day(row)})`, ...body].join('\n') : '';
    };
    const fromPrompt = (row: any): string =>
      typeof row.prompt_text === 'string' && row.prompt_text.trim() ? `### You said (${day(row)})\n${row.prompt_text.trim()}` : '';

    const lists = [
      observations.map(fromObservation),
      sessions.map(fromSession),
      prompts.map(fromPrompt),
    ];
    const merged: string[] = [];
    for (let i = 0; merged.length < limit && lists.some(list => i < list.length); i += 1) {
      for (const list of lists) {
        const entry = list[i];
        if (entry && merged.length < limit) merged.push(cap(entry));
      }
    }
    return merged;
  }

  private searchArgsFromRequest(req: Request): Record<string, any> {
    const searchArgs: Record<string, any> = { ...(req.query as Record<string, any>) };
    SearchRoutes.assertValidDateBounds(searchArgs);
    SearchRoutes.assertValidPagination(searchArgs);
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    if (platformSource) {
      searchArgs.platformSource = platformSource;
    }
    const projects = SearchRoutes.parseProjectsParam(searchArgs.projects);
    if (projects.length > 0) {
      searchArgs.projects = projects;
    } else {
      delete searchArgs.projects;
    }
    return searchArgs;
  }

  private static assertValidDateBounds(searchArgs: Record<string, any>): void {
    for (const [keys, boundary] of [
      [['dateStart', 'date_start', 'date_from'], 'start'],
      [['dateEnd', 'date_end', 'date_to'], 'end'],
    ] as const) {
      for (const key of keys) {
        const value = searchArgs[key];
        if (value === undefined || value === '') continue;
        if (typeof value !== 'string') {
          throw new AppError(`${key} must be a single date string`, 400, 'INVALID_DATE');
        }
        resolveDateBound(value, boundary);
      }
    }
  }

  private static assertValidPagination(searchArgs: Record<string, any>): void {
    for (const [key, minimum] of [['limit', 1], ['offset', 0]] as const) {
      const value = searchArgs[key];
      if (value === undefined || value === '') {
        delete searchArgs[key];
        continue;
      }
      const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isSafeInteger(parsed) || parsed < minimum) {
        throw new AppError(`${key} must be ${minimum === 1 ? 'a positive' : 'a non-negative'} integer`, 400, 'INVALID_PAGINATION');
      }
      searchArgs[key] = parsed;
    }
  }

  private static parseProjectsParam(value: unknown): string[] {
    if (value === undefined) {
      return [];
    }
    const entries: unknown[] = Array.isArray(value) ? value : [value];
    if (!entries.every((entry): entry is string => typeof entry === 'string')) {
      throw new AppError(
        'projects must be a project key, a comma-separated list of keys, or a list of keys',
        400,
        'INVALID_PROJECTS'
      );
    }
    return scopedProjects({ projects: parseProjectList(value) });
  }

  private handleOnboardingExplainer = this.wrapHandler((_req: Request, res: Response): void => {
    const cachedOnboardingExplainer = getOnboardingExplainer();
    if (cachedOnboardingExplainer === null) {
      res.status(404).json({ error: 'Onboarding explainer not available' });
      return;
    }
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.send(cachedOnboardingExplainer);
  });

  private handleGetTimelineByQuery = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const result = await this.searchManager.getTimelineByQuery(this.searchArgsFromRequest(req));
    res.json(result);
  });
}
