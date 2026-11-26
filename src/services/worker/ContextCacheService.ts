import { existsSync, readFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import {
  contextCacheDir,
  readContextCache,
  contextCacheVariantId,
  listContextCacheFiles,
  removeContextCache,
  refreshContextProjectCatalog,
  writeContextCache,
  type ContextCacheKeys,
} from '../../shared/context-cache.js';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { GLOBAL_PROJECT } from '../../shared/global-project.js';
import { currentContextFreshness } from '../../shared/context-freshness.js';
import { onContextInvalidation, type ContextInvalidation } from '../../shared/context-invalidation.js';
import { logger } from '../../utils/logger.js';

export const CONTEXT_CACHE_RENDER_DEBOUNCE_MS = 2_000;
export const CONTEXT_CACHE_MAX_VARIANTS = 64;
const CONTEXT_CACHE_INDEX_FILENAME = 'variants.json';

export interface ContextVariantRender {
  body: string;
  cacheable: boolean;
  readKeys?: string[];
  invalidationGenerationAtStart?: number;
}

export interface ContextCacheServiceOptions {
  renderVariant: (keys: ContextCacheKeys) => Promise<ContextVariantRender>;
  expandProjectReadKeys: (projects: string[]) => string[] | Promise<string[]>;
  readFreshness?: (projects: string[]) => string | Promise<string>;
  listCatalogProjects?: () => string[];
  debounceMs?: number;
  maxVariants?: number;
  /** False keeps the files unservable until setServable(true). Default true. */
  initiallyServable?: boolean;
  now?: () => number;
}

interface KnownVariant {
  keys: ContextCacheKeys;
  learnedAtEpochMs: number;
  readKeys: Set<string>;
  /**
   * beginRenderSequence() of the last render whose result reached this
   * variant's file. A render that started earlier (lower sequence) finishing
   * later is dropped, so an older body never replaces a newer one.
   */
  lastPersistedRenderSequence: number;
}

interface PersistedVariantIndex {
  variants: Array<{ keys: ContextCacheKeys; learnedAtEpochMs: number }>;
}

export class ContextCacheService {
  private readonly variants = new Map<string, KnownVariant>();
  private readonly pendingVariantIds = new Set<string>();
  private readonly activeVariantIds = new Set<string>();
  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private renderChain: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void) | null = null;
  private stopped = false;
  private removalGeneration = 0;
  private renderSequence = 0;
  private invalidationGeneration = 0;
  private servable: boolean;
  private readonly debounceMs: number;
  private readonly maxVariants: number;
  private readonly now: () => number;

  constructor(private readonly options: ContextCacheServiceOptions) {
    this.debounceMs = options.debounceMs ?? CONTEXT_CACHE_RENDER_DEBOUNCE_MS;
    this.maxVariants = options.maxVariants ?? CONTEXT_CACHE_MAX_VARIANTS;
    this.now = options.now ?? Date.now;
    this.servable = options.initiallyServable ?? true;
  }

  start(): void {
    for (const entry of this.readIndex().variants) {
      this.variants.set(contextCacheVariantId(entry.keys), {
        keys: entry.keys,
        learnedAtEpochMs: entry.learnedAtEpochMs,
        readKeys: new Set(),
        lastPersistedRenderSequence: 0,
      });
    }
    this.removeOrphanedFiles();
    // Sync on but Realtime not joined yet: a previous worker's files may predate remote ops.
    if (!this.servable) for (const variant of this.variants.values()) this.removeFile(variant.keys);
    this.unsubscribe = onContextInvalidation(invalidation => this.handleInvalidation(invalidation));
    for (const variantId of this.variants.keys()) this.pendingVariantIds.add(variantId);
    if (this.pendingVariantIds.size > 0) this.scheduleRender();
    logger.info('CONTEXT_CACHE', 'Context cache started', { knownVariants: this.variants.size });
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.renderTimer) clearTimeout(this.renderTimer);
    this.renderTimer = null;
    for (const variantId of new Set([...this.pendingVariantIds, ...this.activeVariantIds])) {
      const variant = this.variants.get(variantId);
      if (variant) this.removeFile(variant.keys);
    }
    this.pendingVariantIds.clear();
  }

  recordLiveRender(
    keys: ContextCacheKeys,
    render: ContextVariantRender,
    renderedAtEpochMs: number,
    removalGenerationAtRenderStart?: number,
    freshness?: string,
    renderSequenceAtStart?: number,
  ): void | Promise<void> {
    if (this.stopped) return;
    const variantId = contextCacheVariantId(keys);
    if (!this.variants.has(variantId)) {
      this.dropSupersededVariants(keys);
      this.variants.set(variantId, { keys, learnedAtEpochMs: this.now(), readKeys: new Set(), lastPersistedRenderSequence: 0 });
      this.evictOldestVariants();
      this.writeIndex();
      logger.debug('CONTEXT_CACHE', 'Learned a SessionStart context variant', { variantId, keys });
    }
    const variant = this.variants.get(variantId);
    if (!variant) return;
    const complete = () => {
      if (this.stopped || this.variants.get(variantId) !== variant) return;
      if (removalGenerationAtRenderStart !== undefined && removalGenerationAtRenderStart !== this.removalGeneration) {
        this.requeueAfterRemoval(variantId);
        return;
      }
      if (!this.persistRender(variant, keys, render, renderedAtEpochMs, freshness, renderSequenceAtStart)) return;
      if (render.invalidationGenerationAtStart !== undefined && render.invalidationGenerationAtStart !== this.invalidationGeneration) {
        this.pendingVariantIds.add(variantId);
        this.scheduleRender();
      }
    };
    const refreshed = this.refreshReadKeys(variantId, render.readKeys);
    if (refreshed) return refreshed.then(complete);
    complete();
  }

  warmVariant(keys: ContextCacheKeys, readKeys?: string[]): void | Promise<void> {
    if (this.stopped) return;
    const variantId = contextCacheVariantId(keys);
    const complete = (): void | Promise<void> => {
      if (this.stopped || !this.variants.has(variantId)) return;
      const apply = (freshness: string) => {
        if (this.stopped || !this.variants.has(variantId) || readContextCache(keys, this.now(), freshness)) return;
        this.pendingVariantIds.add(variantId);
        this.scheduleRender();
      };
      const freshness = this.readFreshness(keys.projects);
      if (typeof freshness === 'string') return apply(freshness);
      return freshness.then(apply);
    };
    if (this.variants.has(variantId)) {
      if (readKeys) this.refreshReadKeys(variantId, readKeys);
      return complete();
    }
    const learned = this.recordLiveRender(keys, { body: '', cacheable: false, readKeys }, this.now());
    if (learned) return learned.then(complete);
    return complete();
  }

  removalGenerationNow(): number {
    return this.removalGeneration;
  }

  beginRenderSequence(): number {
    return ++this.renderSequence;
  }

  invalidationGenerationNow(): number {
    return this.invalidationGeneration;
  }

  async flushPendingRenders(): Promise<void> {
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
      this.enqueuePendingRender();
    }
    await this.renderChain;
  }

  /**
   * Cloud sync's Realtime channel joined and caught up (true — SyncClient's
   * onRealtimeCaughtUpChange(true)), or dropped or fell behind an announced
   * head (false). Dropping removes every cached file now; catching up
   * re-renders every known variant.
   */
  setServable(servable: boolean): void {
    if (this.servable === servable) return;
    this.servable = servable;
    logger.info('CONTEXT_CACHE', servable
      ? 'Sync live updates joined; serving precomputed SessionStart context again'
      : 'Sync live updates down; SessionStart takes the live path (pulls first) until they rejoin', { knownVariants: this.variants.size });
    if (!servable) {
      for (const variant of this.variants.values()) this.removeFile(variant.keys);
      return;
    }
    for (const variantId of this.variants.keys()) this.pendingVariantIds.add(variantId);
    if (this.pendingVariantIds.size > 0) this.scheduleRender();
  }

  knownVariantCount(): number {
    return this.variants.size;
  }

  private handleInvalidation(invalidation: ContextInvalidation): void {
    this.invalidationGeneration++;
    if (this.options.listCatalogProjects) {
      try {
        refreshContextProjectCatalog(
          invalidation.scope === 'all' ? 'all' : invalidation.scope.projects,
          this.options.listCatalogProjects,
        );
      } catch (error) {
        // Catalog maintenance must never fail the write that emitted this event.
        logger.warn('CONTEXT_CACHE', 'Could not refresh the SessionStart project catalog', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const removal = invalidation.kind === 'removal';
    if (removal) this.removalGeneration++;
    let matched = 0;
    for (const [variantId, variant] of this.variants) {
      const unresolvedRemoval = removal && (variant.readKeys.size === 0 || this.activeVariantIds.has(variantId));
      if (unresolvedRemoval || invalidation.scope === 'all' || invalidation.scope.projects.some(project => variant.readKeys.has(project.toLowerCase()))) {
        this.pendingVariantIds.add(variantId);
        if (removal) this.removeFile(variant.keys);
        matched++;
      }
    }
    if (matched === 0) return;
    logger.debug('CONTEXT_CACHE', 'Context invalidated', { reason: invalidation.reason, kind: invalidation.kind, variants: matched });
    this.scheduleRender();
  }

  private requeueAfterRemoval(variantId: string): void {
    logger.debug('CONTEXT_CACHE', 'Discarded a render a removal overtook; re-rendering', { variantId });
    this.pendingVariantIds.add(variantId);
    this.scheduleRender();
  }

  private scheduleRender(): void {
    if (this.renderTimer) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      this.enqueuePendingRender();
    }, this.debounceMs);
    this.renderTimer.unref?.();
  }

  private enqueuePendingRender(): void {
    this.renderChain = this.renderChain.then(() => this.renderPending());
  }

  private async renderPending(): Promise<void> {
    const variantIds = [...this.pendingVariantIds];
    this.pendingVariantIds.clear();
    for (const variantId of variantIds) {
      await new Promise<void>(resolve => setImmediate(resolve));
      const variant = this.variants.get(variantId);
      if (!variant) continue;
      if (this.stopped) {
        this.removeFile(variant.keys);
        continue;
      }
      const renderedAtEpochMs = this.now();
      const removalGenerationAtStart = this.removalGeneration;
      const renderSequenceAtStart = this.beginRenderSequence();
      this.activeVariantIds.add(variantId);
      try {
        const freshness = await this.readFreshness(variant.keys.projects);
        await this.refreshReadKeys(variantId);
        if (this.stopped || this.variants.get(variantId) !== variant) continue;
        const render = await this.options.renderVariant(variant.keys);
        if (this.stopped || this.variants.get(variantId) !== variant) continue;
        if (removalGenerationAtStart !== this.removalGeneration) {
          this.requeueAfterRemoval(variantId);
          continue;
        }
        this.persistRender(variant, variant.keys, render, renderedAtEpochMs, freshness, renderSequenceAtStart);
      } catch (error) {
        logger.error('CONTEXT_CACHE', 'Context re-render failed; removing the cached block', { variantId, keys: variant.keys },
          error instanceof Error ? error : new Error(String(error)));
        if (this.variants.get(variantId) === variant && this.claimRenderSequence(variant, renderSequenceAtStart)) {
          this.removeFile(variant.keys);
        }
      } finally {
        this.activeVariantIds.delete(variantId);
      }
    }
  }

  private readFreshness(projects: string[]): string | Promise<string> {
    return this.options.readFreshness ? this.options.readFreshness(projects) : currentContextFreshness(projects);
  }

  private persistRender(variant: KnownVariant, keys: ContextCacheKeys, render: ContextVariantRender, renderedAtEpochMs: number, freshness?: string, renderSequenceAtStart?: number): boolean {
    if (!this.claimRenderSequence(variant, renderSequenceAtStart)) return false;
    if (!render.cacheable || !this.servable) {
      this.removeFile(keys);
      return true;
    }
    try {
      writeContextCache(keys, render.body, renderedAtEpochMs, freshness);
    } catch (error) {
      logger.error('CONTEXT_CACHE', 'Failed to write the cached context block', { keys },
        error instanceof Error ? error : new Error(String(error)));
      this.removeFile(keys);
    }
    return true;
  }

  /**
   * Order render results by render start, not completion: a render that began
   * before the one already on disk carries an older body, so neither its write
   * nor its removal may land. Returns false for such a render; otherwise records
   * its ticket as the variant's latest. An untickted render (undefined) is not
   * ordered. Authoritative removals (an invalidation, eviction, teardown,
   * setServable(false)) call removeFile directly and are not gated.
   */
  private claimRenderSequence(variant: KnownVariant, renderSequenceAtStart: number | undefined): boolean {
    if (renderSequenceAtStart === undefined) return true;
    if (renderSequenceAtStart < variant.lastPersistedRenderSequence) {
      logger.debug('CONTEXT_CACHE', 'Dropped a render a newer render overtook', {
        variantId: contextCacheVariantId(variant.keys),
        renderSequenceAtStart,
        lastPersistedRenderSequence: variant.lastPersistedRenderSequence,
      });
      return false;
    }
    variant.lastPersistedRenderSequence = renderSequenceAtStart;
    return true;
  }

  private removeFile(keys: ContextCacheKeys): void {
    try {
      removeContextCache(keys);
    } catch (error) {
      logger.error('CONTEXT_CACHE', 'Failed to remove a cached context block', { keys },
        error instanceof Error ? error : new Error(String(error)));
    }
  }

  private refreshReadKeys(variantId: string, provided?: string[]): void | Promise<void> {
    const variant = this.variants.get(variantId);
    if (!variant) return;
    const expanded = provided ?? this.options.expandProjectReadKeys(variant.keys.projects);
    const apply = (readKeys: string[]) => {
      if (this.stopped || this.variants.get(variantId) !== variant) return;
      variant.readKeys = new Set([...variant.keys.projects, GLOBAL_PROJECT, ...readKeys].map(project => project.toLowerCase()));
    };
    if (Array.isArray(expanded)) {
      apply(expanded);
      return;
    }
    return expanded.then(apply);
  }

  /** The same panel for an earlier merge state (`facts`) can never be served again: remove it now, not at eviction. */
  private dropSupersededVariants(keys: ContextCacheKeys): void {
    if (!keys.facts) return;
    const familyId = contextCacheVariantId({ ...keys, facts: undefined });
    for (const [variantId, variant] of this.variants) {
      if (!variant.keys.facts || contextCacheVariantId({ ...variant.keys, facts: undefined }) !== familyId) continue;
      this.variants.delete(variantId);
      this.pendingVariantIds.delete(variantId);
      this.removeFile(variant.keys);
    }
  }

  private evictOldestVariants(): void {
    while (this.variants.size > this.maxVariants) {
      let oldestId: string | null = null;
      let oldestEpoch = Number.POSITIVE_INFINITY;
      for (const [variantId, variant] of this.variants) {
        if (variant.learnedAtEpochMs < oldestEpoch) {
          oldestEpoch = variant.learnedAtEpochMs;
          oldestId = variantId;
        }
      }
      if (oldestId === null) return;
      const evicted = this.variants.get(oldestId)!;
      this.variants.delete(oldestId);
      this.pendingVariantIds.delete(oldestId);
      this.removeFile(evicted.keys);
    }
  }

  private removeOrphanedFiles(): void {
    for (const fileName of listContextCacheFiles()) {
      const variantId = fileName.replace(/\.json$/, '');
      if (this.variants.has(variantId)) continue;
      try {
        unlinkSync(join(contextCacheDir(), fileName));
      } catch (error) {
        logger.warn('CONTEXT_CACHE', 'Failed to remove an orphaned cached context block', { fileName },
          error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private indexPath(): string {
    return join(contextCacheDir(), CONTEXT_CACHE_INDEX_FILENAME);
  }

  private readIndex(): PersistedVariantIndex {
    const indexPath = this.indexPath();
    if (!existsSync(indexPath)) return { variants: [] };
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf-8')) as Partial<PersistedVariantIndex>;
      const variants = Array.isArray(parsed.variants) ? parsed.variants : [];
      return {
        variants: variants.filter(entry =>
          entry && Array.isArray(entry.keys?.projects) && typeof entry.keys.platformSource === 'string'
          && typeof entry.keys.colors === 'boolean' && typeof entry.learnedAtEpochMs === 'number'
          && (entry.keys.cwd === undefined || typeof entry.keys.cwd === 'string')),
      };
    } catch (error) {
      logger.warn('CONTEXT_CACHE', 'Context cache index unreadable; starting with no known variants', { indexPath },
        error instanceof Error ? error : new Error(String(error)));
      return { variants: [] };
    }
  }

  private writeIndex(): void {
    const index: PersistedVariantIndex = {
      variants: [...this.variants.values()].map(variant => ({
        keys: variant.keys,
        learnedAtEpochMs: variant.learnedAtEpochMs,
      })),
    };
    try {
      writeJsonFileAtomic(this.indexPath(), index);
    } catch (error) {
      logger.error('CONTEXT_CACHE', 'Failed to write the context cache index', { indexPath: this.indexPath() },
        error instanceof Error ? error : new Error(String(error)));
    }
  }
}
