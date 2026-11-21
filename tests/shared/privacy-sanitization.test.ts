import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { AgentEventsRepository, MemoryItemsRepository, ProjectsRepository, ServerSessionsRepository } from '../../src/storage/sqlite/index.js';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';
import { sanitizeSpoolValue } from '../../src/shared/spool-privacy.js';
import { sanitizePostgresContent, EmptyMemoryContentError } from '../../src/storage/postgres/content-privacy.js';
import { HookSpool } from '../../src/shared/hook-spool.js';
import { holdForServer } from '../../src/services/hooks/server-outbox.js';
import { ServerClient } from '../../src/services/hooks/server-client.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const input = () => ({ note: 'Public <private>hidden</private> token' });
const expected = { note: "Public  <redacted type='token'/>" };
let root: string;
let settings: ReturnType<typeof spyOn>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'privacy-boundaries-'));
  settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue({
    ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_REDACT_ENABLED: 'true',
    MEMINDEX_REDACT_CUSTOM_PATTERNS: JSON.stringify([{ name: 'token', regex: 'token' }]),
  });
  _resetRedactionConfigCache();
});
afterEach(() => {
  settings.mockRestore();
  _resetRedactionConfigCache();
  removeTree(root, tmpdir());
});

it('redacts tagged nested values once, even when the pattern matches its replacement', () => {
  const value = { nested: [input()] };
  expect(sanitizeSpoolValue(value)).toEqual({ nested: [expected] });
  expect(value).toEqual({ nested: [input()] });
});

it('uses the same once-only filtering at the server write boundary and still refuses empty content', () => {
  expect(sanitizePostgresContent({ content: input().note, metadata: { nested: [input()] } }))
    .toEqual({ content: expected.note, metadata: { nested: [expected] } });
  expect(() => sanitizePostgresContent({ content: '<private>hidden</private>', metadata: {} }))
    .toThrow(EmptyMemoryContentError);
});

it('redacts session and event transport payloads once', () => {
  const client = new ServerClient({ serverBaseUrl: 'https://example.test', apiKey: 'fixture' });
  expect(client.buildStartSessionPayload({ projectId: 'project', metadata: input() }).metadata).toEqual(expected);
  expect(client.buildEventPayload({ projectId: 'project', sourceType: 'hook', eventType: 'tool_use',
    occurredAtEpoch: 123, payload: input() }).payload).toEqual(expected);
});

it('redacts local and hosted captures once before the first disk write', () => {
  const path = new HookSpool(join(root, 'local')).enqueue('observation', {
    contentSessionId: 'session', platformSource: 'claude', toolName: 'Bash', toolInput: input(), toolResponse: input(),
  });
  const local = JSON.parse(readFileSync(path, 'utf8'));
  expect(local.payload.toolInput).toEqual(expected);
  expect(local.payload.toolResponse).toEqual(expected);
  const hosted = holdForServer({ op: 'event', request: { projectId: 'project', sourceType: 'hook',
    eventType: 'tool_use', occurredAtEpoch: 123, payload: input() } }, join(root, 'hosted'));
  expect(JSON.parse(readFileSync(hosted, 'utf8')).entry.request.payload).toEqual(expected);
});

it('uses once-only filtering for SQLite session, event and manual memory writes', () => {
  const db = new Database(':memory:');
  try {
    const projectId = new ProjectsRepository(db).create({ name: 'Privacy test' }).id;
    const session = new ServerSessionsRepository(db).create({ projectId, metadata: input() });
    const event = new AgentEventsRepository(db).create({ projectId, sourceType: 'api',
      eventType: 'tool_use', occurredAtEpoch: 123, payload: input() });
    const memory = new MemoryItemsRepository(db).create({ projectId, kind: 'manual', type: 'note',
      text: input().note, metadata: input() });
    expect(session.metadata).toEqual(expected);
    expect(event.payload).toEqual(expected);
    expect(memory.text).toBe(expected.note);
    expect(memory.metadata).toEqual(expected);
  } finally { db.close(); }
});

it('does not re-redact stored SQLite content during an unrelated partial update', () => {
  const db = new Database(':memory:');
  try {
    const projectId = new ProjectsRepository(db).create({ name: 'Privacy update test' }).id;
    const repo = new MemoryItemsRepository(db);
    const memory = repo.create({ projectId, kind: 'manual', type: 'note', text: input().note, metadata: input() });
    const updated = repo.update(memory.id, { filesRead: ['public.ts'] });
    expect(updated!.text).toBe(expected.note);
    expect(updated!.metadata).toEqual(expected);
    expect(updated!.filesRead).toEqual(['public.ts']);
  } finally { db.close(); }
});
