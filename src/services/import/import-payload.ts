/**
 * Memory rows on their way into MemIndex, whatever they were read from. Each
 * row carries the fields the matching SessionStore import method takes
 * (importSdkSession, importUserPrompt, importObservation, importSessionSummary);
 * MemoryRowImporter validates them one by one.
 */
export interface ImportPayload {
  sessions: Array<Record<string, unknown>>;
  prompts: Array<Record<string, unknown>>;
  observations: Array<Record<string, unknown>>;
  summaries: Array<Record<string, unknown>>;
  /**
   * Stand-in sessions for observations and summaries whose own session row is
   * missing from the source, keyed by nothing but their memory_session_id.
   * Not memory of their own: one is written only when a row being inserted
   * needs it as its parent.
   */
  stubSessions?: Array<Record<string, unknown>>;
}

/**
 * The import refused its source. The message is written for the person running
 * the command and is shown to them as it is.
 */
export class ImportSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportSourceError';
  }
}
