import { describe, expect, it } from 'bun:test';
import { extractLastMessageFromJsonl } from '../../src/shared/transcript-parser.js';

const event = (type: string, data: unknown) => JSON.stringify({ type, data });

describe('extractLastMessageFromJsonl — Copilot CLI session events', () => {
  it('reads the last assistant.message text, skipping a tool-request-only message after it', () => {
    const transcript = [
      event('user.message', { content: 'fix the build' }),
      event('assistant.message', { content: 'The build is green again.' }),
      event('assistant.message', { content: '', toolRequests: [{ name: 'bash' }] }),
    ].join('\n');
    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe('The build is green again.');
  });

  it('reads the last user.message for the user role', () => {
    const transcript = [event('user.message', { content: 'first' }), event('assistant.message', { content: 'ok' }), event('user.message', { content: 'second' })].join('\n');
    expect(extractLastMessageFromJsonl(transcript, 'user', true)).toBe('second');
  });
});
