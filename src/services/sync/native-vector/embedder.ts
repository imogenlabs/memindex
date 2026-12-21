import { createRequire } from 'module';
import { logger } from '../../../utils/logger.js';
import { EMBEDDING_MODEL, EmbedderGoneError, startEmbedderProcess } from './embedder-client.js';

export const EMBEDDING_DIMENSIONS = 384;

const MAX_CHARS = 1_200;
const BATCH_SIZE = 8;
const IDLE_UNLOAD_MS = 120_000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const RELEASE_WAIT_MS = 3_000;

export interface Extractor {
  (texts: string[], options: Record<string, unknown>): Promise<{ data: Float32Array; dims: number[] }>;
  dispose?: () => Promise<void>;
}

let loading: Promise<Extractor | null> | null = null;
let current: Extractor | null = null;
let failedAt = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let override: Extractor | null | undefined;
let queue: Promise<unknown> = Promise.resolve();
let active = 0;
let modelState: MeaningSearchStatus['state'] = 'not_started';

export interface MeaningSearchStatus {
  state: 'not_started' | 'loading' | 'loaded' | 'idle' | 'unavailable';
  modelLoaded: boolean;
  libraryAvailable: boolean;
}

/** A passive snapshot: health checks must not download or load the model. */
export function getMeaningSearchStatus(): MeaningSearchStatus {
  let libraryAvailable = false;
  try {
    createRequire(import.meta.url).resolve('@huggingface/transformers');
    libraryAvailable = true;
  } catch {}
  const state = override === undefined ? modelState : override === null ? 'unavailable' : 'loaded';
  return { state, modelLoaded: state === 'loaded', libraryAvailable };
}

async function loadExtractor(): Promise<Extractor | null> {
  const extractor: Extractor | null = await startEmbedderProcess(() => {
    // It stopped on its own: forget it, so the next request starts a new one.
    if (current !== extractor) return;
    current = null;
    loading = null;
    modelState = 'idle';
  });
  current = extractor;
  if (extractor) logger.info('CHROMA_SYNC', 'Search by meaning is ready', { model: EMBEDDING_MODEL });
  return extractor;
}

function getExtractor(): Promise<Extractor | null> {
  if (override !== undefined) return Promise.resolve(override);
  if (loading) return loading;
  if (failedAt && Date.now() - failedAt < RETRY_AFTER_FAILURE_MS) return Promise.resolve(null);
  modelState = 'loading';
  loading = loadExtractor().then(extractor => {
    modelState = extractor ? (loading ? 'loaded' : 'idle') : 'unavailable';
    if (!extractor) {
      failedAt = Date.now();
      loading = null;
    }
    return extractor;
  });
  return loading;
}

function cancelUnload(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function scheduleUnload(): void {
  cancelUnload();
  if (active > 0) return;
  idleTimer = setTimeout(() => { if (active === 0) void releaseEmbedder(); }, IDLE_UNLOAD_MS);
  idleTimer.unref?.();
}

export async function releaseEmbedder(): Promise<void> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const pending = loading;
  loading = null;
  current = null;
  if (modelState === 'loaded' || modelState === 'loading') modelState = 'idle';
  if (!pending) return;
  const settled = pending.catch(() => null);
  const extractor = await Promise.race([settled, new Promise<null>(resolve => {
    setTimeout(() => resolve(null), RELEASE_WAIT_MS).unref?.();
  })]);
  if (extractor) await extractor.dispose?.().catch(() => undefined);
  else void settled.then(late => late?.dispose?.()).catch(() => undefined);
}

export async function isEmbedderAvailable(): Promise<boolean> {
  const extractor = await getExtractor();
  if (extractor && override === undefined) scheduleUnload();
  return extractor !== null;
}

/**
 * Vectors are unit length, so a dot product is the cosine. Returns null when the model cannot be
 * loaded. Writes take turns so only one batch is in the model at a time; a search question (urgent)
 * does not wait behind them. A note the model cannot read comes back as null in its slot instead of failing the rest.
 */
export function embedTexts(texts: string[], options: { urgent?: boolean } = {}): Promise<Array<Float32Array | null> | null> {
  if (options.urgent) return embedNow(texts);
  const turn = queue.then(() => embedNow(texts));
  queue = turn.catch(() => undefined);
  return turn;
}

async function embedNow(texts: string[]): Promise<Array<Float32Array | null> | null> {
  active++;
  cancelUnload();
  try {
    return await embedWithModel(texts);
  } finally {
    active--;
    if (override === undefined) scheduleUnload();
  }
}

async function embedWithModel(texts: string[]): Promise<Array<Float32Array | null> | null> {
  const extractor = await getExtractor();
  if (!extractor) return null;
  const run = async (batch: string[]): Promise<Float32Array[]> => {
    const output = await extractor(batch.map(text => text.slice(0, MAX_CHARS)), { pooling: 'mean', normalize: true });
    return batch.map((_, row) => output.data.slice(row * EMBEDDING_DIMENSIONS, (row + 1) * EMBEDDING_DIMENSIONS));
  };
  const vectors: Array<Float32Array | null> = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    try {
      vectors.push(...await run(batch));
    } catch (error) {
      if (error instanceof EmbedderGoneError) return null;
      try {
        for (const text of batch) {
          vectors.push(await run([text]).then(([vector]) => vector, (failure: unknown) => {
            if (failure instanceof EmbedderGoneError) throw failure;
            return null;
          }));
        }
      } catch {
        return null;
      }
    }
  }
  return vectors;
}

export function setExtractorForTesting(extractor: Extractor | null | undefined): void {
  override = extractor;
  failedAt = 0;
}
