export interface ImportPayload {
  sessions: Array<Record<string, unknown>>;
  prompts: Array<Record<string, unknown>>;
  observations: Array<Record<string, unknown>>;
  summaries: Array<Record<string, unknown>>;
  stubSessions?: Array<Record<string, unknown>>;
}

export class ImportSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportSourceError';
  }
}
