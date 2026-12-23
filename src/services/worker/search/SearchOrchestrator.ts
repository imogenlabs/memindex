import { SessionSearch } from '../../sqlite/SessionSearch.js';
import { SessionStore } from '../../sqlite/SessionStore.js';
import { ChromaSync } from '../../sync/ChromaSync.js';

import { ChromaSearchStrategy } from './strategies/ChromaSearchStrategy.js';
import { SQLiteSearchStrategy, type KeywordSearchReader } from './strategies/SQLiteSearchStrategy.js';
import { HybridSearchStrategy } from './strategies/HybridSearchStrategy.js';

import type {
  StrategySearchOptions,
  StrategySearchResult,
  ObservationSearchResult,
  SearchResults,
  SearchCategory
} from './types.js';
import { SEARCH_CATEGORIES, SEARCH_CONSTANTS, isCategoryRequested } from './types.js';
import { ChromaUnavailableError } from './errors.js';
import { projectReadKeysFor } from './project-where-filter.js';
import { AppError } from '../../server/ErrorHandler.js';
import { logger } from '../../../utils/logger.js';
import { epochMs } from '../../../shared/epoch-ms.js';
import { normalizePlatformSource } from '../../../shared/platform-source.js';
import { fuseByReciprocalRank } from '../../../shared/reciprocal-rank-fusion.js';

interface NormalizedParams extends StrategySearchOptions {
  concepts?: string[];
  files?: string[];
  obsType?: string[];
}

function copyCategory<K extends SearchCategory>(
  target: SearchResults,
  source: SearchResults,
  category: K
): void {
  target[category] = source[category];
}

interface SearchRequestInput {
  query?: unknown;
  project?: unknown;
  platformSource?: unknown;
  dateRange?: { start?: unknown; end?: unknown } | null;
  obsType?: unknown;
  concepts?: unknown;
  files?: unknown;
}

function isPresent(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && value !== '';
}

export function assertSearchHasQueryOrFilter(input: SearchRequestInput): void {
  const hasDateRange = !!input.dateRange && (isPresent(input.dateRange.start) || isPresent(input.dateRange.end));
  const hasFilter = hasDateRange
    || [input.project, input.platformSource, input.obsType, input.concepts, input.files].some(isPresent);
  if (!isPresent(input.query) && !hasFilter) {
    throw new AppError('Either query or filters required for search', 400, 'INVALID_SEARCH_REQUEST');
  }
}

export class SearchOrchestrator {
  private chromaStrategy: ChromaSearchStrategy | null = null;
  private sqliteStrategy: SQLiteSearchStrategy;
  private hybridStrategy: HybridSearchStrategy | null = null;

  constructor(
    private sessionSearch: SessionSearch,
    private sessionStore: SessionStore,
    private chromaSync: ChromaSync | null,
    private defaultRecencyWindowMs: number = SEARCH_CONSTANTS.RECENCY_WINDOW_MS,
    keywordReader: KeywordSearchReader | null = null
  ) {
    this.sqliteStrategy = new SQLiteSearchStrategy(sessionSearch, keywordReader);

    if (chromaSync) {
      this.chromaStrategy = new ChromaSearchStrategy(chromaSync, sessionStore, defaultRecencyWindowMs);
      this.hybridStrategy = new HybridSearchStrategy(chromaSync, sessionStore, sessionSearch);
    }
  }

  async search(args: any): Promise<StrategySearchResult> {
    const options = this.normalizeParams(args);
    assertSearchHasQueryOrFilter(options);

    return await this.executeWithFallback(options);
  }

  /** Shared semantic candidate selection; callers retain their own fallback/formatting. */
  async searchChroma(options: StrategySearchOptions, deadlineMs?: number): Promise<StrategySearchResult> {
    if (!this.chromaStrategy) throw new Error('Chroma is not configured');
    return await this.chromaStrategy.search(options, deadlineMs);
  }

  private async executeWithFallback(
    options: NormalizedParams
  ): Promise<StrategySearchResult> {
    if (!options.query) {
      logger.debug('SEARCH', 'Orchestrator: Filter-only query, using SQLite', {});
      return await this.sqliteStrategy.search(options);
    }

    if (this.chromaStrategy) {
      logger.debug('SEARCH', 'Orchestrator: Using Chroma semantic search', {});
      const offset = Number(options.offset ?? 0);
      const limit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
      const candidateOptions = { ...options, offset: 0, limit: offset + limit };
      let chromaResult: StrategySearchResult;
      try {
        chromaResult = await this.searchChroma({
          ...candidateOptions,
          keepCandidateWindow: options.orderBy === 'relevance',
          fixedCandidateWindow: options.orderBy === 'relevance',
        });
      } catch (error) {
        const errorObj = error instanceof Error ? error : new Error(String(error));
        throw new ChromaUnavailableError(
          `Chroma query failed: ${errorObj.message}`,
          errorObj
        );
      }
      const supplemented = options.orderBy === 'relevance'
        ? await this.fuseWithKeywordMatches(candidateOptions, chromaResult, { fixedKeywordWindow: true })
        : await this.supplementEmptyCategories(candidateOptions, chromaResult);
      return {
        ...supplemented,
        results: {
          observations: supplemented.results.observations.slice(offset, offset + limit),
          sessions: supplemented.results.sessions.slice(offset, offset + limit),
          prompts: supplemented.results.prompts.slice(offset, offset + limit),
        },
      };
    }

    logger.debug('SEARCH', 'Orchestrator: Chroma not configured, falling back to SQLite', {});
    return await this.sqliteStrategy.search(options);
  }

  /**
   * Relevance order: rank each requested category by reciprocal rank fusion of
   * Chroma's rows and the keyword (FTS5) rows, as the server's hybrid search
   * does. A keyword match counts whether or not Chroma ranked it, so an exact
   * identifier the embedding ranks badly still reaches the page (#6539), and a
   * category Chroma left empty takes the keyword order alone.
   *
   * `chromaResult` holds Chroma's whole candidate window (`keepCandidateWindow`),
   * and the keyword leg reads KEYWORD_LEG_CANDIDATES rows or to the page end
   * (`options.limit`), whichever is more. So a row both legs rank just below a
   * small page still reaches it, and the fused order does not change with the
   * page. The keyword leg applies the row filters and an explicit date range.
   *
   * A typed search reads keyword matches of any age, as the no-Chroma path
   * does. Per-prompt injection sets `keywordRecencyWindow`, so a row nobody
   * asked for keeps the semantic window. `keepSemanticWindow` is for a request
   * that omitted its limit: a category keeps at least as many rows as Chroma
   * ranked for it, which such a request has always received.
   */
  async fuseWithKeywordMatches(
    options: StrategySearchOptions,
    chromaResult: StrategySearchResult,
    { keywordRecencyWindow = false, keepSemanticWindow = false, fixedKeywordWindow = false }:
      { keywordRecencyWindow?: boolean; keepSemanticWindow?: boolean; fixedKeywordWindow?: boolean } = {}
  ): Promise<StrategySearchResult> {
    const limit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
    const dateRange = keywordRecencyWindow && !options.dateRange
      && !options.ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0
      ? { start: Date.now() - this.defaultRecencyWindowMs } : options.dateRange;
    const semantic = chromaResult.results;
    const maxSemanticWindow = keepSemanticWindow
      ? Math.max(
        0,
        ...SEARCH_CATEGORIES
          .filter(category => isCategoryRequested(options.searchType, category))
          .map(category => semantic[category].length),
      )
      : 0;
    const keyword = await this.sqliteStrategy.search({
      ...options, dateRange, orderBy: 'relevance', offset: 0,
      limit: Math.max(limit, SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES, maxSemanticWindow),
      skipSubstringFallback: true,
    });

    const voteLimit = SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES;
    const fuse = <T extends { id: number; created_at_epoch: number }>(
      category: SearchCategory, semanticRows: T[], keywordRows: T[], continuation: T[] = []
    ): T[] => {
      if (!isCategoryRequested(options.searchType, category)) return semanticRows;
      const end = keepSemanticWindow ? Math.max(limit, semanticRows.length) : limit;
      const ranked = fuseByReciprocalRank([
        fixedKeywordWindow ? semanticRows : semanticRows.slice(0, voteLimit),
        keywordRows.slice(0, voteLimit),
      ]);
      const seen = new Set<number>();
      const semanticTail = fixedKeywordWindow ? continuation : [...semanticRows.slice(voteLimit), ...continuation];
      // Read at least `end` keyword rows above. Until that leg is exhausted,
      // its union with the ranked prefix already fills the page, so semantic
      // continuation cannot precede keyword rows discovered by a later page.
      return [...ranked, ...keywordRows.slice(voteLimit), ...semanticTail].filter(row => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      }).slice(0, end);
    };
    const results: SearchResults = {
      observations: fuse('observations', semantic.observations, keyword.results.observations, chromaResult.semanticContinuation?.observations),
      sessions: fuse('sessions', semantic.sessions, keyword.results.sessions, chromaResult.semanticContinuation?.sessions),
      prompts: fuse('prompts', semantic.prompts, keyword.results.prompts, chromaResult.semanticContinuation?.prompts),
    };

    const requested = SEARCH_CATEGORIES.filter(category => isCategoryRequested(options.searchType, category));
    const keywordRows = requested.some(category => keyword.results[category].length > 0);
    const semanticRows = requested.some(category => semantic[category].length > 0
      || (chromaResult.semanticContinuation?.[category].length ?? 0) > 0);
    return {
      results,
      usedChroma: true,
      strategy: !keywordRows ? 'chroma' : !semanticRows ? 'sqlite' : 'hybrid',
    };
  }

  async supplementEmptyCategories(
    options: StrategySearchOptions,
    chromaResult: StrategySearchResult
  ): Promise<StrategySearchResult> {
    const requestedCategories = SEARCH_CATEGORIES
      .filter(category => isCategoryRequested(options.searchType, category));
    const limit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
    const emptyCategories = requestedCategories
      .filter(category => chromaResult.results[category].length === 0);
    const refillCategories = requestedCategories.filter(category =>
      chromaResult.results[category].length === 0
      || (chromaResult.semanticBudgetReached && chromaResult.results[category].length < limit));

    if (refillCategories.length === 0) {
      return chromaResult;
    }

    if (emptyCategories.length === requestedCategories.length) {
      logger.debug('SEARCH', 'Orchestrator: Chroma returned zero matches for every requested category; falling back to SQLite', {});
      return await this.sqliteStrategy.search(options);
    }

    logger.debug('SEARCH', 'Orchestrator: Supplementing semantic categories from SQLite', {
      categories: refillCategories.join(',')
    });

    const mergedResults: SearchResults = { ...chromaResult.results };
    let supplemented = false;
    for (const category of refillCategories) {
      const semanticRows = chromaResult.results[category];
      // Empty categories keep the existing all-history fallback. A partial
      // page at the work cap must retain its active semantic date window.
      const dateRange = semanticRows.length > 0 && !options.dateRange
        && !options.ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0
        ? { start: Date.now() - this.defaultRecencyWindowMs } : options.dateRange;
      const sqliteResult = await this.sqliteStrategy.search({ ...options, dateRange, searchType: category });
      if (sqliteResult.results[category].length > 0) {
        if (semanticRows.length === 0) {
          copyCategory(mergedResults, sqliteResult.results, category);
        } else {
          const seen = new Set(semanticRows.map(row => row.id));
          const rows = [...semanticRows, ...sqliteResult.results[category].filter(row => {
            if (seen.has(row.id)) return false;
            seen.add(row.id);
            return true;
          })];
          const orderBy = options.orderBy ?? 'date_desc';
          if (orderBy === 'date_asc' || orderBy === 'date_desc') rows.sort((a, b) => orderBy === 'date_asc'
            ? epochMs(a.created_at_epoch) - epochMs(b.created_at_epoch) || a.id - b.id
            : epochMs(b.created_at_epoch) - epochMs(a.created_at_epoch) || b.id - a.id);
          // Each category owns a separate SQLite ID space.
          copyCategory(mergedResults, { ...mergedResults, [category]: rows.slice(0, limit) }, category);
        }
        supplemented = true;
      }
    }

    return supplemented
      ? { results: mergedResults, usedChroma: true, strategy: 'hybrid' }
      : chromaResult;
  }

  async findByFile(filePath: string, args: any): Promise<{
    observations: ObservationSearchResult[];
    sessions: any[];
    usedChroma: boolean;
  }> {
    const options = this.normalizeParams(args);

    if (this.hybridStrategy) {
      return await this.hybridStrategy.findByFile(filePath, options);
    }

    const readKeys = projectReadKeysFor(this.sessionStore, options.project, options.projects);
    const results = this.sqliteStrategy.findByFile(filePath, {
      ...options,
      projects: readKeys.length > 0 ? readKeys : undefined,
    });
    return { ...results, usedChroma: false };
  }

  private normalizeParams(args: any): NormalizedParams {
    const normalized: any = { ...args };

    if (normalized.concepts && typeof normalized.concepts === 'string') {
      normalized.concepts = normalized.concepts.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    if (normalized.files && typeof normalized.files === 'string') {
      normalized.files = normalized.files.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    if (normalized.obs_type && typeof normalized.obs_type === 'string') {
      normalized.obsType = normalized.obs_type.split(',').map((s: string) => s.trim()).filter(Boolean);
      delete normalized.obs_type;
    }

    if (normalized.type && typeof normalized.type === 'string' && normalized.type.includes(',')) {
      normalized.type = normalized.type.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    if (normalized.type && !normalized.searchType) {
      const categories = Array.isArray(normalized.type) ? normalized.type : [normalized.type];
      if (categories.length > 0 && categories.every((category: string) => SEARCH_CATEGORIES.includes(category as SearchCategory))) {
        normalized.searchType = normalized.type;
        delete normalized.type;
      }
    }

    const dateStart = normalized.dateStart ?? normalized.date_start ?? normalized.date_from;
    const dateEnd = normalized.dateEnd ?? normalized.date_end ?? normalized.date_to;
    if ((dateStart != null && dateStart !== '') || (dateEnd != null && dateEnd !== '')) {
      normalized.dateRange = {
        start: dateStart,
        end: dateEnd
      };
    }
    delete normalized.dateStart;
    delete normalized.dateEnd;
    delete normalized.date_start;
    delete normalized.date_end;
    delete normalized.date_from;
    delete normalized.date_to;

    if (normalized.isFolder === 'true') {
      normalized.isFolder = true;
    } else if (normalized.isFolder === 'false') {
      normalized.isFolder = false;
    }

    const rawPlatformSource = normalized.platformSource ?? normalized.platform_source;
    if (typeof rawPlatformSource === 'string' && rawPlatformSource.trim()) {
      normalized.platformSource = normalizePlatformSource(rawPlatformSource);
    } else {
      delete normalized.platformSource;
    }
    delete normalized.platform_source;

    return normalized;
  }
}
