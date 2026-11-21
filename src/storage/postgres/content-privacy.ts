import { redactJsonStrings } from '../../utils/redaction.js';
import { stripMemoryTagsFromJsonStrings } from '../../utils/tag-stripping.js';

export class EmptyMemoryContentError extends Error {
  constructor() {
    super('Memory content must contain text after privacy filtering');
    this.name = 'EmptyMemoryContentError';
  }
}

// Event, session and observation writes filter content here before sending it to Postgres.
export function sanitizePostgresContent<T extends { content?: string; metadata: unknown }>(input: T): T {
  const sanitized = redactJsonStrings(stripMemoryTagsFromJsonStrings(input, { redact: false }));
  if (sanitized.content !== undefined && sanitized.content.trim().length === 0) {
    throw new EmptyMemoryContentError();
  }
  return sanitized;
}
