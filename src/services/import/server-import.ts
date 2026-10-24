import { createHash } from 'crypto';
import { ServerClientError, type ServerClient } from '../hooks/server-client.js';
import type { ImportPayload } from './import-payload.js';
import { ImportSourceError } from './import-payload.js';

type Row = Record<string, unknown>;
export type ServerImportKind = 'prompts' | 'observations' | 'summaries';

export interface ServerImportCounts {
  found: number;
  imported: number;
  alreadyPresent: number;
  rejected: number;
}

export interface ServerImportResult {
  prompts: ServerImportCounts;
  observations: ServerImportCounts;
  summaries: ServerImportCounts;
  rejectedExamples: Array<{ kind: ServerImportKind; reason: string }>;
}

interface ServerNote {
  kind: string;
  content: string;
  metadata: Record<string, unknown>;
  generationKey: string;
  createdAtEpoch?: number;
}

const CONCURRENCY = 4;
const MAX_ATTEMPTS = 5;
const REJECTED_EXAMPLES = 5;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function list(value: unknown): string[] {
  const raw = text(value);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(item => text(item)).filter(Boolean);
  } catch {
    // Not JSON: keep the raw text as one item.
  }
  return [raw];
}

function keyFor(kind: 'prompt' | 'observation' | 'summary', row: Row, content: string): string {
  const owner = text(row.memory_session_id) || text(row.content_session_id);
  const digest = createHash('sha256')
    .update(JSON.stringify([kind, owner, row.created_at_epoch ?? null, row.prompt_number ?? null, content]))
    .digest('hex');
  return `import:${kind}:${digest.slice(0, 48)}`;
}

function observationNote(row: Row): ServerNote | null {
  const facts = list(row.facts).map(fact => `- ${fact}`);
  const body = text(row.narrative) || text(row.text);
  const content = [text(row.title), text(row.subtitle), body, facts.join('\n')].filter(Boolean).join('\n\n');
  if (!content) return null;
  return {
    kind: text(row.type) || 'observation',
    content,
    metadata: {
      title: text(row.title) || undefined,
      subtitle: text(row.subtitle) || undefined,
      project: text(row.project) || undefined,
      concepts: list(row.concepts),
      filesRead: list(row.files_read),
      filesModified: list(row.files_modified),
      createdAtEpoch: row.created_at_epoch ?? undefined,
      importedFrom: 'local-memory',
    },
    generationKey: keyFor('observation', row, content),
    createdAtEpoch: epochOf(row),
  };
}

function summaryNote(row: Row): ServerNote | null {
  const sections: Array<[string, unknown]> = [
    ['Request', row.request],
    ['Investigated', row.investigated],
    ['Learned', row.learned],
    ['Completed', row.completed],
    ['Next steps', row.next_steps],
    ['Notes', row.notes],
  ];
  const content = sections
    .map(([label, value]) => (text(value) ? `${label}: ${text(value)}` : ''))
    .filter(Boolean)
    .join('\n\n');
  if (!content) return null;
  return {
    kind: 'summary',
    content,
    metadata: {
      request: text(row.request) || undefined,
      project: text(row.project) || undefined,
      createdAtEpoch: row.created_at_epoch ?? undefined,
      importedFrom: 'local-memory',
    },
    generationKey: keyFor('summary', row, content),
    createdAtEpoch: epochOf(row),
  };
}

function promptNote(row: Row): ServerNote | null {
  const content = text(row.prompt_text);
  if (!content) return null;
  return {
    kind: 'prompt',
    content,
    metadata: {
      promptNumber: row.prompt_number ?? undefined,
      createdAtEpoch: row.created_at_epoch ?? undefined,
      importedFrom: 'local-memory',
    },
    generationKey: keyFor('prompt', row, content),
    createdAtEpoch: epochOf(row),
  };
}

function epochOf(row: Row): number | undefined {
  const value = row.created_at_epoch;
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function emptyCounts(found: number): ServerImportCounts {
  return { found, imported: 0, alreadyPresent: 0, rejected: 0 };
}

function pause(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function sendWithRetry(
  client: ServerClient,
  projectId: string,
  note: ServerNote,
): Promise<{ existing: boolean }> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await client.addObservation({
        projectId,
        kind: note.kind,
        content: note.content,
        metadata: note.metadata,
        generationKey: note.generationKey,
        createdAtEpoch: note.createdAtEpoch,
      });
      return { existing: response.existing === true };
    } catch (error) {
      const retryable = error instanceof ServerClientError && error.isFallbackEligible();
      if (!retryable || attempt >= MAX_ATTEMPTS) throw error;
      await pause(500 * 2 ** (attempt - 1));
    }
  }
}

function describe(error: unknown): string {
  if (error instanceof ServerClientError) {
    return error.status ? `the server answered ${error.status}: ${error.message}` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

function refusedKey(error: unknown): boolean {
  return error instanceof ServerClientError && error.kind === 'http_error' && (error.status === 401 || error.status === 403);
}

/**
 * Sends every observation, summary and prompt from a local memory to a
 * MemIndex server project. Each note carries a key made from its own content,
 * so running the import again adds nothing twice.
 */
export async function importPayloadToServer(
  payload: ImportPayload,
  client: ServerClient,
  projectId: string,
  opts: { dryRun?: boolean; concurrency?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<ServerImportResult> {
  const result: ServerImportResult = {
    prompts: emptyCounts(payload.prompts.length),
    observations: emptyCounts(payload.observations.length),
    summaries: emptyCounts(payload.summaries.length),
    rejectedExamples: [],
  };
  const countsFor: Record<ServerImportKind, ServerImportCounts> = {
    prompts: result.prompts,
    observations: result.observations,
    summaries: result.summaries,
  };
  const reject = (kind: ServerImportKind, reason: string): void => {
    countsFor[kind].rejected++;
    if (result.rejectedExamples.length < REJECTED_EXAMPLES) result.rejectedExamples.push({ kind, reason });
  };

  const work: Array<{ kind: ServerImportKind; note: ServerNote }> = [];
  const queue = (kind: ServerImportKind, rows: Row[], build: (row: Row) => ServerNote | null): void => {
    for (const row of rows) {
      const note = build(row);
      if (note) work.push({ kind, note });
      else reject(kind, 'it has no text to copy');
    }
  };
  queue('observations', payload.observations, observationNote);
  queue('summaries', payload.summaries, summaryNote);
  queue('prompts', payload.prompts, promptNote);

  if (opts.dryRun) {
    for (const { kind } of work) countsFor[kind].imported++;
    return result;
  }

  let next = 0;
  let done = 0;
  let fatal: unknown = null;
  const worker = async (): Promise<void> => {
    while (fatal === null && next < work.length) {
      const item = work[next++];
      try {
        const { existing } = await sendWithRetry(client, projectId, item.note);
        if (existing) countsFor[item.kind].alreadyPresent++;
        else countsFor[item.kind].imported++;
      } catch (error) {
        if (refusedKey(error)) {
          fatal = error;
          return;
        }
        reject(item.kind, describe(error));
      }
      done++;
      opts.onProgress?.(done, work.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? CONCURRENCY) }, worker));

  if (fatal !== null) {
    throw new ImportSourceError(
      `The server refused the key (${describe(fatal)}). Nothing more was sent. Check MEMINDEX_SERVER_API_KEY and the project, then run the import again; it skips what already arrived.`,
    );
  }
  return result;
}
