import { createRequire } from 'module';
import { existsSync } from 'fs';
import { cpus, setPriority } from 'os';
import { join } from 'path';
import { logger } from '../../../utils/logger.js';
import { EMBEDDING_MODEL, modelsDir, type EmbedderReply, type EmbedderRequest } from './embedder-client.js';

const MAX_TOKENS = 256;
/** Health checks and saves come first; indexing gets what is left. */
const NICENESS = 10;
const MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', join('onnx', 'model_quantized.onnx')];

type Pipeline = {
  (texts: string[], options: Record<string, unknown>): Promise<{ data: Float32Array }>;
  tokenizer: { model_max_length: number };
};

function modelIsCached(): boolean {
  const root = join(modelsDir(), ...EMBEDDING_MODEL.split('/'));
  return MODEL_FILES.every(file => existsSync(join(root, file)));
}

async function loadPipeline(): Promise<Pipeline> {
  const transformers = createRequire(import.meta.url)('@huggingface/transformers');
  const cached = modelIsCached();
  transformers.env.cacheDir = modelsDir();
  transformers.env.localModelPath = modelsDir();
  transformers.env.allowLocalModels = cached;
  transformers.env.allowRemoteModels = !cached;
  const threads = Math.max(1, Math.min(4, Math.floor(cpus().length / 2)));
  const pipeline = await transformers.pipeline('feature-extraction', EMBEDDING_MODEL, {
    dtype: 'q8',
    session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 },
  }) as Pipeline;
  pipeline.tokenizer.model_max_length = MAX_TOKENS;
  return pipeline;
}

/**
 * Holds the search-by-meaning model for the worker that started it. The model
 * library computes on the calling thread, so inside the worker every batch
 * stopped health checks and saves until it finished.
 */
export async function runEmbedderProcess(): Promise<void> {
  const reply = (message: EmbedderReply): void => { process.send?.(message); };
  // SIGKILL, not exit: the model library crashes the runtime in its exit handlers.
  const die = (): void => { process.kill(process.pid, 'SIGKILL'); };
  process.on('disconnect', die);
  if (!process.send || !process.connected) return;
  try { setPriority(NICENESS); } catch { /* normal priority still works */ }

  let pipeline: Pipeline;
  try {
    pipeline = await loadPipeline();
  } catch (error) {
    logger.warn('CHROMA_SYNC', 'The meaning-search model could not be loaded; search stays word-only until it can', {
      cacheDir: modelsDir(),
    }, error instanceof Error ? error : new Error(String(error)));
    reply({ type: 'unavailable' });
    return;
  }

  process.on('message', (request: EmbedderRequest) => {
    pipeline(request.texts, { pooling: 'mean', normalize: true }).then(
      ({ data }) => reply({ type: 'vectors', id: request.id, data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64') }),
      (error: unknown) => reply({ type: 'failed', id: request.id, message: error instanceof Error ? error.message : String(error) }),
    );
  });
  reply({ type: 'ready' });
}
