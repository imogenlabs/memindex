
import {
  StrategySearchOptions,
  SearchSelection,
  SearchResults,
  SearchCategory,
  StrategySearchResult,
  SEARCH_CONSTANTS,
  isCategoryRequested,
  buildCategoryWhereFilter,
  ChromaMetadata,
  DateRange,
  ObservationSearchResult,
  SessionSummarySearchResult,
  UserPromptSearchResult
} from '../types.js';
import { ChromaSync, type ChromaQueryProgress } from '../../../sync/ChromaSync.js';
import { getChromaSearchBudgetMs } from '../../../sync/chroma-search-budget.js';
import { SessionStore } from '../../../sqlite/SessionStore.js';
import { logger } from '../../../../utils/logger.js';
import { normalizePlatformSource } from '../../../../shared/platform-source.js';
import { resolveDateBound } from '../../../../shared/date-bounds.js';
import { epochMs } from '../../../../shared/epoch-ms.js';
import { buildProjectWhereFilter, projectReadKeysFor } from '../project-where-filter.js';

export class ChromaSearchStrategy {
  constructor(
    private chromaSync: ChromaSync,
    private sessionStore: SessionStore,
    private defaultRecencyWindowMs: number = SEARCH_CONSTANTS.RECENCY_WINDOW_MS
  ) {}

  private emptyResult(strategy: 'chroma'): StrategySearchResult {
    return {
      results: { observations: [], sessions: [], prompts: [] },
      usedChroma: true,
      strategy
    };
  }

  async search(options: StrategySearchOptions, deadlineMs?: number): Promise<StrategySearchResult> {
    const {
      query,
      searchType = 'all',
      obsType,
      concepts,
      files,
      limit = SEARCH_CONSTANTS.DEFAULT_LIMIT,
      offset = 0,
      project,
      projects,
      platformSource,
      dateRange,
      orderBy = 'date_desc',
      ignoreDefaultRecencyWindow = false,
      keepCandidateWindow = false,
      fixedCandidateWindow = false
    } = options;

    if (!query) {
      return this.emptyResult('chroma');
    }

    const searchObservations = isCategoryRequested(searchType, 'observations');
    const searchSessions = isCategoryRequested(searchType, 'sessions');
    const searchPrompts = isCategoryRequested(searchType, 'prompts');

    const readKeys = projectReadKeysFor(this.sessionStore, project, projects);
    const whereFilter = this.buildWhereFilter(searchType, readKeys, platformSource);

    logger.debug('SEARCH', 'ChromaSearchStrategy: Querying Chroma', { query, searchType });

    return await this.executeChromaSearch(query, whereFilter, {
      searchObservations, searchSessions, searchPrompts,
      obsType, concepts, files, orderBy, limit, offset, project,
      projects: readKeys.length > 0 ? readKeys : undefined,
      platformSource, dateRange, ignoreDefaultRecencyWindow, keepCandidateWindow, fixedCandidateWindow
    }, deadlineMs);
  }

  private async executeChromaSearch(
    query: string,
    whereFilter: Record<string, any> | undefined,
    options: {
      searchObservations: boolean;
      searchSessions: boolean;
      searchPrompts: boolean;
      obsType?: string | string[];
      concepts?: string | string[];
      files?: string | string[];
      orderBy: 'relevance' | 'date_desc' | 'date_asc';
      limit: number;
      offset: number;
      project?: string;
      projects?: string[];
      platformSource?: string;
      dateRange?: DateRange;
      ignoreDefaultRecencyWindow: boolean;
      keepCandidateWindow: boolean;
      fixedCandidateWindow: boolean;
    },
    deadlineMs?: number
  ): Promise<StrategySearchResult> {
    const offset = Number(options.offset);
    const limit = Number(options.limit);
    const requiredResults = options.keepCandidateWindow
      ? Math.max(offset + limit, SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES)
      : offset + limit;
    // Reuse native observation search's finite 100..1600 windows (#4510):
    // at most ten transport calls / 13100 requested raw fragments. Explicit
    // larger budgets (e.g. corpus builds) retain their existing single window.
    const maxCandidates = Math.max(1600, requiredResults);
    const votingPrefix = SEARCH_CONSTANTS.CHROMA_BATCH_SIZE;
    let candidateLimit: number = requiredResults > 1600 ? requiredResults : SEARCH_CONSTANTS.CHROMA_BATCH_SIZE;
    const observationCache = new Map<number, ObservationSearchResult | undefined>();
    const sessionCache = new Map<number, SessionSummarySearchResult | undefined>();
    const promptCache = new Map<number, UserPromptSearchResult | undefined>();
    const acceptsDate = this.recencyFilter(options.dateRange, options.ignoreDefaultRecencyWindow);
    let results: SearchResults = { observations: [], sessions: [], prompts: [] };
    let semanticContinuation: SearchResults | undefined;
    let budgetReached = false;
    let hasSuccessfulRead = false;
    const deadline = Math.min(deadlineMs ?? Infinity, Date.now() + getChromaSearchBudgetMs());
    const sqlOptions = {
      orderBy: options.orderBy,
      project: options.project,
      projects: options.projects,
      platformSource: options.platformSource,
      dateRange: options.dateRange,
    };

    const hydrate = (categorized: { obsIds: number[]; sessionIds: number[]; promptIds: number[] }): SearchResults => ({
      observations: this.hydrateCandidates(categorized.obsIds, observationCache, ids =>
        this.sessionStore.getObservationsByIds(ids, { ...sqlOptions, type: options.obsType, concepts: options.concepts, files: options.files }), options.orderBy, acceptsDate),
      sessions: this.hydrateCandidates(categorized.sessionIds, sessionCache, ids =>
        this.sessionStore.getSessionSummariesByIds(ids, sqlOptions), options.orderBy, acceptsDate),
      prompts: this.hydrateCandidates(categorized.promptIds, promptCache, ids =>
        this.sessionStore.getUserPromptsByIds(ids, sqlOptions), options.orderBy, acceptsDate),
    });

    while (true) {
      const progress: ChromaQueryProgress = {};
      let chromaResults: Awaited<ReturnType<ChromaSync['queryChroma']>>;
      try {
        chromaResults = await this.chromaSync.queryChroma(query, candidateLimit, whereFilter, progress, deadline);
      } catch (error) {
        if (!hasSuccessfulRead) throw error;
        budgetReached = true;
        break;
      }
      hasSuccessfulRead = true;
      // Partition the original candidate ranks before row filtering. Otherwise
      // later eligible rows could gain votes that earlier pages never saw.
      results = hydrate(this.categorizeByDocType(chromaResults, options, 0,
        options.fixedCandidateWindow ? votingPrefix : undefined));
      semanticContinuation = options.fixedCandidateWindow && candidateLimit > votingPrefix
        ? hydrate(this.categorizeByDocType(chromaResults, options, votingPrefix))
        : undefined;
      const found = (category: SearchCategory) => results[category].length + (semanticContinuation?.[category].length ?? 0);
      // Each requested category is paged independently. A full prompt page
      // cannot make a partial observation or summary page sufficient.
      const enoughResults = (!options.searchObservations || found('observations') >= requiredResults)
        && (!options.searchSessions || found('sessions') >= requiredResults)
        && (!options.searchPrompts || found('prompts') >= requiredResults);
      if (enoughResults || progress.exhausted
        || (progress.exhausted === undefined && chromaResults.ids.length < candidateLimit)) break;
      if (candidateLimit >= maxCandidates) {
        budgetReached = true;
        break;
      }
      candidateLimit = Math.min(candidateLimit * 2, maxCandidates);
    }

    const end = options.keepCandidateWindow ? undefined : offset + limit;
    return {
      results: {
        observations: results.observations.slice(offset, end),
        sessions: results.sessions.slice(offset, end),
        prompts: results.prompts.slice(offset, end),
      },
      usedChroma: true,
      strategy: 'chroma',
      ...(semanticContinuation && { semanticContinuation }),
      ...(budgetReached && { semanticBudgetReached: true }),
    };
  }

  private hydrateCandidates<T extends { id: number; created_at_epoch: number }>(
    ids: number[],
    cache: Map<number, T | undefined>,
    hydrate: (ids: number[]) => T[],
    orderBy: 'relevance' | 'date_desc' | 'date_asc',
    acceptsDate: (row: T) => boolean
  ): T[] {
    const unseen = ids.filter(id => !cache.has(id));
    for (let offset = 0; offset < unseen.length; offset += 500) {
      const batch = unseen.slice(offset, offset + 500);
      // Cache rejected IDs too. Repeated prefixes must not repeat native work.
      for (const id of batch) cache.set(id, undefined);
      // The vector's date copy can lag behind SQLite. Count and page current rows.
      for (const row of hydrate(batch)) if (acceptsDate(row)) cache.set(row.id, row);
    }
    const rows = ids.flatMap(id => {
      const row = cache.get(id);
      return row ? [row] : [];
    });
    if (orderBy !== 'relevance') rows.sort((a, b) => orderBy === 'date_asc'
      ? epochMs(a.created_at_epoch) - epochMs(b.created_at_epoch) || a.id - b.id
      : epochMs(b.created_at_epoch) - epochMs(a.created_at_epoch) || b.id - a.id);
    return rows;
  }

  private buildWhereFilter(searchType: SearchSelection, readKeys: string[], platformSource?: string): Record<string, any> | undefined {
    const filters: Array<Record<string, any>> = [];

    const categoryFilter = buildCategoryWhereFilter(searchType);
    if (categoryFilter) filters.push(categoryFilter);

    if (readKeys.length > 0) {
      filters.push(buildProjectWhereFilter(readKeys));
    }

    if (platformSource) {
      filters.push({ platform_source: normalizePlatformSource(platformSource) });
    }

    if (filters.length === 0) {
      return undefined;
    }
    if (filters.length === 1) {
      return filters[0];
    }
    return { $and: filters };
  }

  private recencyFilter(
    dateRange: DateRange | undefined,
    ignoreDefaultRecencyWindow: boolean
  ): (row: { created_at_epoch: number }) => boolean {
    let startEpoch: number | undefined;
    let endEpoch: number | undefined;
    if (dateRange) {
      if (dateRange.start != null && dateRange.start !== '') startEpoch = resolveDateBound(dateRange.start, 'start');
      if (dateRange.end != null && dateRange.end !== '') endEpoch = resolveDateBound(dateRange.end, 'end');
    } else if (!ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0) {
      startEpoch = Date.now() - this.defaultRecencyWindowMs;
    }
    return row => row.created_at_epoch != null
      && (startEpoch === undefined || epochMs(row.created_at_epoch) >= startEpoch)
      && (endEpoch === undefined || epochMs(row.created_at_epoch) <= endEpoch);
  }

  private categorizeByDocType(
    chromaResults: { ids: number[]; metadatas: ChromaMetadata[] },
    options: {
      searchObservations: boolean;
      searchSessions: boolean;
      searchPrompts: boolean;
    },
    start = 0,
    end = chromaResults.ids.length,
  ): { obsIds: number[]; sessionIds: number[]; promptIds: number[] } {
    const obsIds: number[] = [];
    const sessionIds: number[] = [];
    const promptIds: number[] = [];

    // SQLite IDs are table-local; aligned metadata preserves each category.
    for (let index = start; index < Math.min(end, chromaResults.ids.length); index++) {
      const id = chromaResults.ids[index];
      const docType = chromaResults.metadatas[index]?.doc_type;
      if (docType === 'observation' && options.searchObservations) {
        obsIds.push(id);
      } else if (docType === 'session_summary' && options.searchSessions) {
        sessionIds.push(id);
      } else if (docType === 'user_prompt' && options.searchPrompts) {
        promptIds.push(id);
      }
    }

    return { obsIds, sessionIds, promptIds };
  }
}
