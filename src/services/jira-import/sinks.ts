import { noteSubtitle } from '../memory/note-summary.js';
import { IMPORT_NOTE_FORMAT } from './state.js';
import { createHash } from 'node:crypto';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { verifiedWorkerAuth, WorkerIdentityError } from '../../shared/worker-auth.js';
import { buildWorkerUrl } from '../../shared/worker-utils.js';
import { ServerClientError, type ServerClient } from '../hooks/server-client.js';
import { SinkRefusedError, type NoteSink, type WriteOutcome } from './importer.js';
import type { JiraNote } from './note.js';

type WorkerRequest = (path: string, init: RequestInit) => Promise<Response>;

const defaultWorkerRequest: WorkerRequest = async (path, init) => {
  const url = buildWorkerUrl(path);
  return fetch(url, await verifiedWorkerAuth(url, init));
};
const VERIFY_BATCH = 200;

/**
 * The local worker. A changed ticket is rewritten in place (POST /api/memory/save with
 * upsert), so its id, pins and links stay, and nothing is deleted.
 */
export function workerSink(request: WorkerRequest = defaultWorkerRequest): NoteSink {
  const send = async (path: string, init: RequestInit): Promise<Response> => {
    try {
      return await request(path, init);
    } catch (error) {
      if (isConnectionRefusedError(error)) {
        throw new SinkRefusedError('The MemIndex worker is not running. Start it with: npx memindex start');
      }
      if (error instanceof WorkerIdentityError) throw new SinkRefusedError(error.message);
      throw error;
    }
  };
  const post = (path: string, body: unknown) => send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    async write(note: JiraNote): Promise<WriteOutcome> {
      const response = await post('/api/memory/save', {
        text: note.text, title: note.title, project: note.metadata.project, metadata: note.metadata, upsert: true,
        ...(note.type ? { type: note.type } : {}), ...(note.files?.length ? { files: note.files } : {}),
      });
      if (response.status === 401 || response.status === 403) {
        throw new SinkRefusedError(`The worker refused the write (${response.status}).`);
      }
      const body = await response.json().catch(() => ({})) as { id?: number | string; updated?: boolean; foreign?: boolean; reason?: string; message?: string; error?: string };
      if (response.status === 400 && /upsert|unrecognized/i.test(JSON.stringify(body))) {
        throw new SinkRefusedError('The running worker is older than this command. Restart it with: npx memindex restart');
      }
      if (!response.ok || body.id === undefined) {
        throw new Error(body.message ?? body.reason ?? `the worker answered ${response.status}`);
      }
      const id = String(body.id);
      if (body.foreign) return { id, status: 'pending', reason: 'this note came from another device, so only that device can update it' };
      return { id, status: body.updated ? 'updated' : 'created' };
    },
    async verify(recorded) {
      const bad = new Set<string>();
      for (let offset = 0; offset < recorded.length; offset += VERIFY_BATCH) {
        const chunk = recorded.slice(offset, offset + VERIFY_BATCH);
        const response = await post('/api/observations/batch', { ids: chunk.map(entry => Number(entry.id)) });
        if (response.status === 401 || response.status === 403) throw new SinkRefusedError(`The worker refused the request (${response.status}).`);
        if (!response.ok) throw new Error(`the worker could not check earlier notes (${response.status})`);
        const rows = (await response.json()) as Array<{ id: number | string; project?: string; title?: string; metadata?: string | null }>;
        const byId = new Map(rows.map(row => [String(row.id), row]));
        for (const entry of chunk) {
          const row = byId.get(entry.id);
          // After a restore or reset, ids point at other notes (or none). Only this ticket's own note counts.
          if (!row || row.project !== entry.area || !String(row.title ?? '').startsWith(entry.titlePrefix)
            || (entry.fingerprint !== undefined && fingerprintOf(row.metadata) !== entry.fingerprint)) bad.add(entry.key);
        }
      }
      return bad;
    },
  };
}

/** The source fingerprint a stored note carries in its metadata, or undefined. */
function fingerprintOf(metadata: string | null | undefined): string | undefined {
  try {
    const fingerprint = (JSON.parse(metadata ?? '{}') as { sourceFingerprint?: unknown }).sourceFingerprint;
    return typeof fingerprint === 'string' ? fingerprint : undefined;
  } catch {
    return undefined;
  }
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

/** The server accepts keys up to 200 characters. A longer one becomes a hash of the whole value, so versions and tickets stay apart. */
export function versionKey(fingerprint: string, updated: string): string {
  const full = `${fingerprint}:${updated}`;
  return full.length <= 200 ? full : `jira-v:${createHash('sha256').update(full).digest('hex')}`;
}

/** A delete that did not happen: gone already (404) counts as done, a refused key stops the run, anything else is retried later. */
function deleteFailed(error: unknown): boolean {
  if (error instanceof SinkRefusedError) throw error;
  return error instanceof ServerClientError && error.status === 404;
}

type ServerApi = Pick<ServerClient, 'addObservation' | 'deleteObservation' | 'updateObservation'>;

/**
 * Fields for POST /v1/memories that satisfy both servers: the hosted one reads `content`
 * and `generationKey`; the bundled one needs `type` and the text under `text`/`narrative`.
 * Each strips what it does not know.
 */
export function serverNoteFields(note: JiraNote): Record<string, unknown> {
  return { type: note.type ?? 'discovery', text: note.text, narrative: note.text, title: note.title, subtitle: noteSubtitle(note.text), ...(note.files?.length ? { filesModified: note.files } : {}) };
}

/**
 * MemIndex hosting. Edits in place where the server has PATCH; otherwise stores the new
 * version first (its own idempotency key) and deletes the old one only afterwards. A failed
 * delete keeps both and is retried on the next run.
 */
export function serverSink(client: ServerApi, projectId: string): NoteSink {
  return {
    async write(note, previous): Promise<WriteOutcome> {
      if (previous) {
        // Fall back to store-then-delete only when the server has no PATCH or no such note; a refused key stops the run and any other failure keeps the note as it is.
        const edited = await withRetry(() => client.updateObservation(previous.id, { ...serverNoteFields(note), metadata: note.metadata })).then(() => true, error => {
          if (error instanceof SinkRefusedError) throw error;
          // No PATCH route, or no such note: replace it. Any other failure leaves the note untouched.
          if (error instanceof ServerClientError && [404, 405, 501].includes(error.status ?? 0)) return false;
          throw error;
        });
        if (edited) return { id: previous.id, status: 'updated', superseded: previous.superseded };
      }
      const version = versionKey(String(note.metadata.sourceFingerprint), `${note.metadata.sourceVersion ?? note.metadata.jiraUpdated ?? ''}:format-${IMPORT_NOTE_FORMAT}`);
      const reply = await withRetry(() => client.addObservation({
        projectId, kind: 'manual', content: note.text, metadata: note.metadata, generationKey: version, fields: serverNoteFields(note),
      }));
      const id = String(reply.memory.id);
      const superseded = [...(previous?.superseded ?? [])];
      if (previous && previous.id !== id) superseded.push(previous.id);
      const stillThere: string[] = [];
      for (const old of superseded) {
        if (old === id) continue;
        const gone = await withRetry(() => client.deleteObservation(old)).then(() => true,
          // The new note is stored; if this key may not delete, record that the old one is still to remove.
          error => (error instanceof SinkRefusedError ? false : deleteFailed(error)));
        if (!gone) stillThere.push(old);
      }
      return { id, status: previous ? 'updated' : 'created', superseded: stillThere };
    },
    async retire(id) {
      return withRetry(() => client.deleteObservation(id)).then(() => true, deleteFailed);
    },
  };
}
