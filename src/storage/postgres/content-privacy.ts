import { sanitizeSpoolValue } from '../../shared/spool-privacy.js';

export class EmptyMemoryContentError extends Error {
  constructor() {
    super('Memory content must contain text after privacy filtering');
    this.name = 'EmptyMemoryContentError';
  }
}

// Event, session and observation writes filter content here before sending it to Postgres.
export function sanitizePostgresContent<T extends { content?: string; metadata: unknown }>(input: T): T {
  const sanitized = sanitizeSpoolValue(input);
  if (sanitized.content !== undefined && sanitized.content.trim().length === 0) {
    throw new EmptyMemoryContentError();
  }
  return sanitized;
}
