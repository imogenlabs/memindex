import { z } from 'zod';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { REJECTED_PARENT_REASON, promptHasRejectedParent, rejectedParentSessions } from '../../shared/import-session-rejections.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';

export const OBSERVATION_JSON_FIELDS = ['facts', 'concepts', 'files_read', 'files_modified', 'metadata'] as const;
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

  readonly importedIds: { observations: number[]; summaries: number[]; prompts: number[] } = {
    observations: [],
    summaries: [],
    prompts: [],
  };

  private readonly importedMemorySessionIds = new Map<string, string>();
  private readonly rejectedParents = new Set<string>();
  private readonly rejectedContentPlatforms = new Map<string, Set<string>>();
  private readonly rejectedParentRows: Array<{ memory_session_id?: unknown; content_session_id?: unknown; platform_source?: unknown }> = [];
  private readonly sessionContextByKey = new Map<string, SessionContext>();
  private readonly sessionContextsByContentId = new Map<string, SessionContext[]>();

  stubSessionsCreated = 0;

  private readonly stubParents = new Map<string, Record<string, unknown>>();

  constructor(private readonly store: SessionStore, stubSessions: Array<Record<string, unknown>> = []) {
    for (const stub of stubSessions) {
      if (typeof stub.memory_session_id === 'string') this.stubParents.set(stub.memory_session_id, stub);
      if (typeof stub.content_session_id === 'string' && this.store.isSessionDeleted(
        stub.content_session_id, normalizePlatformSource(stub.platform_source as string | undefined),
        typeof stub.memory_session_id === 'string' ? stub.memory_session_id : null,
      )) this.rememberSessionContext(stub, 0);
    }
  }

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
      const session = this.store.importSdkSession(stub as any);
      if (session.id === 0) return { imported: false, id: 0 };
      const memorySessionId = this.store.ensureMemorySessionIdRegistered(session.id, row.memory_session_id);
      this.importedMemorySessionIds.set(row.memory_session_id, memorySessionId);
      this.rememberSessionContext(stub, session.id);
      if (session.imported) this.stubSessionsCreated++;
      return insert(this.remapImportedMemorySession(row));
    }
  }


  sessionIdentities() {
    return {
      memorySessionIds: [...this.importedMemorySessionIds],
      contentSessionIds: [...this.sessionContextsByContentId],
      rejectedMemorySessionIds: [...this.rejectedParents],
      rejectedContentSessionIds: [...this.rejectedContentPlatforms]
        .map(([contentSessionId, platforms]) => [contentSessionId, [...platforms]]),
    };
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
    const priorRejections = this.rejected.sessions.length;
    this.importEachRow('sessions', rows, offset, (session) => {
      const result = this.store.importSdkSession(session);
      if (result.id === 0) {
        this.rememberSessionContext(session, 0);
        this.stats.sessionsSkipped++;
        return;
      }
      if (typeof session.memory_session_id === 'string' && session.memory_session_id.trim() !== '') {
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
    if (Array.isArray(rows) && this.rejected.sessions.length > priorRejections) {
      for (const rejection of this.rejected.sessions.slice(priorRejections)) {
        const row = rows[rejection.index - offset] as {
          memory_session_id?: unknown;
          content_session_id?: unknown;
          platform_source?: unknown;
        } | null | undefined;
        if (typeof row?.memory_session_id === 'string' || (typeof row?.content_session_id === 'string' && row.content_session_id !== '')) {
          this.rejectedParentRows.push({
            memory_session_id: row.memory_session_id,
            content_session_id: row.content_session_id,
            platform_source: row.platform_source,
          });
        }
      }
    }
    if (this.rejectedParentRows.length > 0) {
      const evaluated = rejectedParentSessions(
        this.rejectedParentRows,
        this.rejectedParentRows.map((_, index) => ({ index })),
        memorySessionId =>
          this.store.db.query('SELECT content_session_id FROM sdk_sessions WHERE memory_session_id = ?')
            .get(memorySessionId) as { content_session_id: string } | null,
        (contentSessionId, platformSource) => platformSource === undefined
          ? this.store.db.query('SELECT 1 FROM sdk_sessions WHERE content_session_id = ? LIMIT 1').get(contentSessionId) !== null
          : this.store.findSessionDbIdByContentSessionId(contentSessionId, platformSource) !== null,
      );
      this.rejectedParents.clear();
      for (const id of evaluated.memorySessionIds) this.rejectedParents.add(id);
      this.rejectedContentPlatforms.clear();
      for (const [contentSessionId, platforms] of evaluated.contentSessionPlatforms) {
        this.rejectedContentPlatforms.set(contentSessionId, platforms);
      }
    }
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
      if (promptHasRejectedParent(prompt, this.rejectedContentPlatforms)) throw new Error(REJECTED_PARENT_REASON);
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
    if (this.rejectedParents.has(row.memory_session_id)) throw new Error(REJECTED_PARENT_REASON);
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
    const existing = (this.sessionContextsByContentId.get(session.content_session_id) ?? [])
      .filter(candidate => candidate.platformSource !== platformSource);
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
