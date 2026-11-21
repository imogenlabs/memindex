import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ServerClient } from '../../src/services/hooks/server-client.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';

const KEY = `sk-${'FixtureKey123'.repeat(3)}`;
const PASSWORD = 'fixturePassword123';
const keys = ['MEMINDEX_REDACT_ENABLED', 'MEMINDEX_REDACT_GENERIC_ENABLED', 'MEMINDEX_REDACT_DISABLED_BUILTINS', 'MEMINDEX_REDACT_CUSTOM_PATTERNS'] as const;
let original: Array<string | undefined>;

beforeEach(() => {
  original = keys.map(key => process.env[key]);
  process.env.MEMINDEX_REDACT_ENABLED = 'true';
  process.env.MEMINDEX_REDACT_GENERIC_ENABLED = 'true';
  process.env.MEMINDEX_REDACT_DISABLED_BUILTINS = '';
  _resetRedactionConfigCache();
});
afterEach(() => {
  keys.forEach((key, index) => {
    if (original[index] === undefined) delete process.env[key];
    else process.env[key] = original[index];
  });
  _resetRedactionConfigCache();
});

const metadata = () => ({ prompt: `Please inspect ${KEY}`, nested: { password: PASSWORD, note: '  keep whitespace\n' }, private: '<private>hidden</private>' });
const redacted = () => ({ prompt: "Please inspect <redacted type='openai_key'/>", nested: { password: "<redacted type='generic_password'/>", note: '  keep whitespace\n' }, private: '' });

describe('hook capture redaction boundaries', () => {
  it('redacts start metadata and event content before the real HTTP request leaves the hook', async () => {
    const requests: any[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const body = await request.json();
      requests.push(body);
      if (new URL(request.url).pathname === '/v1/sessions/start') return Response.json({ session: { id: 'owned-session' } });
      return Response.json({ event: { id: 'owned-event' } });
    } });
    try {
      const client = new ServerClient({ serverBaseUrl: `http://127.0.0.1:${server.port}`, apiKey: 'memindex_fixture' });
      const input = metadata();
      const start = await client.startSession({ projectId: 'owned-project', contentSessionId: 'owned-session', metadata: input });
      const event = await client.recordEvent({ projectId: 'owned-project', serverSessionId: start.session.id, sourceType: 'hook', eventType: 'tool_use', occurredAtEpoch: Date.now(), payload: input });
      expect(requests.map(body => body.metadata ?? body.payload)).toEqual([redacted(), redacted()]);
      expect(start.session.id).toBe('owned-session');
      expect(event.event.id).toBe('owned-event');
      expect(input).toEqual(metadata());
    } finally { await server.stop(true); }
  });

  it('keeps disabled redaction and disabled builtins while always removing private tags', () => {
    const client = new ServerClient({ serverBaseUrl: 'http://127.0.0.1:1', apiKey: 'memindex_fixture' });
    process.env.MEMINDEX_REDACT_ENABLED = 'false';
    _resetRedactionConfigCache();
    expect(client.buildStartSessionPayload({ projectId: 'p', metadata: metadata() }).metadata).toEqual({ ...metadata(), private: '' });
    process.env.MEMINDEX_REDACT_ENABLED = 'true';
    process.env.MEMINDEX_REDACT_DISABLED_BUILTINS = 'openai_key';
    _resetRedactionConfigCache();
    expect(client.buildStartSessionPayload({ projectId: 'p', metadata: metadata() }).metadata).toEqual({ ...redacted(), prompt: metadata().prompt });
  });

  it('applies custom redaction once before transport for tagged fields', () => {
    process.env.MEMINDEX_REDACT_CUSTOM_PATTERNS = JSON.stringify([{ name: 'token', regex: 'token' }]);
    _resetRedactionConfigCache();
    const client = new ServerClient({ serverBaseUrl: 'http://127.0.0.1:1', apiKey: 'memindex_fixture' });
    const input = { note: 'Public <private>hidden</private> token' };
    const expected = { note: "Public  <redacted type='token'/>" };
    expect(client.buildStartSessionPayload({ projectId: 'p', metadata: input }).metadata).toEqual(expected);
    expect(client.buildEventPayload({ projectId: 'p', sourceType: 'hook', eventType: 'tool_use',
      occurredAtEpoch: Date.now(), payload: input }).payload).toEqual(expected);
  });
});
