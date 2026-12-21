import type { ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { resolveDataDir } from '../../../shared/paths.js';
import { spawnHidden } from '../../../shared/spawn.js';
import { sanitizeEnv } from '../../../supervisor/env-sanitizer.js';
import { logger } from '../../../utils/logger.js';
import type { Extractor } from './embedder.js';

export const EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const EMBEDDER_COMMAND = '--embedder';

export interface EmbedderRequest {
  id: number;
  texts: string[];
}

export type EmbedderReply =
  | { type: 'ready' }
  | { type: 'unavailable' }
  | { type: 'vectors'; id: number; data: string }
  | { type: 'failed'; id: number; message: string };

export function modelsDir(): string {
  return join(resolveDataDir(), 'models');
}

/** The model process went away: the note was not at fault, so it is not marked unreadable. */
export class EmbedderGoneError extends Error {
  constructor() {
    super('The search-by-meaning process stopped');
    this.name = 'EmbedderGoneError';
  }
}

function embedderArgs(): string[] {
  const script = ['worker-service.cjs', '../../worker-service.ts']
    .map(name => fileURLToPath(new URL(name, import.meta.url)))
    .find(candidate => existsSync(candidate));
  // A standalone build is its own runtime and has no script file.
  return script ? [script, EMBEDDER_COMMAND] : [EMBEDDER_COMMAND];
}

/** Starts the model process. Null when it cannot load the model; `onGone` runs once if it later stops. */
export function startEmbedderProcess(
  onGone: () => void,
  launch: { command: string; args: string[] } = { command: process.execPath, args: embedderArgs() },
): Promise<Extractor | null> {
  return new Promise(resolve => {
    const waiting = new Map<number, { resolve: (data: Float32Array) => void; reject: (error: Error) => void }>();
    let nextId = 0;
    let ready = false;
    let gone = false;
    let released = false;
    let child: ChildProcess;

    const stop = (): void => {
      if (gone) return;
      gone = true;
      for (const request of waiting.values()) request.reject(new EmbedderGoneError());
      waiting.clear();
      child?.kill('SIGKILL');
      if (!ready) resolve(null);
      else if (!released) {
        logger.warn('CHROMA_SYNC', 'The search-by-meaning process stopped; the next note or search starts it again');
        onGone();
      }
    };

    try {
      child = spawnHidden(launch.command, launch.args, {
        env: sanitizeEnv({ ...process.env, MEMINDEX_DATA_DIR: resolveDataDir() }),
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
    } catch (error) {
      logger.warn('CHROMA_SYNC', 'Could not start the search-by-meaning process; search stays word-only until it can', {},
        error instanceof Error ? error : new Error(String(error)));
      gone = true;
      resolve(null);
      return;
    }
    child.unref();
    child.on('error', stop);
    child.on('exit', stop);
    child.on('message', (reply: EmbedderReply) => {
      if (reply.type === 'unavailable') return stop();
      if (reply.type === 'ready') {
        ready = true;
        resolve(Object.assign(
          async (texts: string[]) => {
            if (gone) throw new EmbedderGoneError();
            const id = ++nextId;
            const data = await new Promise<Float32Array>((done, reject) => {
              waiting.set(id, { resolve: done, reject });
              child.send({ id, texts } satisfies EmbedderRequest, error => { if (error) stop(); });
            });
            return { data, dims: [texts.length, data.length / texts.length] };
          },
          { dispose: async () => { released = true; stop(); } },
        ));
        return;
      }
      const request = waiting.get(reply.id);
      if (!request) return;
      waiting.delete(reply.id);
      if (reply.type === 'failed') return request.reject(new Error(reply.message));
      const bytes = Uint8Array.from(Buffer.from(reply.data, 'base64'));
      request.resolve(new Float32Array(bytes.buffer));
    });
  });
}
