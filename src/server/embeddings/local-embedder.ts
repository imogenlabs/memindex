import { createRequire } from 'module';
import { join } from 'path';
import { logger } from '../../utils/logger.js';

// Turns text into vectors for search by meaning. It is the same model local
// search uses (chroma's default, all-MiniLM-L6-v2), run on the hosted box
// itself, so no note leaves it and nothing is paid per call. The library and
// the model are installed only in the server image (MEMINDEX_EMBEDDER_DIR),
// never in the plugin users install; without them search stays word-only.

export const EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
/** Stored with every vector, so a change of model re-embeds instead of mixing vectors. */
export const EMBEDDING_MODEL_ID = 'all-MiniLM-L6-v2:q8';

export type TextEmbedder = (texts: string[]) => Promise<number[][]>;

// Search should fall back to word matching while the local model loads.
const EMBEDDER_READY_WAIT_MS = 2_000;

let loading: Promise<TextEmbedder | null> | null = null;
let override: TextEmbedder | Promise<TextEmbedder | null> | null | undefined;

async function load(): Promise<TextEmbedder | null> {
  const dir = process.env.MEMINDEX_EMBEDDER_DIR;
  if (!dir) {
    logger.info('SYSTEM', 'No embedder installed (MEMINDEX_EMBEDDER_DIR unset); hosted search stays word-only');
    return null;
  }
  try {
    // Loaded from its own folder at run time so the server bundle never includes it.
    const transformers = createRequire(join(dir, 'package.json'))('@huggingface/transformers');
    transformers.env.allowRemoteModels = false;
    transformers.env.localModelPath = join(dir, 'models');
    transformers.env.cacheDir = join(dir, 'models');
    const extractor = await transformers.pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8' });
    logger.info('SYSTEM', 'Search by meaning ready', { model: EMBEDDING_MODEL_ID });
    return async (texts: string[]) => {
      const output = await extractor(texts, { pooling: 'mean', normalize: true });
      return output.tolist() as number[][];
    };
  } catch (error) {
    logger.error('SYSTEM', 'The embedder could not be loaded; hosted search stays word-only', { dir },
      error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

export function getTextEmbedder(): Promise<TextEmbedder | null> {
  if (override !== undefined) return Promise.resolve(override);
  loading ??= load();
  return loading;
}

/** The query's vector, or null when search by meaning is not available. Never throws. */
export async function embedQueryIfAvailable(
  query: string,
  options: { waitForModelMs?: number } = {},
): Promise<number[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const embed = await Promise.race([
      getTextEmbedder(),
      new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), options.waitForModelMs ?? EMBEDDER_READY_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (!embed) return null;
    const [vector] = await embed([query]);
    return vector ?? null;
  } catch (error) {
    logger.warn('SYSTEM', 'Could not embed a search query; using word search only', {},
      error instanceof Error ? error : new Error(String(error)));
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function setTextEmbedderForTesting(embedder: TextEmbedder | Promise<TextEmbedder | null> | null | undefined): void {
  override = embedder;
}
