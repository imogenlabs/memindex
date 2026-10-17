import { z } from 'zod';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';

// The cloud/export shape (CloudSync `toCloud`) carries columns that are stored
// locally as JSON strings — facts, concepts, files_read/modified — as real
// arrays. Re-stringify them at the boundary so every downstream consumer
// (the SQLite binding layer and the ChromaDB `JSON.parse` path alike) sees the
// canonical JSON-string shape rather than a raw array. Without this, the array
// crashes bun:sqlite ("Binding expected string…") and silently drops from Chroma.
export const OBSERVATION_JSON_FIELDS = ['facts', 'concepts', 'files_read', 'files_modified'] as const;
export const SUMMARY_JSON_FIELDS = ['files_read', 'files_edited'] as const;

export const jsonStringifyFields = (fields: readonly string[]) =>
  (value: unknown): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    let normalized: Record<string, unknown> | undefined;
    for (const field of fields) {
      const fieldValue = record[field];
      if (fieldValue !== null && typeof fieldValue === 'object') {
        normalized ??= { ...record };
        normalized[field] = JSON.stringify(fieldValue);
      }
    }
    return normalized ?? record;
  };

// Per-row checks for an import: the columns each table requires (NOT NULL,
// no default), with session ids as non-empty strings. A row that fails is
// rejected with a named reason. Anything else the insert refuses (a foreign
// key to a session that is not in the database, an unbindable value) is caught
// per row. Either way one bad row from a legacy or hand-edited export is
// reported instead of aborting the rest of the batch.
const importedSessionIdText = z.string().trim().min(1, 'expected a non-empty string');
const importedRequiredValue = z.custom<unknown>(
  (value) => value !== null && value !== undefined,
  { message: 'required' },
);
const importRowSchemas = {
  sessions: z.object({
    content_session_id: importedSessionIdText,
    project: importedRequiredValue,
    started_at: importedRequiredValue,
    started_at_epoch: importedRequiredValue,
  }).passthrough(),
  summaries: z.object({
    memory_session_id: importedSessionIdText,
    project: importedRequiredValue,
    created_at: importedRequiredValue,
    created_at_epoch: importedRequiredValue,
  }).passthrough(),
  observations: z.object({
    memory_session_id: importedSessionIdText,
    project: importedRequiredValue,
    type: importedRequiredValue,
    created_at: importedRequiredValue,
    created_at_epoch: importedRequiredValue,
  }).passthrough(),
  prompts: z.object({
    content_session_id: importedSessionIdText,
    prompt_number: importedRequiredValue,
    prompt_text: importedRequiredValue,
    created_at: importedRequiredValue,
    created_at_epoch: importedRequiredValue,
  }).passthrough(),
};

export type ImportRowKind = keyof typeof importRowSchemas;

export interface ImportRowRejection {
  /** Position of the row in the import's list for its kind. */
  index: number;
  reason: string;
}

export interface ImportRowStats {
  sessionsImported: number;
  sessionsSkipped: number;
  summariesImported: number;
  summariesSkipped: number;
  observationsImported: number;
  observationsSkipped: number;
  promptsImported: number;
  promptsSkipped: number;
}

function describeImportRowIssues(error: z.ZodError): string {
  return error.issues
    .map(issue => `${issue.path.length > 0 ? issue.path.join('.') : 'row'}: ${issue.message}`)
    .join('; ');
}

interface SessionContext { id: number; platformSource: string }

/**
 * Writes exported memory rows into a SessionStore: sessions first, then the
 * summaries, observations and prompts that hang off them. Shared by
 * POST /api/import and `memindex import`.
 *
 * A row already present is "skipped" (the store's import methods match on the
 * row's identity, so a second import of the same rows adds nothing); a row that
 * fails validation or that the insert refuses is "rejected" with its reason.
 * The session maps live on the instance, so one import may be fed in batches.
 */
export class MemoryRowImporter {
  readonly stats: ImportRowStats = {
    sessionsImported: 0,
    sessionsSkipped: 0,
    summariesImported: 0,
    summariesSkipped: 0,
    observationsImported: 0,
    observationsSkipped: 0,
    promptsImported: 0,
    promptsSkipped: 0,
  };

  readonly rejected: Record<ImportRowKind, ImportRowRejection[]> = {
    sessions: [],
    summaries: [],
    observations: [],
    prompts: [],
  };

  /** Ids of the rows this importer inserted, by kind. */
  readonly importedIds: { observations: number[]; summaries: number[]; prompts: number[] } = {
    observations: [],
    summaries: [],
    prompts: [],
  };

  private readonly importedMemorySessionIds = new Map<string, string>();
  private readonly sessionContextByKey = new Map<string, SessionContext>();
  private readonly sessionContextsByContentId = new Map<string, SessionContext[]>();

  /** Stand-in sessions written because an inserted row had no parent (see ImportPayload.stubSessions). */
  stubSessionsCreated = 0;

  private readonly stubParents = new Map<string, Record<string, unknown>>();

  constructor(private readonly store: SessionStore, stubSessions: Array<Record<string, unknown>> = []) {
    for (const stub of stubSessions) {
      if (typeof stub.memory_session_id === 'string') this.stubParents.set(stub.memory_session_id, stub);
    }
  }

  /**
   * Insert a child row; if the insert is refused for want of its session and a
   * stand-in exists for that session, write the stand-in and try once more.
   * A row MemIndex already holds is matched before any insert, so it never
   * causes a stand-in to be written.
   */
  private withStubParent<T extends { memory_session_id: string }>(
    row: T,
    insert: (row: T) => { imported: boolean; id: number },
  ): { imported: boolean; id: number } {
    try {
      return insert(row);
    } catch (error) {
      const stub = this.stubParents.get(row.memory_session_id);
      if (!stub || !(error instanceof Error) || !error.message.includes('FOREIGN KEY constraint failed')) throw error;
      this.stubParents.delete(row.memory_session_id);
      // The same identity handling as a session row: an existing session with
      // this content id keeps its own memory id, and the row attaches to it.
      const session = this.store.importSdkSession(stub as any);
      const memorySessionId = this.store.ensureMemorySessionIdRegistered(session.id, row.memory_session_id);
      this.importedMemorySessionIds.set(row.memory_session_id, memorySessionId);
      this.rememberSessionContext(stub, session.id);
      if (session.imported) this.stubSessionsCreated++;
      return insert(this.remapImportedMemorySession(row));
    }
  }


  rejectedCounts() {
    return {
      sessionsRejected: this.rejected.sessions.length,
      summariesRejected: this.rejected.summaries.length,
      observationsRejected: this.rejected.observations.length,
      promptsRejected: this.rejected.prompts.length,
    };
  }

  importSessions(rows: unknown, offset = 0): void {
    this.importEachRow('sessions', rows, offset, (session) => {
      const result = this.store.importSdkSession(session);
      if (typeof session.memory_session_id === 'string' && session.memory_session_id.trim() !== '') {
        // An existing content session may already have a different observer id.
        // Keep its registered identity and attach the imported children to it;
        // register the exported id only when the local session has none yet.
        const memorySessionId = this.store.ensureMemorySessionIdRegistered(result.id, session.memory_session_id);
        this.importedMemorySessionIds.set(session.memory_session_id, memorySessionId);
      }
      this.rememberSessionContext(session, result.id);
      if (result.imported) {
        this.stats.sessionsImported++;
      } else {
        this.stats.sessionsSkipped++;
      }
    });
  }

  importSummaries(rows: unknown, offset = 0): void {
    this.importEachRow('summaries', rows, offset, (summary) => {
      const result = this.withStubParent(this.remapImportedMemorySession(summary), row => this.store.importSessionSummary(row));
      if (result.imported) {
        this.stats.summariesImported++;
        this.importedIds.summaries.push(result.id);
      } else {
        this.stats.summariesSkipped++;
      }
    });
  }

  /** Returns the observations this call inserted, with their new ids. */
  importObservations(rows: unknown, offset = 0): Array<{ id: number; obs: any }> {
    const imported: Array<{ id: number; obs: any }> = [];
    this.importEachRow('observations', rows, offset, (obs) => {
      const observation = this.remapImportedMemorySession(obs);
      let inserted = observation;
      const result = this.withStubParent(observation, row => { inserted = row; return this.store.importObservation(row); });
      if (result.imported) {
        this.stats.observationsImported++;
        this.importedIds.observations.push(result.id);
        imported.push({ id: result.id, obs: inserted });
      } else {
        this.stats.observationsSkipped++;
      }
    });
    return imported;
  }

  importPrompts(rows: unknown, offset = 0): void {
    this.importEachRow('prompts', rows, offset, (prompt) => {
      let promptToImport = prompt;
      if (prompt && typeof prompt === 'object' && !Array.isArray(prompt)) {
        const promptRecord = prompt as Record<string, unknown>;
        const contentSessionId = typeof promptRecord.content_session_id === 'string'
          ? promptRecord.content_session_id
          : undefined;
        const explicitPlatformSource = typeof promptRecord.platform_source === 'string'
          ? normalizePlatformSource(promptRecord.platform_source)
          : undefined;

        if (contentSessionId) {
          let sessionContext: SessionContext | undefined;
          if (explicitPlatformSource) {
            sessionContext = this.sessionContextByKey.get(sessionContextKey(explicitPlatformSource, contentSessionId));
          } else {
            const candidates = this.sessionContextsByContentId.get(contentSessionId) ?? [];
            sessionContext = candidates.length === 1 ? candidates[0] : undefined;
          }

          if (sessionContext) {
            promptToImport = {
              ...promptRecord,
              session_db_id: sessionContext.id,
              platform_source: explicitPlatformSource ?? sessionContext.platformSource,
            };
          } else if (explicitPlatformSource) {
            promptToImport = {
              ...promptRecord,
              platform_source: explicitPlatformSource,
            };
          }
        }
      }

      const result = this.store.importUserPrompt(promptToImport as any);
      if (result.imported) {
        this.stats.promptsImported++;
        this.importedIds.prompts.push(result.id);
      } else {
        this.stats.promptsSkipped++;
      }
    });
  }

  private remapImportedMemorySession<T extends { memory_session_id: string }>(row: T): T {
    const memorySessionId = this.importedMemorySessionIds.get(row.memory_session_id);
    return memorySessionId === undefined ? row : { ...row, memory_session_id: memorySessionId };
  }

  private rememberSessionContext(session: any, id: number): void {
    if (!session || typeof session !== 'object' || typeof session.content_session_id !== 'string') {
      return;
    }
    const platformSource = normalizePlatformSource(session.platform_source);
    const context = { id, platformSource };
    this.sessionContextByKey.set(sessionContextKey(platformSource, session.content_session_id), context);
    const existing = this.sessionContextsByContentId.get(session.content_session_id) ?? [];
    existing.push(context);
    this.sessionContextsByContentId.set(session.content_session_id, existing);
  }

  private importEachRow(kind: ImportRowKind, rows: unknown, offset: number, importOne: (row: any) => void): void {
    if (!Array.isArray(rows)) return;
    rows.forEach((row, position) => {
      const index = offset + position;
      const checked = importRowSchemas[kind].safeParse(row);
      if (!checked.success) {
        this.rejected[kind].push({ index, reason: describeImportRowIssues(checked.error) });
        return;
      }
      try {
        importOne(row);
      } catch (error: unknown) {
        this.rejected[kind].push({ index, reason: error instanceof Error ? error.message : String(error) });
      }
    });
  }
}

function sessionContextKey(platformSource: string, contentSessionId: string): string {
  return `${platformSource}\0${contentSessionId}`;
}
