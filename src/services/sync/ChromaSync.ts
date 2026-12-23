
import { ChromaMcpManager } from './ChromaMcpManager.js';
import { estimateBacklogRemaining, orderByBacklogRemaining, runBackfillSweep } from './backfill-scheduler.js';
import { withinSearchBudget } from './chroma-search-budget.js';
import { isQueuedChromaRowDelete, runOnChromaRowCleanupLane } from './chroma-row-cleanup.js';
import {
  CHROMA_FACT_MODES,
  CHROMA_RESTORE_MARKER,
  ChromaSyncState,
  DEFAULT_CHROMA_FACT_MODE,
  parseChromaFactMode,
  ProjectWatermarks,
  type ChromaFactMode,
  type PendingRowDelete,
} from './ChromaSyncState.js';
import { existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { parseStringListField } from './string-list-field.js';
import { ParsedObservation, ParsedSummary } from '../../sdk/parser.js';
import type { SessionStore as SessionStoreType } from '../sqlite/SessionStore.js';
import { logger } from '../../utils/logger.js';
import { parseBoundedNumber, resolveBoundedNumber } from '../../shared/bounded-setting.js';
import { ChromaCorruptCollectionError, ChromaDeleteOutcomeUnknownError, ChromaQueueFullError, ChromaUnavailableError } from '../worker/search/errors.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, paths, resolveDataDir } from '../../shared/paths.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import type * as SqliteFilesModule from '../sqlite/observations/files.js';
import { streamRows } from '../sqlite/stream-rows.js';

type SessionStore = SessionStoreType;

const lazyCreateRequire = (): ((id: string) => unknown) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('module') as typeof import('module');
  return mod.createRequire(import.meta.url);
};

let _filesHelper: typeof SqliteFilesModule | undefined;
function loadFilesHelper(): typeof SqliteFilesModule {
  if (!_filesHelper) {
    const req = lazyCreateRequire();
    _filesHelper = req('../sqlite/observations/files.js') as typeof SqliteFilesModule;
  }
  return _filesHelper;
}

export interface ChromaDocument {
  id: string;
  document: string;
  metadata: Record<string, string | number>;
}

/**
 * Chroma doc_type → row-writer kind, mirroring the worker routes'
 * CHROMA_DOC_TYPES. Row cleanup (`deleteRowDocuments`) receives the doc_type
 * but must queue on the same `rowWriters` turn live writes and backfill key by
 * kind, so the two string spaces meet here. Unknown doc types fall back to
 * their own name: they match no writer key, which only matters if a new doc
 * type is added without updating this table.
 */
const DOC_TYPE_ROW_KIND: Record<string, string> = {
  observation: 'observations',
  session_summary: 'summaries',
  user_prompt: 'prompts',
};

/**
 * Why a backfill run stopped before attempting every row: the worker began
 * shutting down (local Chroma then refuses every write), Chroma refused
 * writes for MAX_CONSECUTIVE_BATCH_FAILURES rows in a row, or the collection
 * was dropped as corrupt mid-run (#3202). In the first two cases the rows stay
 * pending or above the watermark and the next run resumes from them; after a
 * drop, every project is rebuilt from zero.
 */
export type BackfillAbortReason = 'shutdown' | 'write_failures' | 'collection_dropped';

export type BackfillOutcome = 'completed' | 'rows_pending' | BackfillAbortReason;

export interface BackfillKindResult {
  writtenDocs: number;
  emptyRows: number;
  abortReason: BackfillAbortReason | null;
  writeFailures: boolean;
}

export interface MergedIntoProjectTarget {
  docType: 'observation' | 'session_summary' | 'user_prompt';
  sqliteId: number;
}

export interface StoredObservation {
  id: number;
  memory_session_id: string;
  project: string;
  merged_into_project: string | null;
  platform_source?: string | null;
  text: string | null;
  type: string;
  title: string | null;
  subtitle: string | null;
  facts: string | null; 
  narrative: string | null;
  concepts: string | null; 
  files_read: string | null;
  files_modified: string | null;
  prompt_number: number;
  created_at_epoch: number;
}

export interface StoredSummary {
  id: number;
  memory_session_id: string;
  project: string;
  merged_into_project: string | null;
  platform_source?: string | null;
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  notes: string | null;
  prompt_number: number;
  created_at_epoch: number;
}

export interface StoredUserPrompt {
  id: number;
  content_session_id: string;
  prompt_number: number;
  prompt_text: string;
  created_at_epoch: number;
  memory_session_id: string;
  project: string;
  platform_source: string;
}

export interface CurrentRow<T> {
  row: T;
  replaceExisting: boolean;
}

interface BackfillPacing {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const BACKFILL_PAUSE_RATIO_SETTING = 'MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO';
// Max 10: bulk writes then take at most 1/11 of a rebuild's wall time, so a
// rebuild runs up to 11x slower. A larger ratio only stretches a full rebuild
// into days without lowering the live path's cost, which is never paced.
const BACKFILL_PAUSE_RATIO_BOUNDS = { min: 0, max: 10, integer: false } as const;
const DEFAULT_BACKFILL_PAUSE_RATIO = 1;

const REAL_BACKFILL_PACING: BackfillPacing = {
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => performance.now(),
};
/** Longest single pause slice: shutdown is noticed within this, not after a whole pause. */
const BACKFILL_PAUSE_SLICE_MS = 1000;

function shutdownBegan(): boolean {
  return !ChromaMcpManager.getInstance().acceptsMutations();
}

function observationTitleText(obs: Pick<StoredObservation, 'title' | 'subtitle'>): string {
  const title = obs.title?.trim() === 'Untitled' ? '' : obs.title?.trim() ?? '';
  return [title, obs.subtitle?.trim() ?? ''].filter(part => part.length > 0).join('\n');
}

const CHROMA_MCP_EMBEDDING_FUNCTIONS: ReadonlySet<string> = new Set([
  'default', 'openai', 'cohere', 'jina', 'voyageai', 'roboflow',
]);

// Observation facts are indexed one document per fact by default. 'joined'
// combines them into one document and 'off' leaves them out, so a large history
// can keep semantic search with a much smaller index. A change rebuilds
// the collection once (see ChromaSync.applyFactModeChange).
const CHROMA_FACT_MODE_SETTING = 'MEMINDEX_CHROMA_FACT_MODE';

/** The configured fact mode; an unknown value warns and uses the default. */
function readConfiguredFactMode(): ChromaFactMode {
  const raw = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)[CHROMA_FACT_MODE_SETTING];
  const mode = parseChromaFactMode(raw);
  if (mode !== null) return mode;
  if (typeof raw === 'string' && raw.trim() !== '') {
    logger.warn('CHROMA_SYNC', 'Invalid observation fact mode; using the default', {
      setting: CHROMA_FACT_MODE_SETTING,
      value: raw,
      allowed: CHROMA_FACT_MODES,
      default: DEFAULT_CHROMA_FACT_MODE
    });
  }
  return DEFAULT_CHROMA_FACT_MODE;
}

const CORRUPT_SEGMENT_ERROR_SIGNATURE = 'Failed to apply logs to the hnsw segment writer';
const CORRUPT_SEGMENT_CONFIRMING_BATCHES = 2;

export interface ChromaQueryProgress {
  exhausted?: boolean;
}

export interface ChromaCollectionDrop {
  collection: string;
  droppedAt: string;
  documentCount: number | null;
  error: string;
}

const CHROMA_OVERFETCH_FACTOR = 20;
const CHROMA_OVERFETCH_CAP = 2000;

type MetadataPredicate = (metadata: Record<string, unknown>) => boolean;

function buildClientSidePredicate(where: unknown): MetadataPredicate | null {
  if (!where || typeof where !== 'object' || Array.isArray(where)) return null;

  const entries = Object.entries(where);
  if (entries.length !== 1) return null;
  const [key, value] = entries[0];

  if (key === '$and' || key === '$or') {
    if (!Array.isArray(value) || value.length < 2) return null;
    const clauses = value.map(clause => buildClientSidePredicate(clause));
    if (clauses.some(clause => clause === null)) return null;
    const predicates = clauses as MetadataPredicate[];
    return key === '$and'
      ? metadata => predicates.every(predicate => predicate(metadata))
      : metadata => predicates.some(predicate => predicate(metadata));
  }
  if (key.startsWith('$')) return null;

  const isOperatorObject = value !== null && typeof value === 'object' && !Array.isArray(value);
  if (isOperatorObject && Object.keys(value).length === 1 && '$in' in value) {
    const allowed = (value as { $in: unknown }).$in;
    if (
      !Array.isArray(allowed) ||
      allowed.length === 0 ||
      !allowed.every(candidate => isMetadataScalar(candidate) && typeof candidate === typeof allowed[0])
    ) {
      return null;
    }
    return metadata => allowed.includes(metadata[key]);
  }
  const expected = isOperatorObject && Object.keys(value).length === 1 && '$eq' in value
    ? (value as { $eq: unknown }).$eq
    : value;
  if (!isMetadataScalar(expected)) {
    return null;
  }
  return metadata => metadata[key] === expected;
}

function isMetadataScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

const DOC_TYPE_TABLE: Record<string, string> = {
  observation: 'observations',
  session_summary: 'session_summaries',
  user_prompt: 'user_prompts',
};

/**
 * How many recorded post-delete cleanups one pass retries. An outage-time
 * session delete can record hundreds or thousands of rows on a large install,
 * and the pass runs before the backfill's writes; the remainder waits for the
 * next sweep or reconnect instead of stalling startup.
 */
const MAX_PENDING_ROW_DELETE_RETRIES_PER_PASS = 100;

const PENDING_LOOKUP_CHUNK = 500;

function selectInChunks<T>(ids: number[], select: (chunk: number[]) => T[]): T[] {
  const rows: T[] = [];
  for (let offset = 0; offset < ids.length; offset += PENDING_LOOKUP_CHUNK) {
    rows.push(...select(ids.slice(offset, offset + PENDING_LOOKUP_CHUNK)));
  }
  return rows;
}

function requestPendingRowDeleteDrain(): void {
  ChromaSync.requestPendingRowDeleteDrain();
}

export class ChromaSync {
  private project: string;
  private collectionName: string;
  private collectionEnsuredGeneration = -1;
  private thinUnfilteredWindows = new Map<string, { size: number; matches: number }>();
  private static readonly SELECTIVE_FILTER_MEMO_CAP = 256;
  private collectionCreation: Promise<void> | null = null;
  private fallbackFactMode: ChromaFactMode | null = null;
  /** Resolved once per instance; a settings change takes effect after restart. */
  private readonly BATCH_SIZE = 100;
  private static readonly BACKFILL_ROW_CHUNK = 100;
  private readonly MAX_CONSECUTIVE_BATCH_FAILURES = 3;

  private static collectionGeneration = 0;
  private static restoreReset: Promise<void> | null = null;
  private static factModeTransition: Promise<void> | null = null;
  private static activeLiveObservationWrites = 0;
  private static liveWriteIdleWaiters: Array<() => void> = [];

  private static backfillStore: SessionStore | null = null;
  private static pendingDeleteDrain: Promise<void> | null = null;
  private static pendingDeleteDrainRequested = false;

  private static rowWriters = new Map<string, Promise<void>>();

  /**
   * Process-wide FIFO turn for paced backfill rows. The concurrent project
   * backfills share one pace budget, so only the turn holder writes or waits.
   * Live writes never take it.
   */
  private static backfillTurn: Promise<void> = Promise.resolve();

  /** Earliest time (on the pacing clock) the next paced backfill write may start. */
  private static backfillPaceUntil = 0;

  private static pacing: BackfillPacing = REAL_BACKFILL_PACING;
  /** Last invalid ratio already warned about, so a backfill's three kinds warn once. */
  private static lastWarnedPauseRatio: unknown;

  static setBackfillPacingForTesting(hooks: BackfillPacing | null): void {
    ChromaSync.pacing = hooks ?? REAL_BACKFILL_PACING;
    ChromaSync.backfillTurn = Promise.resolve();
    ChromaSync.backfillPaceUntil = 0;
    ChromaSync.lastWarnedPauseRatio = undefined;
  }

  /** Read once per backfill; an invalid value warns once until it changes. */
  private static readBackfillPauseRatio(): number {
    const raw = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)[BACKFILL_PAUSE_RATIO_SETTING];
    if (raw === ChromaSync.lastWarnedPauseRatio && parseBoundedNumber(raw, BACKFILL_PAUSE_RATIO_BOUNDS) === null) {
      return DEFAULT_BACKFILL_PAUSE_RATIO;
    }
    ChromaSync.lastWarnedPauseRatio = raw;
    return resolveBoundedNumber('CHROMA_SYNC', BACKFILL_PAUSE_RATIO_SETTING, raw,
      BACKFILL_PAUSE_RATIO_BOUNDS, DEFAULT_BACKFILL_PAUSE_RATIO);
  }

  /** Sleeps until `deadline` in short slices; true as soon as shutdown is seen, so a long wait never delays it. */
  private static async waitUntilUnlessShutdown(deadline: number): Promise<boolean> {
    for (let remaining = deadline - ChromaSync.pacing.now(); remaining > 0;
         remaining = deadline - ChromaSync.pacing.now()) {
      await ChromaSync.pacing.sleep(Math.min(remaining, BACKFILL_PAUSE_SLICE_MS));
      if (shutdownBegan()) return true;
    }
    return shutdownBegan();
  }

  /** Joins the FIFO backfill turn; the returned function hands it to the next row. */
  private static async acquireBackfillTurn(): Promise<() => void> {
    const previous = ChromaSync.backfillTurn;
    let release!: () => void;
    ChromaSync.backfillTurn = new Promise<void>(resolve => { release = resolve; });
    await previous;
    return release;
  }

  private async acquireRowWriter(kind: string, id: number): Promise<() => void> {
    const key = JSON.stringify([this.collectionName, kind, id]);
    const previous = ChromaSync.rowWriters.get(key);
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    ChromaSync.rowWriters.set(key, current);
    await previous;
    return () => {
      release();
      if (ChromaSync.rowWriters.get(key) === current) ChromaSync.rowWriters.delete(key);
    };
  }

  /**
   * Takes the backfill turn (ratio > 0), waits out the shared pace holding only
   * the turn, then takes the row writer, so live writes are never blocked by the
   * wait. Null on shutdown. The turn is released here if anything throws.
   */
  private async acquirePacedRowWriter(kind: string, rowId: number, pauseRatio: number):
      Promise<{ releaseRow: () => void; releaseTurn: () => void } | null> {
    const releaseTurn = pauseRatio > 0 ? await ChromaSync.acquireBackfillTurn() : () => {};
    try {
      if (pauseRatio > 0 && await ChromaSync.waitUntilUnlessShutdown(ChromaSync.backfillPaceUntil)) {
        releaseTurn();
        return null;
      }
      return { releaseRow: await this.acquireRowWriter(kind, rowId), releaseTurn };
    } catch (err) {
      releaseTurn();
      throw err;
    }
  }

  private static corruptSegmentBatches = new Map<string, Set<string>>();

  private static droppedCollections = new Set<string>();
  private static collectionDrops = new Map<string, Promise<void>>();

  private static failedDropAttempts = new Map<string, number>();
  private static readonly MAX_FAILED_DROP_ATTEMPTS = 3;

  private static lastCollectionDrop: ChromaCollectionDrop | null = null;

  constructor(project: string) {
    this.project = project;
    const sanitized = project
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/[^a-zA-Z0-9]+$/, '');  
    this.collectionName = `cm__${sanitized || 'unknown'}`;
  }

  public getCollectionName(): string {
    return this.collectionName;
  }

  static registerBackfillStore(store: SessionStore): void {
    ChromaSync.backfillStore = store;
    // Retry the post-delete cleanups Chroma refused as soon as it is back
    // (#5664), not only on the next sweep: a worker can outlive the outage for
    // days, and the records are the documents' only way out. The listener is a
    // module-level function so repeated registration cannot stack calls.
    ChromaMcpManager.getInstance().onConnectionRecovered(requestPendingRowDeleteDrain);
  }

  /**
   * Chroma came back after an outage: retry the cleanups it refused (#5664)
   * now instead of on the next worker start. Deferred while a backfill sweep
   * owns the lane — the sweep runs it before returning — because the two passes
   * must never run at the same time. Idempotent and single-flight: a repeated
   * reconnect joins the pass already running, and a pass that fails or is
   * stopped leaves the records in the checkpoint for the next attempt.
   */
  static requestPendingRowDeleteDrain(): void {
    const store = ChromaSync.backfillStore;
    if (!store) return;
    if (ChromaSync.backfillInProgress) {
      ChromaSync.pendingDeleteDrainRequested = true;
      return;
    }
    void ChromaSync.runPendingRowDeleteDrain(store);
  }

  /**
   * Run one drain pass, or join the one already running. A sweep enters with
   * onCleanupLane=false because it is not competing with the delete routes; a
   * connection recovery enters on the cleanup lane so a burst of scheduled
   * cleanups cannot interleave with it.
   */
  private static runPendingRowDeleteDrain(store: SessionStore): Promise<void> {
    const running = ChromaSync.pendingDeleteDrain;
    if (running) return running;

    const pass = async (): Promise<void> => {
      // Cheap when nothing was refused: a recovery is common, records are not.
      if (ChromaSyncState.getPendingRowDeletes().length === 0) return;
      const sync = new ChromaSync('memindex');
      // One pass drains a bounded batch so a large outage backlog cannot stall
      // the backfill's writes. The next batch is only worth starting when the
      // previous one cleared something or yielded rows to queued cleanups:
      // those reservations are excluded from the next batch. A still-failing
      // provider must not retry the same head forever, and shutdown must leave
      // the rest recorded. Loop here, at the entry that owns the retry, rather than
      // leaving the remainder for "the next sweep", which can be days away.
      for (;;) {
        const { cleared, reserved } = await sync.drainPendingRowDeletes(store);
        if ((cleared === 0 && reserved === 0) || shutdownBegan()) return;
        if (ChromaSyncState.getPendingRowDeletes().length === 0) return;
      }
    };

    let drain: Promise<void>;
    drain = runOnChromaRowCleanupLane(pass)
      // A failed pass keeps every record and never rejects: the recovery call
      // is fire-and-forget, so an unhandled rejection would crash the worker.
      .catch((error: unknown) => {
        logger.warn('CHROMA_SYNC', 'Post-delete cleanup retry pass failed; the records stay for the next attempt',
          {}, error instanceof Error ? error : new Error(String(error)));
      })
      .finally(() => {
        if (ChromaSync.pendingDeleteDrain === drain) {
          ChromaSync.pendingDeleteDrain = null;
        }
      });
    ChromaSync.pendingDeleteDrain = drain;
    return drain;
  }

  static getLastCollectionDrop(): ChromaCollectionDrop | null {
    return ChromaSync.lastCollectionDrop;
  }

  public async ensureCollectionExists(): Promise<void> {
    if (this.collectionEnsuredGeneration === ChromaSync.collectionGeneration) {
      return;
    }

    if (!this.collectionCreation) {
      this.collectionCreation = this.createCollection().finally(() => {
        this.collectionCreation = null;
      });
    }
    await this.collectionCreation;
  }

  private async createCollection(): Promise<void> {
    const chromaMcp = ChromaMcpManager.getInstance();
    await this.resetRestoredCollection();
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const embeddingFunction =
      settings.MEMINDEX_CHROMA_EMBEDDING_FUNCTION || 'default';
    if (!CHROMA_MCP_EMBEDDING_FUNCTIONS.has(embeddingFunction)) {
      throw new Error(
        `MEMINDEX_CHROMA_EMBEDDING_FUNCTION="${embeddingFunction}" is not an embedding function chroma-mcp supports ` +
        `(${[...CHROMA_MCP_EMBEDDING_FUNCTIONS].join(', ')})`
      );
    }
    try {
      await chromaMcp.callTool('chroma_create_collection', {
        collection_name: this.collectionName,
        embedding_function_name: embeddingFunction
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('already exists')) {
        throw error;
      }
    }

    this.collectionEnsuredGeneration = ChromaSync.collectionGeneration;

    logger.debug('CHROMA_SYNC', 'Collection ready', {
      collection: this.collectionName
    });
  }

  private async resetRestoredCollection(): Promise<void> {
    const marker = join(resolveDataDir(), CHROMA_RESTORE_MARKER);
    if (!existsSync(marker)) return;
    if (!ChromaSync.restoreReset) {
      ChromaSync.restoreReset = (async () => {
        try {
          await ChromaMcpManager.getInstance().callTool('chroma_delete_collection', {
            collection_name: this.collectionName,
          });
        } catch (error) {
          if (error instanceof ChromaUnavailableError) throw error;
          const message = error instanceof Error ? error.message : String(error);
          if (!/collection .*(does not exist|doesn't exist|not found)|does not exist|doesn't exist/i.test(message)) throw error;
        }
        // An existing, empty checkpoint suppresses bootstrap from old IDs.
        // Keep the marker on any failure so the next attempt retries the reset.
        ChromaSyncState.resetForRestore();
        unlinkSync(marker);
        ChromaSync.collectionGeneration++;
      })().finally(() => { ChromaSync.restoreReset = null; });
    }
    await ChromaSync.restoreReset;
  }

  private static isCorruptSegmentError(error: unknown): boolean {
    if (error instanceof ChromaUnavailableError) {
      return false;
    }
    const message = error instanceof Error ? error.message : String(error);
    return message.includes(CORRUPT_SEGMENT_ERROR_SIGNATURE);
  }

  private async handleCorruptSegmentFailure(batch: ChromaDocument[], error: unknown): Promise<void> {
    const cause = error instanceof Error ? error : new Error(String(error));
    const failedBatches = ChromaSync.corruptSegmentBatches.get(this.collectionName) ?? new Set<string>();
    failedBatches.add(batch[0]?.id ?? '');
    ChromaSync.corruptSegmentBatches.set(this.collectionName, failedBatches);

    if (failedBatches.size < CORRUPT_SEGMENT_CONFIRMING_BATCHES) {
      logger.warn('CHROMA_SYNC', 'HNSW segment failed to apply its log; the collection is dropped if another batch fails the same way', {
        collection: this.collectionName
      });
      return;
    }
    if (ChromaSync.droppedCollections.has(this.collectionName)) {
      logger.error('CHROMA_SYNC', 'Collection still has a corrupt HNSW segment after this process dropped it (or tried to); not dropping it again in this process', {
        collection: this.collectionName
      }, cause);
      return;
    }

    let drop = ChromaSync.collectionDrops.get(this.collectionName);
    if (!drop) {
      drop = this.dropCorruptCollection(cause).finally(() => {
        ChromaSync.collectionDrops.delete(this.collectionName);
      });
      ChromaSync.collectionDrops.set(this.collectionName, drop);
    }
    await drop;
    throw new ChromaCorruptCollectionError(
      `Corrupt collection ${this.collectionName} dropped; rebuilding it from SQLite`,
      cause
    );
  }

  private async dropCorruptCollection(cause: Error): Promise<void> {
    const chromaMcp = ChromaMcpManager.getInstance();
    let documentCount: number | null = null;
    try {
      const count = await chromaMcp.callTool('chroma_get_collection_count', {
        collection_name: this.collectionName
      });
      documentCount = typeof count === 'number' ? count : null;
    } catch (error) {
      logger.debug('CHROMA_SYNC', 'Could not count the corrupt collection before dropping it', {
        collection: this.collectionName,
        error: error instanceof Error ? error.message : String(error)
      });
    }
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    logger.error('CHROMA_SYNC', 'Chroma collection has a corrupt HNSW segment; dropping it and rebuilding from SQLite', {
      collection: this.collectionName,
      documentCount,
      chromaMode: settings.MEMINDEX_CHROMA_MODE || 'local',
      chromaDataDir: settings.MEMINDEX_CHROMA_MODE === 'remote' ? undefined : paths.chroma()
    }, cause);

    ChromaSyncState.markAllForRebuild();
    try {
      // A delete that fails, or whose outcome stays unknown, counts as a failed
      // attempt against MAX_FAILED_DROP_ATTEMPTS below, and the restarted
      // sweep retries the drop on the next corrupt batch.
      await this.deleteCollection(chromaMcp);

      ChromaSync.droppedCollections.add(this.collectionName);
      ChromaSync.corruptSegmentBatches.delete(this.collectionName);
      ChromaSync.lastCollectionDrop = {
        collection: this.collectionName,
        droppedAt: new Date().toISOString(),
        documentCount,
        error: cause.message
      };
    } catch (error) {
      const failedAttempts = (ChromaSync.failedDropAttempts.get(this.collectionName) ?? 0) + 1;
      ChromaSync.failedDropAttempts.set(this.collectionName, failedAttempts);
      if (failedAttempts >= ChromaSync.MAX_FAILED_DROP_ATTEMPTS) {
        ChromaSync.droppedCollections.add(this.collectionName);
      }
      throw error;
    } finally {
      ChromaSync.collectionGeneration += 1;
      this.startRebuildSweep();
    }
  }

  /**
   * Delete this collection. Resolves only when the delete landed: a lost reply
   * or a deadline leaves its outcome unknown, and the manager never replays a
   * delete, so one listing decides. Gone means the delete landed; still
   * listed, or no usable listing, rethrows.
   */
  private async deleteCollection(chromaMcp: ChromaMcpManager): Promise<void> {
    try {
      await chromaMcp.callTool('chroma_delete_collection', {
        collection_name: this.collectionName
      });
    } catch (error) {
      if (!(error instanceof ChromaDeleteOutcomeUnknownError)) throw error;
      if (await this.isCollectionListed(chromaMcp)) throw error;
    }
  }

  /**
   * One complete, unpaginated listing: after a delete whose outcome is
   * unknown, or before a fact-mode rebuild. Throws when no usable listing
   * comes back, so neither caller acts on a guess.
   */
  private async isCollectionListed(chromaMcp: ChromaMcpManager): Promise<boolean> {
    let names: unknown;
    try {
      names = await chromaMcp.callTool('chroma_list_collections', {});
    } catch (error) {
      throw new ChromaUnavailableError(
        'Could not list Chroma collections',
        error instanceof Error ? error : undefined
      );
    }
    if (!Array.isArray(names) || !names.every((name: unknown) => typeof name === 'string')) {
      throw new ChromaUnavailableError(
        'Could not list Chroma collections: unexpected chroma_list_collections reply'
      );
    }
    return names.includes(this.collectionName);
  }

  private startRebuildSweep(): void {
    if (ChromaSync.backfillInProgress) {
      return;
    }
    if (!ChromaSync.backfillStore) {
      logger.warn('CHROMA_SYNC', 'Collection dropped; it is rebuilt on the next worker start', {
        collection: this.collectionName
      });
      return;
    }
    void ChromaSync.backfillAllProjects(ChromaSync.backfillStore).catch((error) => {
      logger.error('CHROMA_SYNC', 'Rebuild after dropping a corrupt collection failed; the next worker start retries it', {
        collection: this.collectionName
      }, error instanceof Error ? error : new Error(String(error)));
    });
  }

  private resolveFactMode(): ChromaFactMode {
    const applied = ChromaSyncState.getAppliedFactMode();
    if (applied !== null) return applied;
    return (this.fallbackFactMode ??= readConfiguredFactMode());
  }

  private static async acquireLiveObservationWriteFence(): Promise<() => void> {
    while (ChromaSync.factModeTransition) {
      await ChromaSync.factModeTransition;
    }
    ChromaSync.activeLiveObservationWrites += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      ChromaSync.activeLiveObservationWrites -= 1;
      if (ChromaSync.activeLiveObservationWrites === 0) {
        const waiters = ChromaSync.liveWriteIdleWaiters.splice(0);
        for (const resolve of waiters) resolve();
      }
    };
  }

  private static async waitForLiveObservationWritesToDrain(): Promise<void> {
    while (ChromaSync.activeLiveObservationWrites > 0) {
      await new Promise<void>(resolve => ChromaSync.liveWriteIdleWaiters.push(resolve));
    }
  }

  private formatObservationDocs(obs: StoredObservation): ChromaDocument[] {
    const documents: ChromaDocument[] = [];

    const facts = parseStringListField(obs.facts, 'facts', obs.id);
    const factMode = this.resolveFactMode();
    const concepts = parseStringListField(obs.concepts, 'concepts', obs.id);
    const filesHelper = loadFilesHelper();
    const files_read = filesHelper.parseFileList(obs.files_read);
    const files_modified = filesHelper.parseFileList(obs.files_modified);

    const baseMetadata: Record<string, string | number | null> = {
      sqlite_id: obs.id,
      doc_type: 'observation',
      memory_session_id: obs.memory_session_id,
      project: obs.project,
      merged_into_project: obs.merged_into_project ?? null,
      platform_source: obs.platform_source
        ? normalizePlatformSource(obs.platform_source)
        : normalizePlatformSource(undefined),
      created_at_epoch: obs.created_at_epoch,
      type: obs.type || 'discovery',
      title: obs.title || 'Untitled'
    };

    if (obs.subtitle) {
      baseMetadata.subtitle = obs.subtitle;
    }
    if (concepts.length > 0) {
      baseMetadata.concepts = concepts.join(',');
    }
    if (files_read.length > 0) {
      baseMetadata.files_read = files_read.join(',');
    }
    if (files_modified.length > 0) {
      baseMetadata.files_modified = files_modified.join(',');
    }

    if (obs.narrative) {
      documents.push({
        id: `obs_${obs.id}_narrative`,
        document: obs.narrative,
        metadata: { ...baseMetadata, field_type: 'narrative' }
      });
    }

    if (obs.text) {
      documents.push({
        id: `obs_${obs.id}_text`,
        document: obs.text,
        metadata: { ...baseMetadata, field_type: 'text' }
      });
    }

    if (facts.length > 0 && factMode === 'joined') {
      documents.push({
        id: `obs_${obs.id}_facts`,
        document: facts.join('\n'),
        metadata: { ...baseMetadata, field_type: 'fact', fact_count: facts.length }
      });
    } else if (factMode === 'separate') {
      facts.forEach((fact: string, index: number) => {
        documents.push({
          id: `obs_${obs.id}_fact_${index}`,
          document: fact,
          metadata: { ...baseMetadata, field_type: 'fact', fact_index: index }
        });
      });
    }

    if (documents.length === 0) {
      const titleText = observationTitleText(obs);
      if (titleText) {
        documents.push({
          id: `obs_${obs.id}_title`,
          document: titleText,
          metadata: { ...baseMetadata, field_type: 'title' }
        });
      }
    }

    return documents;
  }

  private formatSummaryDocs(summary: StoredSummary): ChromaDocument[] {
    const documents: ChromaDocument[] = [];

    const baseMetadata: Record<string, string | number | null> = {
      sqlite_id: summary.id,
      doc_type: 'session_summary',
      memory_session_id: summary.memory_session_id,
      project: summary.project,
      merged_into_project: summary.merged_into_project ?? null,
      platform_source: summary.platform_source
        ? normalizePlatformSource(summary.platform_source)
        : normalizePlatformSource(undefined),
      created_at_epoch: summary.created_at_epoch,
      prompt_number: summary.prompt_number || 0
    };

    if (summary.request) {
      documents.push({
        id: `summary_${summary.id}_request`,
        document: summary.request,
        metadata: { ...baseMetadata, field_type: 'request' }
      });
    }

    if (summary.investigated) {
      documents.push({
        id: `summary_${summary.id}_investigated`,
        document: summary.investigated,
        metadata: { ...baseMetadata, field_type: 'investigated' }
      });
    }

    if (summary.learned) {
      documents.push({
        id: `summary_${summary.id}_learned`,
        document: summary.learned,
        metadata: { ...baseMetadata, field_type: 'learned' }
      });
    }

    if (summary.completed) {
      documents.push({
        id: `summary_${summary.id}_completed`,
        document: summary.completed,
        metadata: { ...baseMetadata, field_type: 'completed' }
      });
    }

    if (summary.next_steps) {
      documents.push({
        id: `summary_${summary.id}_next_steps`,
        document: summary.next_steps,
        metadata: { ...baseMetadata, field_type: 'next_steps' }
      });
    }

    if (summary.notes) {
      documents.push({
        id: `summary_${summary.id}_notes`,
        document: summary.notes,
        metadata: { ...baseMetadata, field_type: 'notes' }
      });
    }

    return documents;
  }

  public async addDocuments(documents: ChromaDocument[]): Promise<number> {
    if (documents.length === 0) {
      return 0;
    }

    let nulSanitizedDocuments = 0;
    const safeDocuments = documents.map(document => {
      if (!document.document.includes('\0')) return document;
      nulSanitizedDocuments += 1;
      return {
        ...document,
        document: document.document.replaceAll('\0', '�'),
      };
    });
    if (nulSanitizedDocuments > 0) {
      logger.warn('CHROMA_SYNC', 'Sanitized NUL bytes before Chroma FTS indexing', {
        collection: this.collectionName,
        documents: nulSanitizedDocuments,
      });
    }

    try {
      await this.ensureCollectionExists();
    } catch (error) {
      if (error instanceof ChromaUnavailableError) {
        if (!(error instanceof ChromaQueueFullError)) {
          logger.warn('CHROMA_SYNC', 'Chroma unavailable before write; leaving documents unsynced', {
            collection: this.collectionName,
            requested: documents.length,
            error: error.message
          });
        }
        return 0;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('CHROMA_SYNC', 'Unexpected error ensuring collection before write', {
        collection: this.collectionName,
        requested: documents.length
      }, err);
      throw error;
    }

    const chromaMcp = ChromaMcpManager.getInstance();

    let written = 0;
    for (let i = 0; i < safeDocuments.length; i += this.BATCH_SIZE) {
      const batch = safeDocuments.slice(i, i + this.BATCH_SIZE);

      const cleanFor = (docs: ChromaDocument[]) => docs.map(d =>
        Object.fromEntries(
          Object.entries(d.metadata).filter(([_, v]) => v !== null && v !== undefined && v !== '')
        )
      );

      // Reconcile without delete+add. Document IDs are deterministic
      // (e.g. obs_<sqlite_id>_narrative), so every resync, backfill, retry, or
      // interruption collides on the same IDs. HNSW deletions are soft-deletes:
      // a delete+add cycle leaves the old graph nodes in link_lists.bin while
      // appending new ones, so the on-disk index grows without bound and can
      // exhaust disk/RAM.
      //
      // chroma_add_documents rejects the WHOLE batch when any single ID already
      // exists, so a mixed batch may contain both colliding IDs and
      // genuinely-new IDs. chroma_update_documents silently ignores IDs that are
      // not already present, so a blanket update would overwrite the duplicates
      // but never insert the new docs — while still advancing the watermark
      // past them (data loss). So split the batch: update the existing IDs in
      // place, add only the new ones, and count each part only if it actually
      // succeeds.
      //
      // Updating a document makes Chroma embed it again, which is the whole cost
      // of a write. A rebuild that restarts after an interruption replays rows
      // that are already indexed with the same text, so only re-send the text
      // when it changed and refresh the metadata alone otherwise.
      const reconcile = async (
        docs: ChromaDocument[],
        existing: { ids?: string[]; documents?: (string | null)[] },
        retryMissingOnConflict = true
      ): Promise<void> => {
        const batchIds = new Set(docs.map(d => d.id));
        const storedText = new Map<string, string | null>();
        (existing?.ids ?? []).forEach((id, index) => {
          if (batchIds.has(id)) storedText.set(id, existing?.documents?.[index] ?? null);
        });

        const toUpdate = docs.filter(d => storedText.has(d.id) && storedText.get(d.id) !== d.document);
        const unchanged = docs.filter(d => storedText.has(d.id) && storedText.get(d.id) === d.document);
        const toAdd = docs.filter(d => !storedText.has(d.id));

        if (toUpdate.length > 0) {
          await chromaMcp.callTool('chroma_update_documents', {
            collection_name: this.collectionName,
            ids: toUpdate.map(d => d.id),
            documents: toUpdate.map(d => d.document),
            metadatas: cleanFor(toUpdate)
          });
          written += toUpdate.length;
        }

        if (unchanged.length > 0) {
          await chromaMcp.callTool('chroma_update_documents', {
            collection_name: this.collectionName,
            ids: unchanged.map(d => d.id),
            metadatas: cleanFor(unchanged)
          });
          written += unchanged.length;
        }

        if (toAdd.length > 0) {
          try {
            await chromaMcp.callTool('chroma_add_documents', {
              collection_name: this.collectionName,
              ids: toAdd.map(d => d.id),
              documents: toAdd.map(d => d.document),
              metadatas: cleanFor(toAdd)
            });
            written += toAdd.length;
          } catch (error) {
            // A concurrent writer can insert an ID between our lookup and the
            // add. Reconcile only the missing subset so the existing IDs we
            // already updated are not written or counted twice.
            const message = error instanceof Error ? error.message : String(error);
            if (!retryMissingOnConflict || !message.includes('already exist')) throw error;
            const latest = await chromaMcp.callTool('chroma_get_documents', {
              collection_name: this.collectionName,
              ids: toAdd.map(d => d.id),
              include: ['documents']
            }) as { ids?: string[]; documents?: (string | null)[] };
            await reconcile(toAdd, latest, false);
          }
        }

        logger.info('CHROMA_SYNC', 'Batch reconciled via in-place update + add', {
          collection: this.collectionName,
          batchStart: i,
          batchSize: docs.length,
          updated: toUpdate.length,
          metadataOnly: unchanged.length,
          added: toAdd.length
        });
      };

      // Look up the batch IDs before adding. chroma_add_documents detects
      // duplicates by loading every ID in the collection, so replaying rows
      // that a rebuild already wrote would cost a full-collection scan per
      // batch. A get by IDs is a direct lookup; it also lets unchanged replayed
      // rows refresh metadata without re-sending their text.
      let existingBeforeAdd: { ids?: string[]; documents?: (string | null)[] } | null = null;
      try {
        existingBeforeAdd = await chromaMcp.callTool('chroma_get_documents', {
          collection_name: this.collectionName,
          ids: batch.map(d => d.id),
          include: ['documents']
        }) as { ids?: string[]; documents?: (string | null)[] };
      } catch {
        // Preserve the add-first path when the lookup itself is unavailable; a
        // real duplicate conflict still reconciles after the add fails.
        existingBeforeAdd = null;
      }

      if (existingBeforeAdd && (existingBeforeAdd.ids?.length ?? 0) > 0) {
        try {
          await reconcile(batch, existingBeforeAdd);
          // A write that lands proves the segment is not stuck.
          ChromaSync.corruptSegmentBatches.delete(this.collectionName);
        } catch (error) {
          if (ChromaSync.isCorruptSegmentError(error)) {
            await this.handleCorruptSegmentFailure(batch, error);
          }
          logger.error('CHROMA_SYNC', 'Batch reconcile (update+add) failed — watermark will not advance for this batch', {
            collection: this.collectionName,
            batchStart: i,
            batchSize: batch.length
          }, error as Error);
        }
        continue;
      }

      try {
        await chromaMcp.callTool('chroma_add_documents', {
          collection_name: this.collectionName,
          ids: batch.map(d => d.id),
          documents: batch.map(d => d.document),
          metadatas: cleanFor(batch)
        });
        written += batch.length;
        // A write that lands proves the segment is not stuck.
        ChromaSync.corruptSegmentBatches.delete(this.collectionName);
      } catch (error) {
        if (error instanceof ChromaUnavailableError) {
          if (!(error instanceof ChromaQueueFullError)) {
            logger.warn('CHROMA_SYNC', 'Search by meaning is not available yet; leaving documents unsynced for a later pass', {
              collection: this.collectionName,
              requested: documents.length,
              error: error.message
            });
          }
          return written;
        }
        const errMsg = error instanceof Error ? error.message : String(error);
        if (errMsg.includes('already exist')) {
          try {
            const existing = await chromaMcp.callTool('chroma_get_documents', {
              collection_name: this.collectionName,
              ids: batch.map(d => d.id),
              include: ['documents']
            }) as { ids?: string[]; documents?: (string | null)[] };
            await reconcile(batch, existing);
            ChromaSync.corruptSegmentBatches.delete(this.collectionName);
          } catch (reconcileError) {
            if (ChromaSync.isCorruptSegmentError(reconcileError)) {
              await this.handleCorruptSegmentFailure(batch, reconcileError);
            }
            logger.error('CHROMA_SYNC', 'Batch reconcile (update+add) failed — watermark will not advance for this batch', {
              collection: this.collectionName,
              batchStart: i,
              batchSize: batch.length
            }, reconcileError as Error);
          }
        } else {
          if (ChromaSync.isCorruptSegmentError(error)) {
            await this.handleCorruptSegmentFailure(batch, error);
          }
          logger.error('CHROMA_SYNC', 'Batch add failed — watermark will not advance for this batch, continuing with remaining batches', {
            collection: this.collectionName,
            batchStart: i,
            batchSize: batch.length
          }, error as Error);
        }
      }
    }

    logger.debug('CHROMA_SYNC', 'Documents added', {
      collection: this.collectionName,
      requested: documents.length,
      written
    });
    return written;
  }

  /**
   * Look up the deterministic fragment ids of one content row that belong to
   * `docType`. Query by sqlite_id alone: chromadb 1.5.9 evaluates an $and
   * member over every document matching it before the selective condition
   * narrows anything, so a doc_type prefix scanned ~1.2M observation docs per
   * lookup and blew the chroma-mcp 60s timeout on a cold page cache (#4682).
   * doc_type still matters — observation and session_summary ids overlap —
   * so it is filtered client-side here.
   */
  private async lookupRowFragmentIds(docType: string, sqliteId: number): Promise<string[]> {
    await this.ensureCollectionExists();
    const manager = ChromaMcpManager.getInstance();
    const existing = await manager.callTool('chroma_get_documents', {
      collection_name: this.collectionName,
      where: { sqlite_id: sqliteId },
      include: ['metadatas'],
    });
    const response = (existing && typeof existing === 'object' ? existing : {}) as { ids?: unknown; metadatas?: unknown };
    const ids = response.ids;
    const metadatas = response.metadatas;
    if (!Array.isArray(ids)
      || !ids.every(id => typeof id === 'string' && id.length > 0)
      || (ids.length > 0 && (!Array.isArray(metadatas) || metadatas.length !== ids.length))) {
      throw new Error('Chroma fragment lookup did not return a valid document ID list with metadatas');
    }
    return (ids as string[]).filter((id, k) =>
      (metadatas as Array<Record<string, unknown> | null>)[k]?.doc_type === docType);
  }

  /** Remove only disappeared fragments; surviving deterministic IDs update in place. */
  private async removeObsoleteFragments(docType: string, sqliteId: number, documents: ChromaDocument[]): Promise<void> {
    const currentIds = new Set(documents.map(doc => doc.id));
    const obsolete = (await this.lookupRowFragmentIds(docType, sqliteId))
      .filter(id => !currentIds.has(id));
    const manager = ChromaMcpManager.getInstance();
    for (let i = 0; i < obsolete.length; i += this.BATCH_SIZE) {
      await manager.callTool('chroma_delete_documents', { collection_name: this.collectionName, ids: obsolete.slice(i, i + this.BATCH_SIZE) });
    }
  }

  async deleteDocuments(docType: 'observation' | 'summary' | 'user_prompt', sqliteId: number): Promise<void> {
    const kind = docType === 'observation' ? 'observations' : docType === 'summary' ? 'summaries' : 'prompts';
    const release = await this.acquireRowWriter(kind, sqliteId);
    try {
      await this.removeObsoleteFragments(docType === 'summary' ? 'session_summary' : docType, sqliteId, []);
    } finally {
      release();
    }
  }

  /**
   * Delete every remaining fragment of one content row. The delete routes call
   * this after the SQLite row is committed gone; without it the row's documents
   * stay in the index forever (#4805) — backfill walks SQLite rows and never
   * reconciles toward Chroma, so nothing else reclaims them.
   * Returns the number of fragments removed.
   */
  public async deleteRowDocuments(docType: string, sqliteId: number): Promise<number> {
    // Queue on the same per-row writer turn live writes and backfill use: a
    // batch still being written when the delete committed must land before the
    // lookup below, or it would finish after these deletions and orphan its
    // fragments again even though every Chroma call here succeeded (Greptile
    // P1 on PR #4813). Holding the turn through deletion also makes a write
    // that races the delete wait instead of interleaving with it.
    const release = await this.acquireRowWriter(DOC_TYPE_ROW_KIND[docType] ?? docType, sqliteId);
    try {
      const doomed = await this.lookupRowFragmentIds(docType, sqliteId);
      const manager = ChromaMcpManager.getInstance();
      for (let i = 0; i < doomed.length; i += this.BATCH_SIZE) {
        await manager.callTool('chroma_delete_documents', { collection_name: this.collectionName, ids: doomed.slice(i, i + this.BATCH_SIZE) });
      }
      return doomed.length;
    } finally {
      release();
    }
  }

  private async drainPendingRowDeletes(store: SessionStore): Promise<{ cleared: number; reserved: number }> {
    const pending = ChromaSyncState.getPendingRowDeletes()
      .filter(row => !isQueuedChromaRowDelete(row));
    if (pending.length === 0) return { cleared: 0, reserved: 0 };
    const batch = pending.slice(0, MAX_PENDING_ROW_DELETE_RETRIES_PER_PASS);
    if (batch.length < pending.length) {
      logger.info('CHROMA_SYNC', 'Post-delete cleanup retry pass bounded; the rest continues in the next batch', {
        retrying: batch.length,
        remaining: pending.length - batch.length
      });
    }

    const finished: PendingRowDelete[] = [];
    let removedDocuments = 0;
    for (const row of batch) {
      // A delete route can reserve another row while the previous I/O awaits.
      if (isQueuedChromaRowDelete(row)) continue;
      if (shutdownBegan()) {
        logger.info('CHROMA_SYNC', 'Post-delete cleanup retry stopped: worker shutdown began', {
          remaining: pending.length - finished.length
        });
        break;
      }
      try {
        const table = DOC_TYPE_TABLE[row.docType];
        const rowIsBack = table
          ? store.db.prepare(`SELECT 1 AS found FROM ${table} WHERE id = ? LIMIT 1`).get(row.sqliteId) != null
          : false;
        if (rowIsBack) {
          // A restore or re-import reused the id, so its own sync owns these
          // documents now: the stale delete must not remove them.
          logger.info('CHROMA_SYNC', 'Dropped a post-delete cleanup whose row exists again', {
            doc_type: row.docType,
            sqlite_id: row.sqliteId
          });
          finished.push(row);
          continue;
        }
        removedDocuments += await this.deleteRowDocuments(row.docType, row.sqliteId);
        finished.push(row);
      } catch (error: unknown) {
        logger.warn('CHROMA_SYNC', 'Post-delete Chroma cleanup retry failed; keeping it for the next backfill', {
          doc_type: row.docType,
          sqlite_id: row.sqliteId
        }, error instanceof Error ? error : new Error(String(error)));
      }
    }

    // New cleanup reservations can arrive while this pass awaits I/O. They
    // run after it on the shared lane and must keep their durable checkpoint.
    const completed = finished.filter(row => !isQueuedChromaRowDelete(row));
    if (completed.length > 0) {
      ChromaSyncState.clearPendingRowDeletes(completed);
      logger.info('CHROMA_SYNC', 'Post-delete Chroma cleanup retry finished', {
        cleared: completed.length,
        removedDocuments,
        remaining: ChromaSyncState.getPendingRowDeletes().length
      });
    }
    // Rows reserved during I/O also make progress: the next batch excludes
    // them and can reach unreserved rows beyond this one. Only failure (or
    // shutdown) without either kind of progress should stop the drain.
    return { cleared: completed.length, reserved: batch.filter(isQueuedChromaRowDelete).length };
  }

  async syncObservation(
    observationId: number,
    memorySessionId: string,
    project: string,
    obs: ParsedObservation & { text?: string | null; merged_into_project?: string | null },
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    replaceExisting = false,
    loadCurrent?: () => CurrentRow<StoredObservation> | undefined
  ): Promise<void> {
    const stored: StoredObservation = {
      id: observationId,
      memory_session_id: memorySessionId,
      project: project,
      merged_into_project: obs.merged_into_project ?? null,
      platform_source: platformSource ? normalizePlatformSource(platformSource) : normalizePlatformSource(undefined),
      text: obs.text ?? null,
      type: obs.type,
      title: obs.title,
      subtitle: obs.subtitle,
      facts: JSON.stringify(obs.facts),
      narrative: obs.narrative,
      concepts: JSON.stringify(obs.concepts),
      files_read: JSON.stringify(obs.files_read),
      files_modified: JSON.stringify(obs.files_modified),
      prompt_number: promptNumber,
      created_at_epoch: createdAtEpoch
    };

    const releaseFence = await ChromaSync.acquireLiveObservationWriteFence();
    try {
      const release = await this.acquireRowWriter('observations', observationId);
      try {
        const loaded = loadCurrent?.();
        if (loadCurrent && !loaded) return;
        const current = loaded?.row ?? stored;
        replaceExisting ||= loaded?.replaceExisting ?? false;
        project = current.project;
        const documents = this.formatObservationDocs(current);

        logger.info('CHROMA_SYNC', 'Syncing observation', {
          observationId,
          documentCount: documents.length,
          project
        });

        if (replaceExisting) ChromaSyncState.markFragmentReconciliation(project, 'observations', observationId);
        if (ChromaSyncState.needsFragmentReconciliation(project, 'observations', observationId)) {
          await this.removeObsoleteFragments('observation', observationId, documents);
          ChromaSyncState.clearFragmentReconciliation(project, 'observations', observationId);
        }
        const written = await this.addDocuments(documents);
        if (written === documents.length) {
          ChromaSyncState.clearPending(project, 'observations', [observationId]);
          ChromaSyncState.bump(project, 'observations', observationId);
        } else {
          ChromaSyncState.markDeferred(project, 'observations', observationId);
          // addDocuments already logged why.
          logger.debug('CHROMA_SYNC', 'Observation watermark bump skipped — partial write, row marked pending', {
            observationId,
            project,
            requested: documents.length,
            written
          });
        }
      } finally {
        release();
      }
    } finally {
      releaseFence();
    }
  }

  async syncSummary(
    summaryId: number,
    memorySessionId: string,
    project: string,
    summary: ParsedSummary & { merged_into_project?: string | null },
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    replaceExisting = false,
    loadCurrent?: () => CurrentRow<StoredSummary> | undefined
  ): Promise<void> {
    const stored: StoredSummary = {
      id: summaryId,
      memory_session_id: memorySessionId,
      project: project,
      merged_into_project: summary.merged_into_project ?? null,
      platform_source: platformSource ? normalizePlatformSource(platformSource) : normalizePlatformSource(undefined),
      request: summary.request,
      investigated: summary.investigated,
      learned: summary.learned,
      completed: summary.completed,
      next_steps: summary.next_steps,
      notes: summary.notes,
      prompt_number: promptNumber,
      created_at_epoch: createdAtEpoch
    };

    const release = await this.acquireRowWriter('summaries', summaryId);
    try {
      const loaded = loadCurrent?.();
      if (loadCurrent && !loaded) return;
      const current = loaded?.row ?? stored;
      replaceExisting ||= loaded?.replaceExisting ?? false;
      project = current.project;
      const documents = this.formatSummaryDocs(current);

      logger.info('CHROMA_SYNC', 'Syncing summary', {
        summaryId,
        documentCount: documents.length,
        project
      });

      if (replaceExisting) ChromaSyncState.markFragmentReconciliation(project, 'summaries', summaryId);
      if (ChromaSyncState.needsFragmentReconciliation(project, 'summaries', summaryId)) {
        await this.removeObsoleteFragments('session_summary', summaryId, documents);
        ChromaSyncState.clearFragmentReconciliation(project, 'summaries', summaryId);
      }
      const written = await this.addDocuments(documents);
      if (written === documents.length) {
        ChromaSyncState.clearPending(project, 'summaries', [summaryId]);
        ChromaSyncState.bump(project, 'summaries', summaryId);
      } else {
        ChromaSyncState.markDeferred(project, 'summaries', summaryId);
        logger.debug('CHROMA_SYNC', 'Summary watermark bump skipped — partial write, row marked pending', {
          summaryId,
          project,
          requested: documents.length,
          written
        });
      }
    } finally {
      release();
    }
  }

  private formatUserPromptDoc(prompt: StoredUserPrompt): ChromaDocument {
    return {
      id: `prompt_${prompt.id}`,
      document: prompt.prompt_text,
      metadata: {
        sqlite_id: prompt.id,
        doc_type: 'user_prompt',
        memory_session_id: prompt.memory_session_id,
        project: prompt.project,
        platform_source: prompt.platform_source,
        created_at_epoch: prompt.created_at_epoch,
        prompt_number: prompt.prompt_number
      }
    };
  }

  async syncUserPrompt(
    promptId: number,
    memorySessionId: string,
    project: string,
    promptText: string,
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    loadCurrent?: () => StoredUserPrompt | undefined
  ): Promise<void> {
    const stored: StoredUserPrompt = {
      id: promptId,
      content_session_id: '',
      prompt_number: promptNumber,
      prompt_text: promptText,
      created_at_epoch: createdAtEpoch,
      memory_session_id: memorySessionId,
      project: project,
      platform_source: normalizePlatformSource(platformSource)
    };

    const release = await this.acquireRowWriter('prompts', promptId);
    try {
      const current = loadCurrent ? loadCurrent() : stored;
      if (!current) return;
      project = current.project;
      const document = this.formatUserPromptDoc(current);

      logger.info('CHROMA_SYNC', 'Syncing user prompt', {
        promptId,
        project
      });

      // Keep older indexed prompts retryable even if collection setup throws.
      ChromaSyncState.markDeferred(project, 'prompts', promptId);
      const written = await this.addDocuments([document]);
      if (written === 1) {
        ChromaSyncState.clearPending(project, 'prompts', [promptId]);
        ChromaSyncState.bump(project, 'prompts', promptId);
      } else {
        ChromaSyncState.markDeferred(project, 'prompts', promptId);
        logger.debug('CHROMA_SYNC', 'Prompt watermark bump skipped — write failed, row marked pending', {
          promptId,
          project,
          written
        });
      }
    } finally {
      release();
    }
  }

  private mergeRowsById<T extends { id: number }>(rows: T[], pendingRows: T[]): T[] {
    const merged = new Map<number, T>();
    for (const row of rows) {
      merged.set(row.id, row);
    }
    for (const row of pendingRows) {
      merged.set(row.id, row);
    }
    return [...merged.values()].sort((a, b) => a.id - b.id);
  }

  private summarizeBootstrapPending(
    sourceIds: number[],
    existingIds: Set<number>
  ): { watermark: number; pending: number[] } {
    let watermark = 0;
    for (const id of existingIds) {
      if (id > watermark) watermark = id;
    }
    return {
      watermark,
      // Every unindexed row is pending, including rows above the watermark:
      // bootstrap snapshots every project up front while each backfill runs
      // much later, so a live bump() in between would advance the watermark
      // past them and hide them from the `id > watermark` scan (#4818). A
      // live bump() only removes the id it actually wrote from pending.
      pending: sourceIds.filter(id => !existingIds.has(id)),
    };
  }

  private async getExistingChromaIds(project: string): Promise<{
    observations: Set<number>;
    summaries: Set<number>;
    prompts: Set<number>;
    documents: Set<string>;
  }> {
    await this.ensureCollectionExists();

    const chromaMcp = ChromaMcpManager.getInstance();

    const observationIds = new Set<number>();
    const summaryIds = new Set<number>();
    const promptIds = new Set<number>();
    const documentIds = new Set<string>();

    let offset = 0;
    const limit = 1000; 

    logger.info('CHROMA_SYNC', 'Fetching existing Chroma document IDs...', { project });

    while (true) {
      const result = await chromaMcp.callTool('chroma_get_documents', {
        collection_name: this.collectionName,
        limit: limit,
        offset: offset,
        where: { project },
        include: ['metadatas']
      }) as any;

      for (const id of result?.ids ?? []) documentIds.add(id);
      const metadatas = result?.metadatas || [];

      if (metadatas.length === 0) {
        break; 
      }

      for (const meta of metadatas) {
        if (meta && meta.sqlite_id) {
          const sqliteId = meta.sqlite_id as number;
          if (meta.doc_type === 'observation') {
            observationIds.add(sqliteId);
          } else if (meta.doc_type === 'session_summary') {
            summaryIds.add(sqliteId);
          } else if (meta.doc_type === 'user_prompt') {
            promptIds.add(sqliteId);
          }
        }
      }

      offset += limit;

      logger.debug('CHROMA_SYNC', 'Fetched batch of existing IDs', {
        project,
        offset,
        batchSize: metadatas.length
      });
    }

    logger.info('CHROMA_SYNC', 'Existing IDs fetched', {
      project,
      observations: observationIds.size,
      summaries: summaryIds.size,
      prompts: promptIds.size,
      total: observationIds.size + summaryIds.size + promptIds.size
    });

    return { observations: observationIds, summaries: summaryIds, prompts: promptIds, documents: documentIds };
  }

  async bootstrapWatermarksFromChroma(project: string, store: SessionStore): Promise<void> {
    const existing = await this.getExistingChromaIds(project);
    const completeRows = <T extends { id: number }>(
      sql: string,
      existingIds: Set<number>,
      format: (row: T) => ChromaDocument[],
    ): { sourceIds: number[]; completeIds: Set<number> } => {
      const sourceIds: number[] = [];
      const completeIds = new Set<number>();
      const statement = store.db.prepare(sql);
      try {
        for (const row of streamRows(statement, project) as Iterable<T>) {
          sourceIds.push(row.id);
          if (!existingIds.has(row.id)) continue;
          if (format(row).every(document => existing.documents.has(document.id))) {
            completeIds.add(row.id);
          }
        }
      } finally {
        statement.finalize();
      }
      return { sourceIds, completeIds };
    };
    const observationRows = completeRows<StoredObservation>(
      'SELECT o.* FROM observations o WHERE o.project = ? ORDER BY o.id ASC',
      existing.observations,
      row => this.formatObservationDocs(row),
    );
    const summaryRows = completeRows<StoredSummary>(
      'SELECT * FROM session_summaries WHERE project = ? ORDER BY id ASC',
      existing.summaries,
      row => this.formatSummaryDocs(row),
    );
    const promptIds = store.db.prepare(`
      SELECT up.id
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE s.project = ?
      ORDER BY up.id ASC
    `).all(project) as Array<{ id: number }>;
    const observationBootstrap = this.summarizeBootstrapPending(observationRows.sourceIds, observationRows.completeIds);
    const summaryBootstrap = this.summarizeBootstrapPending(summaryRows.sourceIds, summaryRows.completeIds);
    const promptBootstrap = this.summarizeBootstrapPending(promptIds.map(row => row.id), existing.prompts);

    const hasSourceRows = observationRows.sourceIds.length > 0
      || summaryRows.sourceIds.length > 0
      || promptIds.length > 0;
    const hasIndexedRows = observationRows.completeIds.size > 0
      || summaryRows.completeIds.size > 0
      || existing.prompts.size > 0;
    if (hasSourceRows && !hasIndexedRows) {
      // Chroma holds none of this project's rows (a wiped or fresh collection).
      // Rebuild it from zero at its backfill turn rather than listing every
      // row pending: resetForRebuild drops whatever watermark live writes
      // bumped while the project waited in the queue (#4818).
      ChromaSyncState.replace(project, { observations: 0, summaries: 0, prompts: 0, rebuildPending: true });
      logger.info('CHROMA_SYNC', 'Bootstrapped watermarks from Chroma: no rows indexed, project will rebuild from SQLite', { project });
      return;
    }

    ChromaSyncState.replace(project, {
      observations: observationBootstrap.watermark,
      summaries: summaryBootstrap.watermark,
      prompts: promptBootstrap.watermark,
      pending: {
        observations: observationBootstrap.pending,
        summaries: summaryBootstrap.pending,
        prompts: promptBootstrap.pending,
      }
    });
    logger.info('CHROMA_SYNC', 'Bootstrapped watermarks from Chroma', {
      project,
      watermarks: ChromaSyncState.get(project)
    });
  }

  async ensureBackfilled(project: string, store: SessionStore): Promise<BackfillOutcome> {
    if (shutdownBegan()) {
      logger.info('CHROMA_SYNC', 'Backfill skipped: worker shutdown began', { project });
      return 'shutdown';
    }
    logger.info('CHROMA_SYNC', 'Starting smart backfill', { project });

    try {
      await this.ensureCollectionExists();
    } catch (error) {
      if (shutdownBegan()) {
        logger.info('CHROMA_SYNC', 'Backfill stopped: worker shutdown began', { project });
        return 'shutdown';
      }
      throw error;
    }

    const rebuilding = ChromaSyncState.isRebuildPending(project);
    if (rebuilding) {
      ChromaSyncState.resetForRebuild(project);
      logger.info('CHROMA_SYNC', 'Rebuilding project from SQLite after a corrupt collection was dropped', { project });
    }
    const watermarks = ChromaSyncState.get(project);

    try {
      const outcome = await this.runBackfillPipeline(store, project, watermarks);
      if (rebuilding && (outcome === 'completed' || outcome === 'rows_pending')) {
        ChromaSyncState.finishRebuild(project);
      }
      return outcome;
    } catch (error) {
      logger.error('CHROMA_SYNC', 'Backfill failed', { project }, error instanceof Error ? error : new Error(String(error)));
      throw new Error(`Backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      ChromaSyncState.flush();
    }
  }

  private async runBackfillPipeline(
    db: SessionStore,
    backfillProject: string,
    watermarks: ProjectWatermarks
  ): Promise<BackfillOutcome> {
    const observations = await this.backfillObservations(db, backfillProject, watermarks.observations);
    if (observations.abortReason) {
      return observations.abortReason;
    }
    const summaries = await this.backfillSummaries(db, backfillProject, watermarks.summaries);
    if (summaries.abortReason) {
      return summaries.abortReason;
    }
    const prompts = await this.backfillPrompts(db, backfillProject, watermarks.prompts);
    if (prompts.abortReason) {
      return prompts.abortReason;
    }

    const writeFailures = observations.writeFailures || summaries.writeFailures || prompts.writeFailures;

    logger.info('CHROMA_SYNC',
      writeFailures ? 'Smart backfill finished with write failures' : 'Smart backfill complete', {
      project: backfillProject,
      writeFailures,
      synced: {
        observationDocs: observations.writtenDocs,
        summaryDocs: summaries.writtenDocs,
        promptDocs: prompts.writtenDocs
      },
      emptyRows: observations.emptyRows + summaries.emptyRows + prompts.emptyRows,
      watermarks: ChromaSyncState.get(backfillProject)
    });
    return writeFailures ? 'rows_pending' : 'completed';
  }

  private async backfillInChunks<T extends { id: number }>(
    pendingRows: T[],
    loadAfter: (afterId: number) => T[],
    watermark: number,
    run: (rows: T[]) => Promise<BackfillKindResult>
  ): Promise<BackfillKindResult> {
    const total: BackfillKindResult = { writtenDocs: 0, emptyRows: 0, abortReason: null, writeFailures: false };
    const waiting = [...pendingRows].sort((a, b) => a.id - b.id);
    let cursor = watermark;
    for (;;) {
      const chunk = loadAfter(cursor);
      const lastId = chunk.length > 0 ? chunk[chunk.length - 1].id : Number.POSITIVE_INFINITY;
      const due: T[] = [];
      while (waiting.length > 0 && waiting[0].id <= lastId) due.push(waiting.shift()!);
      const rows = this.mergeRowsById(chunk, due);
      if (rows.length === 0) return total;

      const result = await run(rows);
      total.writtenDocs += result.writtenDocs;
      total.emptyRows += result.emptyRows;
      total.writeFailures ||= result.writeFailures;
      if (result.abortReason) return { ...total, abortReason: result.abortReason };
      if (chunk.length === 0) return total;
      cursor = lastId;
    }
  }

  private async backfillKind<T extends { id: number }>(
    rows: Array<{ id: number }>,
    formatDocs: (row: T) => ChromaDocument[],
    kind: 'observations' | 'summaries' | 'prompts',
    backfillProject: string,
    loadRow: (id: number) => T | undefined
  ): Promise<BackfillKindResult> {
    let processedDocs = 0;
    let writtenDocs = 0;
    let emptyRows = 0;
    let consecutiveFailures = 0;
    let hadWriteFailures = false;
    const generation = ChromaSync.collectionGeneration;
    const pauseRatio = ChromaSync.readBackfillPauseRatio();
    const collectionDropped = (): BackfillKindResult | null => {
      if (ChromaSync.collectionGeneration === generation) {
        return null;
      }
      logger.info('CHROMA_SYNC', 'Backfill stopped: the collection was dropped for a rebuild', {
        project: backfillProject,
        kind
      });
      return { writtenDocs, emptyRows, abortReason: 'collection_dropped', writeFailures: false };
    };

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const rowId = rows[rowIndex].id;
      const writers = await this.acquirePacedRowWriter(kind, rowId, pauseRatio);
      if (!writers) {
        return { writtenDocs, emptyRows, abortReason: 'shutdown', writeFailures: hadWriteFailures };
      }
      const { releaseRow, releaseTurn } = writers;
      // Write time of this row's batches only; the next backfill write waits for it x ratio.
      let rowWriteMs = 0;
      let rowWroteDocs = false;
      try {
        // A live revision can finish while another row is being backfilled. A
        // lock around the cached documents alone would still write that older
        // snapshot after the newer revision, so read SQLite inside the turn.
        const row = loadRow(rowId);
        if (!row) {
          ChromaSyncState.clearPending(backfillProject, kind, [rowId]);
          continue;
        }
        let docs: ChromaDocument[];
        try {
          docs = formatDocs(row);
        } catch (error) {
          ChromaSyncState.markPending(backfillProject, kind, [row.id]);
          hadWriteFailures = true;
          logger.warn('CHROMA_SYNC', 'Skipped unformattable current row during backfill', {
            project: backfillProject, kind, rowId: row.id
          }, error instanceof Error ? error : new Error(String(error)));
          continue;
        }
        const droppedBeforeRow = collectionDropped();
        if (droppedBeforeRow) {
          return droppedBeforeRow;
        }
        if (ChromaSyncState.needsFragmentReconciliation(backfillProject, kind, row.id)) {
          try {
            await this.removeObsoleteFragments(kind === 'observations' ? 'observation' : 'session_summary', row.id, docs);
            ChromaSyncState.clearFragmentReconciliation(backfillProject, kind, row.id);
          } catch (error) {
            hadWriteFailures = true;
            consecutiveFailures += 1;
            logger.warn('CHROMA_SYNC', 'Fragment reconciliation failed; row remains pending', { project: backfillProject, kind, rowId: row.id }, error as Error);
            if (consecutiveFailures >= this.MAX_CONSECUTIVE_BATCH_FAILURES) {
              return { writtenDocs, emptyRows, abortReason: 'write_failures', writeFailures: true };
            }
            continue;
          }
        }
        if (docs.length === 0) {
          ChromaSyncState.clearPending(backfillProject, kind, [row.id]);
          ChromaSyncState.bump(backfillProject, kind, row.id);
          emptyRows += 1;
          continue;
        }

        let rowComplete = true;
        for (let i = 0; i < docs.length; i += this.BATCH_SIZE) {
          if (shutdownBegan()) {
            if (i > 0) {
              ChromaSyncState.markPending(backfillProject, kind, [row.id]);
            }
            rowComplete = false;
            break;
          }
          const batch = docs.slice(i, i + this.BATCH_SIZE);
          let writtenInBatch: number;
          const writeStartedAt = ChromaSync.pacing.now();
          try {
            writtenInBatch = await this.addDocuments(batch);
            rowWriteMs += ChromaSync.pacing.now() - writeStartedAt;
            rowWroteDocs = true;
          } catch (error) {
            if (error instanceof ChromaCorruptCollectionError) {
              return collectionDropped() ?? { writtenDocs, emptyRows, abortReason: 'collection_dropped', writeFailures: false };
            }
            throw error;
          }
          processedDocs += batch.length;
          writtenDocs += writtenInBatch;
          if (writtenInBatch < batch.length) {
            ChromaSyncState.markPending(backfillProject, kind, [row.id]);
            logger.debug('CHROMA_SYNC', 'Recorded pending watermark gap for failed/partial row batch', {
              project: backfillProject,
              kind,
              rowId: row.id,
              batchStart: i,
              requested: batch.length,
              written: writtenInBatch
            });
            rowComplete = false;
            break;
          }

          consecutiveFailures = 0;
          logger.debug('CHROMA_SYNC', 'Backfill progress', {
            project: backfillProject,
            processedDocs,
            row: rowIndex + 1,
            totalRows: rows.length
          });
        }

        if (!rowComplete) {
          if (shutdownBegan()) {
            logger.info('CHROMA_SYNC', 'Backfill stopped: worker shutdown began', {
              project: backfillProject,
              kind,
              lastRowId: row.id,
              remainingRows: rows.length - rowIndex - 1
            });
            return { writtenDocs, emptyRows, abortReason: 'shutdown', writeFailures: false };
          }

          consecutiveFailures += 1;
          hadWriteFailures = true;
          if (consecutiveFailures >= this.MAX_CONSECUTIVE_BATCH_FAILURES) {
            logger.error('CHROMA_SYNC', 'Backfill stopped after repeated batch failures', {
              project: backfillProject,
              kind,
              consecutiveFailures,
              lastRowId: row.id,
              remainingRows: rows.length - rowIndex - 1
            });
            return { writtenDocs, emptyRows, abortReason: 'write_failures', writeFailures: hadWriteFailures };
          }
          continue;
        }

        const droppedDuringRow = collectionDropped();
        if (droppedDuringRow) {
          return droppedDuringRow;
        }
        ChromaSyncState.clearPending(backfillProject, kind, [row.id]);
        ChromaSyncState.bump(backfillProject, kind, row.id);
      } finally {
        releaseRow();
        // Set once the row writer is released and before the turn is handed on,
        // on every exit path, so the next backfill write (any project) waits.
        if (rowWroteDocs && pauseRatio > 0) {
          ChromaSync.backfillPaceUntil = ChromaSync.pacing.now() + rowWriteMs * pauseRatio;
        }
        releaseTurn();
      }
    }

    return { writtenDocs, emptyRows, abortReason: null, writeFailures: hadWriteFailures };
  }

  private findTitleOnlyObservationIds(db: SessionStore, project: string, watermark: number): number[] {
    const candidates = db.db.prepare(`
      SELECT id, title, subtitle, facts
      FROM observations
      WHERE project = ? AND id <= ?
        AND COALESCE(narrative, '') = '' AND COALESCE(text, '') = ''
    `).all(project, watermark) as Array<Pick<StoredObservation, 'id' | 'title' | 'subtitle' | 'facts'>>;
    return candidates
      .filter(row => observationTitleText(row) && parseStringListField(row.facts, 'facts', row.id).length === 0)
      .map(row => row.id);
  }

  private requeueTitleOnlyObservationsOnce(db: SessionStore, project: string, watermark: number): void {
    if (ChromaSyncState.isTitleOnlyRequeued(project)) {
      return;
    }
    const titleOnlyIds = this.findTitleOnlyObservationIds(db, project, watermark);

    ChromaSyncState.markPending(project, 'observations', titleOnlyIds);
    ChromaSyncState.markTitleOnlyRequeued(project);
    if (titleOnlyIds.length > 0) {
      logger.info('CHROMA_SYNC', 'Requeued title-only observations that earlier versions never indexed', {
        project,
        count: titleOnlyIds.length
      });
    }
  }

  private async backfillObservations(
    db: SessionStore,
    backfillProject: string,
    watermark: number
  ): Promise<BackfillKindResult> {
    this.requeueTitleOnlyObservationsOnce(db, backfillProject, watermark);
    const pendingIds = ChromaSyncState.getPending(backfillProject, 'observations');
    const loadChunk = db.db.prepare(`
      SELECT o.id
      FROM observations o
      WHERE o.project = ? AND o.id > ?
      ORDER BY o.id ASC
      LIMIT ?
    `);
    let pendingRows: Array<{ id: number }> = [];
    if (pendingIds.length > 0) {
      pendingRows = selectInChunks(pendingIds, chunk => db.db.prepare(`
          SELECT o.id
          FROM observations o
          WHERE o.project = ? AND o.id IN (${chunk.map(() => '?').join(', ')})
          ORDER BY o.id ASC
        `).all(backfillProject, ...chunk) as Array<{ id: number }>);
      const foundPendingIds = new Set(pendingRows.map(row => row.id));
      const missingPendingIds = pendingIds.filter(id => !foundPendingIds.has(id));
      if (missingPendingIds.length > 0) {
        ChromaSyncState.clearPending(backfillProject, 'observations', missingPendingIds);
      }
    }
    if (!loadChunk.get(backfillProject, watermark, 1) && pendingRows.length === 0) {
      return { writtenDocs: 0, emptyRows: 0, abortReason: null, writeFailures: false };
    }

    const totalObsCount = db.db.prepare(`
      SELECT COUNT(*) as count FROM observations WHERE project = ?
    `).get(backfillProject) as { count: number };

    logger.info('CHROMA_SYNC', 'Backfilling observations', {
      project: backfillProject,
      pending: pendingIds.length,
      watermark,
      total: totalObsCount.count
    });

    const currentRow = db.db.prepare(`
      SELECT o.*, COALESCE(NULLIF(s.platform_source, ''), 'claude') AS platform_source
      FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.project = ? AND o.id = ?
    `);
    try {
      return await this.backfillInChunks(
        pendingRows,
        afterId => loadChunk.all(backfillProject, afterId, ChromaSync.BACKFILL_ROW_CHUNK) as Array<{ id: number }>,
        watermark,
        rows => this.backfillKind<StoredObservation>(rows, obs => this.formatObservationDocs(obs), 'observations', backfillProject,
          id => currentRow.get(backfillProject, id) as StoredObservation | undefined)
      );
    } finally {
      currentRow.finalize();
    }
  }

  private async backfillSummaries(
    db: SessionStore,
    backfillProject: string,
    watermark: number
  ): Promise<BackfillKindResult> {
    const pendingIds = ChromaSyncState.getPending(backfillProject, 'summaries');
    const loadChunk = db.db.prepare(`
      SELECT ss.id
      FROM session_summaries ss
      WHERE ss.project = ? AND ss.id > ?
      ORDER BY ss.id ASC
      LIMIT ?
    `);
    let pendingRows: Array<{ id: number }> = [];
    if (pendingIds.length > 0) {
      pendingRows = selectInChunks(pendingIds, chunk => db.db.prepare(`
          SELECT ss.id
          FROM session_summaries ss
          WHERE ss.project = ? AND ss.id IN (${chunk.map(() => '?').join(', ')})
          ORDER BY ss.id ASC
        `).all(backfillProject, ...chunk) as Array<{ id: number }>);
      const foundPendingIds = new Set(pendingRows.map(row => row.id));
      const missingPendingIds = pendingIds.filter(id => !foundPendingIds.has(id));
      if (missingPendingIds.length > 0) {
        ChromaSyncState.clearPending(backfillProject, 'summaries', missingPendingIds);
      }
    }
    if (!loadChunk.get(backfillProject, watermark, 1) && pendingRows.length === 0) {
      return { writtenDocs: 0, emptyRows: 0, abortReason: null, writeFailures: false };
    }

    const totalSummaryCount = db.db.prepare(`
      SELECT COUNT(*) as count FROM session_summaries WHERE project = ?
    `).get(backfillProject) as { count: number };

    logger.info('CHROMA_SYNC', 'Backfilling summaries', {
      project: backfillProject,
      pending: pendingIds.length,
      watermark,
      total: totalSummaryCount.count
    });

    const currentRow = db.db.prepare(`
      SELECT ss.*, COALESCE(NULLIF(s.platform_source, ''), 'claude') AS platform_source
      FROM session_summaries ss LEFT JOIN sdk_sessions s ON s.memory_session_id = ss.memory_session_id
      WHERE ss.project = ? AND ss.id = ?
    `);
    try {
      return await this.backfillInChunks(
        pendingRows,
        afterId => loadChunk.all(backfillProject, afterId, ChromaSync.BACKFILL_ROW_CHUNK) as Array<{ id: number }>,
        watermark,
        rows => this.backfillKind<StoredSummary>(rows, summary => this.formatSummaryDocs(summary), 'summaries', backfillProject,
          id => currentRow.get(backfillProject, id) as StoredSummary | undefined)
      );
    } finally {
      currentRow.finalize();
    }
  }

  private async backfillPrompts(
    db: SessionStore,
    backfillProject: string,
    watermark: number
  ): Promise<BackfillKindResult> {
    const pendingIds = ChromaSyncState.getPending(backfillProject, 'prompts');
    const loadChunk = db.db.prepare(`
      SELECT up.id
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE s.project = ? AND up.id > ?
      ORDER BY up.id ASC
      LIMIT ?
    `);
    let pendingRows: Array<{ id: number }> = [];
    if (pendingIds.length > 0) {
      pendingRows = selectInChunks(pendingIds, chunk => db.db.prepare(`
          SELECT up.id
          FROM user_prompts up
          JOIN sdk_sessions s ON up.session_db_id = s.id
          WHERE s.project = ? AND up.id IN (${chunk.map(() => '?').join(', ')})
          ORDER BY up.id ASC
        `).all(backfillProject, ...chunk) as Array<{ id: number }>);
      const foundPendingIds = new Set(pendingRows.map(row => row.id));
      const missingPendingIds = pendingIds.filter(id => !foundPendingIds.has(id));
      if (missingPendingIds.length > 0) {
        ChromaSyncState.clearPending(backfillProject, 'prompts', missingPendingIds);
      }
    }
    if (!loadChunk.get(backfillProject, watermark, 1) && pendingRows.length === 0) {
      return { writtenDocs: 0, emptyRows: 0, abortReason: null, writeFailures: false };
    }

    const totalPromptCount = db.db.prepare(`
      SELECT COUNT(*) as count
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE s.project = ?
    `).get(backfillProject) as { count: number };

    logger.info('CHROMA_SYNC', 'Backfilling user prompts', {
      project: backfillProject,
      pending: pendingIds.length,
      watermark,
      total: totalPromptCount.count
    });

    const currentRow = db.db.prepare(`
      SELECT up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), 'claude') AS platform_source
      FROM user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE s.project = ? AND up.id = ?
    `);
    try {
      return await this.backfillInChunks(
        pendingRows,
        afterId => loadChunk.all(backfillProject, afterId, ChromaSync.BACKFILL_ROW_CHUNK) as Array<{ id: number }>,
        watermark,
        rows => this.backfillKind<StoredUserPrompt>(rows, prompt => [this.formatUserPromptDoc(prompt)], 'prompts', backfillProject,
          id => currentRow.get(backfillProject, id) as StoredUserPrompt | undefined)
      );
    } finally {
      currentRow.finalize();
    }
  }

  async queryChroma(
    query: string,
    limit: number,
    whereFilter?: Record<string, any>,
    progress?: ChromaQueryProgress,
    deadlineMs?: number
  ): Promise<{ ids: number[]; distances: number[]; metadatas: any[] }> {
    if (progress) progress.exhausted = false;
    await withinSearchBudget(() => this.ensureCollectionExists(), deadlineMs);

    let results: any;
    const runQuery = async (nResults: number, where: Record<string, any> | undefined, include: string[]) => {
      const chromaMcp = ChromaMcpManager.getInstance();
      return await withinSearchBudget(() => chromaMcp.callTool('chroma_query_documents', {
        collection_name: this.collectionName,
        query_texts: [query],
        n_results: nResults,
        ...(where && { where }),
        include
      }), deadlineMs);
    };

    try {
      const builtIn = ChromaMcpManager.getInstance().usesBuiltInSearch?.() === true;
      const predicate = whereFilter && limit > 0 && !builtIn ? buildClientSidePredicate(whereFilter) : null;
      const overfetch = Math.min(limit * CHROMA_OVERFETCH_FACTOR, CHROMA_OVERFETCH_CAP);
      const memoKey = predicate ? JSON.stringify([query, whereFilter]) : '';
      const previousWindow = this.thinUnfilteredWindows.get(memoKey);
      if (predicate && (previousWindow?.size !== overfetch || previousWindow.matches >= limit)) {
        const raw: any = await runQuery(overfetch, undefined, ['metadatas', 'distances']);
        const rawIds = raw?.ids?.[0] || [];
        const rawMetadatas = raw?.metadatas?.[0] || [];
        const rawDistances = raw?.distances?.[0] || [];

        const keptIds: string[] = [];
        const keptMetadatas: any[] = [];
        const keptDistances: number[] = [];
        for (let i = 0; i < rawIds.length; i++) {
          if (!predicate(rawMetadatas[i] ?? {})) continue;
          keptIds.push(rawIds[i]);
          keptMetadatas.push(rawMetadatas[i]);
          keptDistances.push(rawDistances[i]);
        }

        const filtered = this.deduplicateQueryResults({
          ids: [keptIds], metadatas: [keptMetadatas], distances: [keptDistances]
        });

        if (filtered.ids.length >= limit) {
          this.thinUnfilteredWindows.delete(memoKey);
          if (progress) progress.exhausted = rawIds.length < overfetch && filtered.ids.length <= limit;
          return {
            ids: filtered.ids.slice(0, limit),
            distances: filtered.distances.slice(0, limit),
            metadatas: filtered.metadatas.slice(0, limit)
          };
        }

        if (this.thinUnfilteredWindows.size >= ChromaSync.SELECTIVE_FILTER_MEMO_CAP) {
          this.thinUnfilteredWindows.clear();
        }
        this.thinUnfilteredWindows.set(memoKey, { size: overfetch, matches: filtered.ids.length });
      }

      if (builtIn && whereFilter && limit > 0) {
        const overfetch = Math.min(Math.max(limit * CHROMA_OVERFETCH_FACTOR, limit), CHROMA_OVERFETCH_CAP);
        const wide: any = await runQuery(overfetch, whereFilter, ['metadatas', 'distances']);
        const deduped = this.deduplicateQueryResults(wide);
        if (progress) progress.exhausted = (wide?.ids?.[0]?.length ?? 0) < overfetch && deduped.ids.length <= limit;
        return {
          ids: deduped.ids.slice(0, limit),
          distances: deduped.distances.slice(0, limit),
          metadatas: deduped.metadatas.slice(0, limit)
        };
      }

      // The fallback consumes the same row metadata and distances as the fast
      // path; document text is never read, even for large corpus budgets.
      results = await runQuery(limit, whereFilter, ['metadatas', 'distances']);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      const isConnectionError =
        errorMessage.includes('ECONNREFUSED') ||
        errorMessage.includes('ENOTFOUND') ||
        errorMessage.includes('fetch failed') || 
        errorMessage.includes('subprocess closed') || 
        errorMessage.includes('timed out'); 

      if (isConnectionError) {
        this.collectionEnsuredGeneration = -1;
        logger.error('CHROMA_SYNC', 'Connection lost during query',
          { project: this.project, query }, error as Error);
        throw new Error(`Chroma query failed - connection lost: ${errorMessage}`);
      }

      logger.error('CHROMA_SYNC', 'Query failed', { project: this.project, query }, error as Error);
      throw error;
    }

    if (progress) progress.exhausted = (results?.ids?.[0]?.length ?? 0) < limit;
    return this.deduplicateQueryResults(results);
  }

  private deduplicateQueryResults(results: any): { ids: number[]; distances: number[]; metadatas: any[] } {
    const ids: number[] = [];
    const seen = new Set<string>();
    const docIds = results?.ids?.[0] || [];
    const rawMetadatas = results?.metadatas?.[0] || [];
    const rawDistances = results?.distances?.[0] || [];

    const metadatas: any[] = [];
    const distances: number[] = [];

    for (let i = 0; i < docIds.length; i++) {
      const docId = docIds[i];
      const obsMatch = docId.match(/obs_(\d+)_/);
      const summaryMatch = docId.match(/summary_(\d+)_/);
      const promptMatch = docId.match(/prompt_(\d+)/);

      let sqliteId: number | null = null;
      let entityType: string | null = null;
      if (obsMatch) {
        sqliteId = parseInt(obsMatch[1], 10);
        entityType = 'observation';
      } else if (summaryMatch) {
        sqliteId = parseInt(summaryMatch[1], 10);
        entityType = 'session_summary';
      } else if (promptMatch) {
        sqliteId = parseInt(promptMatch[1], 10);
        entityType = 'user_prompt';
      }

      if (sqliteId !== null && entityType) {
        const dedupeKey = `${entityType}:${sqliteId}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        ids.push(sqliteId);
        metadatas.push(rawMetadatas[i] ?? null);
        distances.push(rawDistances[i] ?? 0);
      }
    }

    return { ids, distances, metadatas };
  }

  private static readonly BACKFILL_CONCURRENCY_LIMIT = 3;

  private static backfillInProgress = false;

  static async backfillAllProjects(store: SessionStore): Promise<boolean> {
    if (ChromaSync.backfillInProgress) {
      logger.info('CHROMA_SYNC', 'Backfill already in progress, skipping duplicate run');
      return false;
    }

    ChromaSync.backfillInProgress = true;
    try {
      const recoveryDrain = ChromaSync.pendingDeleteDrain;
      if (recoveryDrain) await recoveryDrain;
      const modeTransitionOk = await ChromaSync.applyFactModeChange();
      for (;;) {
        const generation = ChromaSync.collectionGeneration;
        const completed = await ChromaSync.sweepAllProjects(store, generation);
        if (ChromaSync.collectionGeneration === generation) {
          if (ChromaSync.pendingDeleteDrainRequested) {
            ChromaSync.pendingDeleteDrainRequested = false;
            await ChromaSync.runPendingRowDeleteDrain(store);
          }
          return modeTransitionOk && completed;
        }
        logger.info('CHROMA_SYNC', 'Collection dropped during the backfill sweep; rebuilding every project');
      }
    } finally {
      ChromaSync.backfillInProgress = false;
    }
  }

  /**
   * Make a changed MEMINDEX_CHROMA_FACT_MODE apply to the rows already
   * indexed. The mode only shapes documents as they are written, and
   * rows already indexed are not written again, so the old documents would
   * stay. Deleting them in place would not shrink the index either: Chroma's
   * HNSW file keeps deleted slots until the collection is rebuilt. So a change
   * takes the corrupt-collection path: every project is flagged for a
   * rebuild from zero, the collection is deleted, and the sweep that follows
   * re-indexes every row from SQLite in the new shape, paced like any
   * backfill.
   *
   * No recorded mode counts as the default, so an install that never changed
   * the mode never rebuilds. The new mode is recorded only after the delete
   * landed (or there was no collection to delete); if anything fails, the
   * next worker start tries again.
   */
  private static async applyFactModeChange(): Promise<boolean> {
    if (shutdownBegan()) return false;
    const configured = readConfiguredFactMode();
    const applied = ChromaSyncState.getAppliedFactMode() ?? DEFAULT_CHROMA_FACT_MODE;
    if (configured === applied) return true;

    const sync = new ChromaSync('memindex');
    const chromaMcp = ChromaMcpManager.getInstance();
    logger.info('CHROMA_SYNC', 'Observation fact mode changed; rebuilding the collection from SQLite', {
      collection: sync.collectionName,
      from: applied,
      to: configured
    });
    let finishTransition!: () => void;
    const transitionPromise = new Promise<void>(resolve => {
      finishTransition = resolve;
    });
    ChromaSync.factModeTransition = transitionPromise;
    try {
      await ChromaSync.waitForLiveObservationWritesToDrain();
      const collectionExists = await sync.isCollectionListed(chromaMcp);
      // The collection may already be gone while its saved indexing progress survives.
      // Keep the rebuild pending before recording the new mode in either case.
      if (collectionExists || ChromaSyncState.hasProjectState()) {
        ChromaSyncState.markAllForRebuild();
      }
      if (collectionExists) {
        try {
          await sync.deleteCollection(chromaMcp);
        } finally {
          // As with a corrupt drop, the delete may have landed even when the
          // call rejected, so no instance may keep writing into it.
          ChromaSync.collectionGeneration += 1;
          // Re-flag after delete completes so a project whose first live write
          // was queued ahead of the delete and advanced its watermark in the
          // meantime is still rebuilt by the sweep.
          try {
            ChromaSyncState.markAllForRebuild();
          } catch {
            // The pre-delete markAllForRebuild already persisted prior projects.
          }
        }
      }
      ChromaSyncState.recordAppliedFactMode(configured);
      return true;
    } catch (error) {
      logger.error('CHROMA_SYNC', 'Could not rebuild the collection for the changed observation fact mode; the next worker start tries again', {
        collection: sync.collectionName,
        from: applied,
        to: configured
      }, error instanceof Error ? error : new Error(String(error)));
      return false;
    } finally {
      if (ChromaSync.factModeTransition === transitionPromise) {
        ChromaSync.factModeTransition = null;
      }
      finishTransition();
    }
  }

  private static async sweepAllProjects(store: SessionStore, generation: number): Promise<boolean> {
    const sync = new ChromaSync('memindex');
    const completed: string[] = [];
    const incomplete: string[] = [];
    const abandoned: string[] = [];

    // The worker starts this sweep right after it begins to listen; let the
    // requests that are already waiting run before the synchronous query.
    await new Promise(resolve => setImmediate(resolve));

    // Enumerate the union of projects across all three indexed tables
    // (#4069): a project with only summaries or session-joined prompts —
    // or an empty-string project — never appeared in the old
    // observations-only list, so its rows were never backfill candidates.
    // Each table is walked one distinct project at a time through its project
    // index, so the cost follows the project count, not the row count (#6246).
    const projects = store.db.prepare(`
      WITH RECURSIVE
        observation_projects(project) AS (
          SELECT MIN(project) FROM observations
          UNION ALL
          SELECT (SELECT MIN(project) FROM observations WHERE project > p.project)
          FROM observation_projects p WHERE p.project IS NOT NULL
        ),
        summary_projects(project) AS (
          SELECT MIN(project) FROM session_summaries
          UNION ALL
          SELECT (SELECT MIN(project) FROM session_summaries WHERE project > p.project)
          FROM summary_projects p WHERE p.project IS NOT NULL
        ),
        session_projects(project) AS (
          SELECT MIN(project) FROM sdk_sessions
          UNION ALL
          SELECT (SELECT MIN(project) FROM sdk_sessions WHERE project > p.project)
          FROM session_projects p WHERE p.project IS NOT NULL
        )
      SELECT project FROM observation_projects WHERE project IS NOT NULL
      UNION
      SELECT project FROM summary_projects WHERE project IS NOT NULL
      UNION
      SELECT p.project FROM session_projects p
      WHERE p.project IS NOT NULL AND EXISTS (
        SELECT 1 FROM sdk_sessions s JOIN user_prompts up ON up.session_db_id = s.id
        WHERE s.project = p.project
      )
    `).all() as { project: string }[];

    logger.info('CHROMA_SYNC', `Backfill check for ${projects.length} projects`);

    if (!ChromaSyncState.hasProjectState()) {
      logger.info('CHROMA_SYNC', 'Watermark cache missing — bootstrapping from Chroma (one-time)');
      for (const { project } of projects) {
        if (shutdownBegan()) {
          logger.info('CHROMA_SYNC', 'Bootstrap stopped: worker shutdown began', { project });
          return false;
        }
        try {
          await sync.bootstrapWatermarksFromChroma(project, store);
        } catch (error) {
          if (shutdownBegan()) {
            logger.info('CHROMA_SYNC', 'Bootstrap stopped: worker shutdown began', { project });
            return false;
          }
          logger.error('CHROMA_SYNC', `Bootstrap failed for project: ${project}`,
            {}, error instanceof Error ? error : new Error(String(error)));
        }
      }
      logger.info('CHROMA_SYNC', 'Bootstrap complete — incremental backfills will use watermarks');
    }

    ChromaSync.pendingDeleteDrainRequested = false;
    await ChromaSync.runPendingRowDeleteDrain(store);

    // Order projects by exact remaining backlog so a small project is not
    // starved behind the largest one. The counts are computed once, before
    // the pool starts; a project whose estimate fails is ordered last
    // instead of blocking the sweep. Each count reuses the same project
    // predicate as the corresponding backfill SELECT, plus `id > watermark`.
    // A store that rejects the count statements makes estimation unavailable
    // for every project; that must degrade to unordered planning, never to
    // aborting the sweep.
    const countStatements = (() => {
      try {
        return {
          observations: store.db.prepare('SELECT COUNT(*) as count FROM observations WHERE project = ? AND id > ?'),
          summaries: store.db.prepare('SELECT COUNT(*) as count FROM session_summaries WHERE project = ? AND id > ?'),
          prompts: store.db.prepare(
            'SELECT COUNT(*) as count FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id WHERE s.project = ? AND up.id > ?',
          ),
        };
      } catch (error) {
        logger.warn('CHROMA_SYNC', 'Backfill order estimate failed; ordering projects last', {},
          error instanceof Error ? error : new Error(String(error)));
        return null;
      }
    })();
    // Pending ids only count when their row still exists for this project;
    // the backfill drops missing or moved rows without writing them.
    const pendingExistingSql = {
      observations: 'SELECT id FROM observations WHERE project = ? AND id IN',
      summaries: 'SELECT id FROM session_summaries WHERE project = ? AND id IN',
      prompts: 'SELECT up.id FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id WHERE s.project = ? AND up.id IN',
    };
    const remaining = new Map<string, number>();
    try {
      for (const { project } of projects) {
        if (!countStatements) {
          remaining.set(project, Number.MAX_SAFE_INTEGER);
          continue;
        }
        try {
          const state = ChromaSyncState.get(project);
          const pendingObs = new Set(state.pending?.observations ?? []);
          const unqueuedTitleOnly = state.titleOnlyRequeued
            ? 0
            : sync.findTitleOnlyObservationIds(store, project, state.rebuildPending ? 0 : state.observations)
              .filter(id => !pendingObs.has(id)).length;
          remaining.set(project, unqueuedTitleOnly + estimateBacklogRemaining(state, (kind, watermark) => {
            const row = countStatements[kind].get(project, watermark) as { count: number };
            return row.count;
          }, (kind, ids) => selectInChunks([...ids], chunk =>
            store.db.prepare(`${pendingExistingSql[kind]} (${chunk.map(() => '?').join(', ')})`).all(project, ...chunk) as Array<{ id: number }>).length));
        } catch (error) {
          logger.warn('CHROMA_SYNC', 'Backfill order estimate failed; ordering project last', { project },
            error instanceof Error ? error : new Error(String(error)));
          remaining.set(project, Number.MAX_SAFE_INTEGER);
        }
      }
    } finally {
      countStatements?.observations.finalize();
      countStatements?.summaries.finalize();
      countStatements?.prompts.finalize();
    }
    const ordered = orderByBacklogRemaining(projects, p => remaining.get(p.project)!, p => p.project);
    logger.info('CHROMA_SYNC', 'Backfill order', {
      projects: ordered.map(p => ({ project: p.project, remaining: remaining.get(p.project) })),
    });

    // Sliding window: a freed slot immediately pulls the next project in
    // backlog order instead of waiting for the whole chunk. The bound stays
    // BACKFILL_CONCURRENCY_LIMIT and the shared pacing turn still bounds
    // CPU/memory pressure from concurrent Chroma embedding operations.
    let stopReason: 'shutdown' | 'generation' | 'guard-error' | null = null;
    let guardError: unknown = null;
    const result = await runBackfillSweep(
      ordered,
      ChromaSync.BACKFILL_CONCURRENCY_LIMIT,
      async ({ project }) => {
        const outcome = await sync.ensureBackfilled(project, store);
        if (outcome === 'completed') return 'completed';
        if (outcome !== 'rows_pending') abandoned.push(project);
        return 'incomplete';
      },
      () => {
        // Capture the stop reason at the moment of stopping; never re-read
        // it after the in-flight projects drain.
        try {
          if (shutdownBegan()) { stopReason ??= 'shutdown'; return false; }
          if (ChromaSync.collectionGeneration !== generation) { stopReason ??= 'generation'; return false; }
          return true;
        } catch (error) {
          // The scheduler swallows a throwing shouldContinue without setting
          // the caller's stop reason; capture it here so the stop branch can
          // name the remaining projects instead of returning silently.
          stopReason ??= 'guard-error';
          guardError = error;
          return false;
        }
      },
      ({ project }, error) => {
        abandoned.push(project);
        if (error instanceof Error) {
          logger.error('CHROMA_SYNC', `Backfill failed for project: ${project}`, {}, error);
        } else {
          logger.error('CHROMA_SYNC', `Backfill failed for project: ${project}`, { error: String(error) });
        }
      },
    );
    completed.push(...result.completed.map(p => p.project));
    incomplete.push(...result.incomplete.map(p => p.project));
    if (result.stoppedEarly) {
      // Same distinction as the chunk loop: shutdown (and a throwing guard)
      // logged with the remaining projects; a generation mismatch returns
      // silently (the rebuild log is emitted by the caller).
      if (stopReason === 'guard-error') {
        logger.warn('CHROMA_SYNC', 'Backfill sweep stopped: shouldContinue guard threw', {
          remainingProjects: result.notStarted.map(p => p.project),
          error: guardError instanceof Error ? guardError.message : String(guardError),
        });
      } else if (stopReason === 'shutdown') {
        logger.info('CHROMA_SYNC', 'Backfill sweep stopped: worker shutdown began', {
          remainingProjects: result.notStarted.map(p => p.project),
        });
      }
      return false;
    }

    if (incomplete.length > 0) {
      logger.warn('CHROMA_SYNC', `Backfill sweep finished with ${incomplete.length} incomplete project(s)`, {
        incomplete,
        completed: completed.length
      });
    }
    if (abandoned.length === 0) {
      ChromaMcpManager.getInstance().markSearchReady?.(sync.getCollectionName());
    }
    return incomplete.length === 0;
  }

  async updateMergedIntoProject(
    targets: MergedIntoProjectTarget[],
    mergedIntoProject: string
  ): Promise<void> {
    await this.updateProjectMetadataField(targets, 'merged_into_project', mergedIntoProject);
  }

  async updateProject(
    targets: MergedIntoProjectTarget[],
    project: string,
    loadProject?: (target: MergedIntoProjectTarget) => string | undefined,
  ): Promise<{ updated: number; alreadyCurrent: number; failed: number }> {
    return this.updateProjectMetadataField(targets, 'project', project, loadProject);
  }

  private async updateProjectMetadataField(
    targets: MergedIntoProjectTarget[],
    field: 'project' | 'merged_into_project',
    value: string,
    loadProject?: (target: MergedIntoProjectTarget) => string | undefined,
  ): Promise<{ updated: number; alreadyCurrent: number; failed: number }> {
    if (targets.length === 0) return { updated: 0, alreadyCurrent: 0, failed: 0 };

    await this.ensureCollectionExists();
    const chromaMcp = ChromaMcpManager.getInstance();

    let totalPatched = 0;
    let totalAlreadyPatched = 0;
    let totalFailed = 0;

    for (const docType of ['observation', 'session_summary', 'user_prompt'] as const) {
      const sqliteIds = [...new Set(targets
        .filter(target => target.docType === docType)
        .map(target => target.sqliteId))].sort((a, b) => a - b);

      for (let i = 0; i < sqliteIds.length; i += this.BATCH_SIZE) {
        const idBatch = sqliteIds.slice(i, i + this.BATCH_SIZE);
        // A failed lookup leaves the number of indexed fragments unknown.
        // Count unresolved targets until the lookup supplies document IDs.
        let failedCount = idBatch.length;
        const releases: Array<() => void> = [];
        try {
          // Share ownership with live sync, backfill and deletion. Take locks
          // in ID order so overlapping batches cannot deadlock.
          if (field === 'project') {
            for (const id of idBatch) releases.push(await this.acquireRowWriter(DOC_TYPE_ROW_KIND[docType], id));
          }
          const projects = loadProject ? new Map(idBatch.map(sqliteId =>
            [sqliteId, loadProject({ docType, sqliteId })])) : undefined;

          const existing = await chromaMcp.callTool('chroma_get_documents', {
            collection_name: this.collectionName,
            where: { sqlite_id: { $in: idBatch } },
            include: ['metadatas']
          }) as { ids?: string[]; metadatas?: Array<Record<string, any> | null> };

          const allIds = existing?.ids ?? [];
          const allMetadatas = existing?.metadatas;
          if (allIds.length > 0 && (!Array.isArray(allMetadatas) || allMetadatas.length !== allIds.length)) {
            throw new Error(`Chroma ${field === 'merged_into_project' ? 'merged-project' : 'project'} lookup did not return metadatas for every document ID`);
          }
          const keep: number[] = [];
          for (let k = 0; k < allIds.length; k++) {
            if (allMetadatas?.[k]?.doc_type === docType) keep.push(k);
          }
          if (keep.length === 0) continue;

          const staleIds: string[] = [];
          const staleMetadatas: Array<Record<string, any>> = [];
          keep.forEach(k => {
            const docId = allIds[k];
            const current = allMetadatas?.[k] ?? {};
            const wanted = projects ? projects.get(Number(current.sqlite_id)) : value;
            if (wanted === undefined) return; // Row was deleted while waiting.
            if (current[field] === wanted) {
              totalAlreadyPatched++;
              return;
            }
            staleIds.push(docId);
            // Chroma merges metadata keys. A live row sync can finish between
            // this lookup and the update, so sending the old metadata snapshot
            // would roll its title, filters and timestamps back. This operation
            // owns only the patched project field.
            staleMetadatas.push({ [field]: wanted });
          });
          if (staleIds.length === 0) continue;
          failedCount = staleIds.length;

          await chromaMcp.callTool('chroma_update_documents', {
            collection_name: this.collectionName,
            ids: staleIds,
            metadatas: staleMetadatas
          });
          totalPatched += staleIds.length;
        } catch (error) {
          if (field === 'merged_into_project') throw error;
          totalFailed += failedCount;
          logger.warn('CHROMA_SYNC', 'Project metadata patch failed', { error: String(error), failedCount });
        } finally {
          for (const release of releases.reverse()) release();
        }
      }
    }

    logger.info('CHROMA_SYNC', `${field} metadata patched`, {
      collection: this.collectionName,
      [field]: value,
      sqliteIdCount: targets.length,
      chromaDocsPatched: totalPatched,
      chromaDocsAlreadyPatched: totalAlreadyPatched
    });
    return { updated: totalPatched, alreadyCurrent: totalAlreadyPatched, failed: totalFailed };
  }
}
