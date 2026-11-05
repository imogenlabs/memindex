import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { withWorkerAuth } from '../../shared/worker-auth.js';
import { buildWorkerUrl } from '../../shared/worker-utils.js';
import { ServerClientError, type ServerClient } from '../hooks/server-client.js';
import { SinkRefusedError, type NoteSink } from './importer.js';
import type { JiraNote } from './note.js';

type WorkerRequest = (path: string, init: RequestInit) => Promise<Response>;

const defaultWorkerRequest: WorkerRequest = (path, init) => fetch(buildWorkerUrl(path), withWorkerAuth(init));

/** The local worker: POST /api/memory/save, DELETE /api/observation/:id. */
export function workerSink(request: WorkerRequest = defaultWorkerRequest): NoteSink {
  const send = async (path: string, init: RequestInit): Promise<Response> => {
    try {
      return await request(path, init);
    } catch (error) {
      if (isConnectionRefusedError(error)) {
        throw new SinkRefusedError('The MemIndex worker is not running. Start it with: npx memindex start');
      }
      throw error;
    }
  };
  return {
    async save(note: JiraNote) {
      const response = await send('/api/memory/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: note.text,
          title: note.title,
          project: note.metadata.project,
          metadata: note.metadata,
        }),
      });
      if (response.status === 401 || response.status === 403) {
        throw new SinkRefusedError(`The worker refused the write (${response.status}).`);
      }
      const body = await response.json().catch(() => ({})) as { id?: number | string; duplicate?: boolean; skipped?: boolean; reason?: string; message?: string };
      if (!response.ok || body.id === undefined) {
        throw new Error(body.message ?? body.reason ?? `the worker answered ${response.status}`);
      }
      return { id: String(body.id), duplicate: body.duplicate === true };
    },
    async remove(id: string) {
      const response = await send(`/api/observation/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (response.status === 404) return false;
      if (response.status === 401 || response.status === 403) {
        throw new SinkRefusedError(`The worker refused the delete (${response.status}).`);
      }
      if (!response.ok) throw new Error(`the worker could not replace the old note (${response.status})`);
      return true;
    },
  };
}

const MAX_ATTEMPTS = 4;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ServerClientError && error.kind === 'http_error' && (error.status === 401 || error.status === 403)) {
        throw new SinkRefusedError(`The server refused the key (${error.status}). Check MEMINDEX_SERVER_API_KEY and the project.`);
      }
      const retryable = error instanceof ServerClientError && error.isFallbackEligible();
      if (!retryable || attempt >= MAX_ATTEMPTS) throw error;
      await pause(500 * 2 ** (attempt - 1));
    }
  }
}

/** MemIndex hosting: the same save and forget calls through the configured server and key. */
export function serverSink(client: Pick<ServerClient, 'addObservation' | 'deleteObservation'>, projectId: string): NoteSink {
  return {
    async save(note: JiraNote) {
      const reply = await withRetry(() => client.addObservation({
        projectId,
        kind: 'manual',
        content: note.text,
        metadata: note.metadata,
        generationKey: String(note.metadata.sourceFingerprint),
      }));
      return { id: String(reply.memory.id), duplicate: reply.existing === true };
    },
    async remove(id: string) {
      try {
        await withRetry(() => client.deleteObservation(id));
        return true;
      } catch (error) {
        if (error instanceof ServerClientError && error.status === 404) return false;
        throw error;
      }
    },
  };
}
