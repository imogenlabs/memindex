import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { HookSpool, HOOK_SPOOL_RETRY_WINDOW_MS } from '../../src/shared/hook-spool.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { consumeServerOutageNotice, countHeldForServer, drainServerOutbox, holdForServer, serverOutboxFor } from '../../src/services/hooks/server-outbox.js';
import { ServerClient, ServerClientError } from '../../src/services/hooks/server-client.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';

const PRIVATE = 'spool-private-fixture';
const KEY = `sk-${'SpoolFixture123'.repeat(3)}`;
const PASSWORD = 'spoolPassword123';
const sensitive = () => ({
  command: `echo visible <private>${PRIVATE}</private> ${KEY}`,
  nested: [{ password: PASSWORD, note: '  preserve whitespace\n' }],
});
const clean = () => ({
  command: "echo visible  <redacted type='openai_key'/>",
  nested: [{ password: "<redacted type='generic_password'/>", note: '  preserve whitespace\n' }],
});
const observation = () => ({ contentSessionId: 'session', platformSource: 'claude', toolName: 'Bash', toolInput: sensitive(), toolResponse: sensitive(), toolUseId: 'call' });
const event = () => ({ op: 'event' as const, request: { projectId: 'project', contentSessionId: 'session', sourceType: 'hook' as const, eventType: 'tool_use', occurredAtEpoch: 123, payload: sensitive() } });
let root: string;
const envKeys = ['MEMINDEX_DATA_DIR', 'MEMINDEX_REDACT_ENABLED', 'MEMINDEX_REDACT_GENERIC_ENABLED', 'MEMINDEX_REDACT_DISABLED_BUILTINS'] as const;
let saved: Array<string | undefined>;

beforeEach(() => {
  saved = envKeys.map(key => process.env[key]);
  root = mkdtempSync(join(tmpdir(), 'spool-privacy-'));
  process.env.MEMINDEX_DATA_DIR = join(root, 'data');
  process.env.MEMINDEX_REDACT_ENABLED = 'true';
  process.env.MEMINDEX_REDACT_GENERIC_ENABLED = 'true';
  process.env.MEMINDEX_REDACT_DISABLED_BUILTINS = '';
  _resetRedactionConfigCache();
});
afterEach(() => {
  envKeys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
  _resetRedactionConfigCache();
  removeTree(root, tmpdir());
});

// Scan every file, including temporary files, claimed captures and archives.
function assertPrivateTree(directory: string): void {
  if (process.platform !== 'win32') expect(statSync(directory).mode & 0o777).toBe(0o700);
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) { assertPrivateTree(path); continue; }
    const text = readFileSync(path, 'utf8');
    for (const secret of [PRIVATE, KEY, PASSWORD]) expect(text).not.toContain(secret);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  }
}

const client = () => new ServerClient({ serverBaseUrl: 'http://127.0.0.1:1', apiKey: 'fixture' });

describe('disk capture privacy', () => {
  it('cleans local observations before writing pending files and preserves caller data', () => {
    const spool = new HookSpool(join(root, 'spool'));
    const input = observation();
    const path = spool.enqueue('observation', input);
    expect(JSON.parse(readFileSync(path, 'utf8')).payload).toEqual({ ...input, toolInput: clean(), toolResponse: clean() });
    expect(input).toEqual(observation());
    assertPrivateTree(spool.directory);
  });

  it('keeps failed local captures clean when they expire', async () => {
    const spool = new HookSpool(join(root, 'spool'));
    const path = spool.enqueue('observation', observation(), Date.now() - HOOK_SPOOL_RETRY_WINDOW_MS - 1000);
    expect(await spool.drain(() => false)).toMatchObject({ expired: 1 });
    expect(existsSync(join(spool.expiredDirectory, basename(path)))).toBe(true);
    assertPrivateTree(spool.directory);
  });

  it('cleans every local capture kind through the disk boundary', () => {
    const spool = new HookSpool(join(root, 'spool'));
    spool.enqueue('file_edit', observation());
    spool.enqueue('summarize', { contentSessionId: 'session', platformSource: 'claude', lastAssistantMessage: sensitive().command });
    spool.enqueue('advisor_calls', { contentSessionId: 'session', platformSource: 'claude', calls: [{ toolUseId: 'advisor', advice: sensitive().command, occurredAtEpoch: 123 }] });
    spool.enqueue('session_end', { contentSessionId: `<private>${PRIVATE}</private>session`, platformSource: 'claude' });
    expect(spool.entries()).toHaveLength(4);
    assertPrivateTree(spool.directory);
  });

  it('cleans hosted captures and the outage notice before writing', () => {
    const directory = serverOutboxFor({ serverBaseUrl: 'https://example.test', projectId: 'project' });
    const input = event();
    const path = holdForServer(input, directory);
    expect(JSON.parse(readFileSync(path, 'utf8')).entry.request.payload).toEqual(clean());
    expect(input).toEqual(event());
    holdForServer({ op: 'session_start', request: { projectId: 'project', metadata: sensitive() } }, directory);
    holdForServer({ op: 'summarize', request: { projectId: 'project', contentSessionId: 'session', platformSource: 'claude', lastAssistantMessage: sensitive().command, occurredAtEpoch: 123 } }, directory);
    expect(consumeServerOutageNotice('session', directory)).not.toBeNull();
    assertPrivateTree(join(process.env.MEMINDEX_DATA_DIR!, 'state', 'server-outbox'));
  });

  it('keeps refused hosted captures clean in rejected files', async () => {
    const directory = join(root, 'outbox');
    const path = holdForServer(event(), directory);
    const refusing = client();
    refusing.recordEvent = async () => { throw new ServerClientError('http_error', 'refused', { status: 400 }); };
    expect(await drainServerOutbox(refusing, directory)).toMatchObject({ rejected: 1 });
    expect(existsSync(join(directory, 'rejected', basename(path)))).toBe(true);
    assertPrivateTree(directory);
  });

  it('cleans hosted summary progress even when a server returns sensitive text', async () => {
    const directory = join(root, 'outbox');
    holdForServer({ op: 'summarize', request: { projectId: 'project', contentSessionId: 'session', platformSource: 'claude', lastAssistantMessage: 'visible', occurredAtEpoch: 123 } }, directory);
    const unavailable = client();
    unavailable.startSession = async () => ({ session: { id: `<private>${PRIVATE}</private>${KEY}` } } as any);
    unavailable.recordEvent = async () => {
      // The .sending file exists while the capture is claimed.
      assertPrivateTree(directory);
      throw new ServerClientError('transport', 'offline');
    };
    expect(await drainServerOutbox(unavailable, directory)).toMatchObject({ remaining: 1 });
    assertPrivateTree(directory);
  });
});

for (const kind of ['local', 'hosted'] as const) {
  describe(`${kind} legacy capture cleanup`, () => {
    it('cleans pending and archived JSON, removes unreadable and interrupted files, and repairs permissions', async () => {
      const directory = join(root, kind);
      mkdirSync(directory, { mode: 0o755 });
      const pending = kind === 'local'
        ? { kind: 'observation', payload: observation(), enqueuedAtEpochMs: 123 }
        : { version: 1, entry: event(), heldAtEpochMs: 123 };
      const filename = kind === 'local' ? 'observation-call.json' : '000000000000123-event-fixture.json';
      for (const folder of ['', 'expired', 'corrupt', 'rejected']) {
        mkdirSync(join(directory, folder), { recursive: true });
        writeFileSync(join(directory, folder, filename), JSON.stringify(pending), { mode: 0o644 });
        writeFileSync(join(directory, folder, 'broken.json'), `{${PRIVATE} ${KEY}`);
        writeFileSync(join(directory, folder, '.interrupted.tmp'), JSON.stringify(pending));
      }
      chmodSync(directory, 0o755);
      const claimed = join(directory, `${filename}.sending`);
      if (kind === 'hosted') writeFileSync(claimed, JSON.stringify(pending));
      // A read/drain must migrate even when no new capture is enqueued.
      if (kind === 'local') new HookSpool(directory).entries();
      else expect(await drainServerOutbox(client(), directory, { maxEntries: 0 })).toMatchObject({ remaining: 1 });
      const cleaned = JSON.parse(readFileSync(join(directory, filename), 'utf8'));
      expect(kind === 'local' ? cleaned.enqueuedAtEpochMs : cleaned.heldAtEpochMs).toBe(123);
      expect(kind === 'local' ? cleaned.payload.toolInput : cleaned.entry.request.payload).toEqual(clean());
      expect(existsSync(join(directory, 'broken.json'))).toBe(false);
      expect(existsSync(join(directory, '.interrupted.tmp'))).toBe(false);
      if (kind === 'hosted') expect(existsSync(claimed)).toBe(true);
      assertPrivateTree(directory);
    });
  });
}
