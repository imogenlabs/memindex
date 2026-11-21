import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'fs';
import * as fs from 'fs';
import * as tagStripping from '../../src/utils/tag-stripping.js';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { HookSpool, HOOK_SPOOL_RETRY_WINDOW_MS, migrateLegacySessionEndReplay } from '../../src/shared/hook-spool.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { consumeServerOutageNotice, drainServerOutbox, holdForServer, serverOutboxFor } from '../../src/services/hooks/server-outbox.js';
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
  it('applies the shared sanitizer once per new capture before naming and writing it', () => {
    const strip = spyOn(tagStripping, 'stripMemoryTagsFromJsonStrings');
    try {
      new HookSpool(join(root, 'spool')).enqueue('observation', observation());
      holdForServer(event(), join(root, 'outbox'));
      const captures = strip.mock.calls.map(([value]) => value as { kind?: string; toolInput?: unknown; op?: string; entry?: unknown });
      expect(captures.filter(value => value.kind === 'observation' || value.toolInput !== undefined)).toHaveLength(1);
      expect(captures.filter(value => value.entry || value.op === 'event')).toHaveLength(1);
    } finally { strip.mockRestore(); }
  });

  it('writes only cleaned data to owner-only temporary files before the atomic rename', () => {
    const snapshots: Array<{ text: string; mode: number; directoryMode: number }> = [];
    const originalRename = fs.renameSync;
    const rename = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).endsWith('.tmp')) snapshots.push({
        text: readFileSync(from, 'utf8'),
        mode: statSync(from).mode & 0o777,
        directoryMode: statSync(join(String(from), '..')).mode & 0o777,
      });
      originalRename(from, to);
    });
    try {
      new HookSpool(join(root, 'spool')).enqueue('observation', observation());
      const directory = join(root, 'outbox');
      holdForServer(event(), directory);
      consumeServerOutageNotice('session', directory);
    } finally { rename.mockRestore(); }
    expect(snapshots.filter(item => item.text.includes('echo visible'))).toHaveLength(2);
    for (const item of snapshots) {
      for (const secret of [PRIVATE, KEY, PASSWORD]) expect(item.text).not.toContain(secret);
      if (process.platform !== 'win32') {
        expect(item.mode).toBe(0o600);
        expect(item.directoryMode).toBe(0o700);
      }
    }
  });

  it('finishes legacy cleanup before a competing process can replay or write captures', async () => {
    const directory = join(root, 'spool');
    mkdirSync(directory);
    const pending = join(directory, 'observation-call.json');
    writeFileSync(pending, JSON.stringify({ kind: 'observation', payload: observation(), enqueuedAtEpochMs: Date.now() }));
    const paused = join(root, 'paused');
    const release = join(root, 'release');
    const started = join(root, 'started');
    const finished = join(root, 'finished');
    const moduleUrl = new URL('../../src/shared/hook-spool.ts', import.meta.url).href;
    const first = Bun.spawn([process.execPath, '--eval', `
      import * as fs from 'fs';
      import { spyOn } from 'bun:test';
      const { HookSpool } = await import(${JSON.stringify(moduleUrl)});
      const original = fs.readFileSync;
      let paused = false;
      spyOn(fs, 'readFileSync').mockImplementation((path, ...args) => {
        const text = original(path, ...args);
        if (!paused && String(path) === ${JSON.stringify(pending)}) {
          paused = true;
          fs.writeFileSync(${JSON.stringify(paused)}, 'ready');
          while (!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
        return text;
      });
      new HookSpool(${JSON.stringify(directory)});
    `], { stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 10000 });
    const waitFor = async (path: string): Promise<void> => {
      const deadline = Date.now() + 5000;
      while (!existsSync(path) && Date.now() < deadline) await Bun.sleep(10);
      expect(existsSync(path)).toBe(true);
    };
    let second: ReturnType<typeof Bun.spawn> | undefined;
    try {
      await waitFor(paused);
      second = Bun.spawn([process.execPath, '--eval', `
        import * as fs from 'fs';
        const { HookSpool } = await import(${JSON.stringify(moduleUrl)});
        fs.writeFileSync(${JSON.stringify(started)}, 'ready');
        const spool = new HookSpool(${JSON.stringify(directory)});
        spool.enqueue('observation', ${JSON.stringify(observation())});
        await spool.drain(() => true);
        fs.writeFileSync(${JSON.stringify(finished)}, 'done');
      `], { stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 10000 });
      await waitFor(started);
      await Bun.sleep(100);
      expect(existsSync(finished)).toBe(false);
    } finally {
      writeFileSync(release, 'continue');
      expect(await first.exited).toBe(0);
      if (second) expect(await second.exited).toBe(0);
    }
    expect(existsSync(finished)).toBe(true);
    expect(readdirSync(directory).filter(name => name.endsWith('.json'))).toEqual([]);
    assertPrivateTree(directory);
  });

  it("does not let a stale reclaimer remove a new process's cleanup lock", async () => {
    const dead = Bun.spawn([process.execPath, '--eval', ''], { stdout: 'ignore', stderr: 'pipe' });
    expect(await dead.exited).toBe(0);
    const directory = join(root, 'spool');
    const lock = `${directory}.privacy-lock`;
    const oldOwner = join(lock, `owner-${dead.pid}-${'a'.repeat(12)}`);
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(oldOwner, '', { mode: 0o600 });
    mkdirSync(directory);
    const pending = join(directory, 'observation-call.json');
    writeFileSync(pending, JSON.stringify({ kind: 'observation', payload: observation(), enqueuedAtEpochMs: 123 }));
    const moduleUrl = new URL('../../src/shared/hook-spool.ts', import.meta.url).href;
    const spawnCleaner = (name: string, method: string, target: string) => Bun.spawn([process.execPath, '--eval', `
      import * as fs from 'fs';
      import { spyOn } from 'bun:test';
      const { HookSpool } = await import(${JSON.stringify(moduleUrl)});
      const method = ${JSON.stringify(method)};
      const original = fs[method];
      let paused = false;
      spyOn(fs, method).mockImplementation((...args) => {
        const result = method === 'readFileSync' ? original(...args) : undefined;
        if (!paused && String(args[0]) === ${JSON.stringify(target)}) {
          paused = true;
          fs.writeFileSync(${JSON.stringify(join(root, name + '-paused'))}, 'ready');
          while (!fs.existsSync(${JSON.stringify(join(root, name + '-release'))})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
        return method === 'readFileSync' ? result : original(...args);
      });
      new HookSpool(${JSON.stringify(directory)});
      fs.writeFileSync(${JSON.stringify(join(root, name + '-done'))}, 'done');
    `], { stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 10000 });
    const waitFor = async (name: string): Promise<void> => {
      const path = join(root, name + '-paused');
      const deadline = Date.now() + 5000;
      while (!existsSync(path) && Date.now() < deadline) await Bun.sleep(10);
      expect(existsSync(path)).toBe(true);
    };
    const first = spawnCleaner('first', 'unlinkSync', oldOwner);
    let second: ReturnType<typeof spawnCleaner> | undefined;
    try {
      await waitFor('first');
      second = spawnCleaner('second', 'readFileSync', pending);
      await waitFor('second');
      writeFileSync(join(root, 'first-release'), 'continue');
      await Bun.sleep(100);
      expect(existsSync(join(root, 'first-done'))).toBe(false);
    } finally {
      writeFileSync(join(root, 'first-release'), 'continue');
      writeFileSync(join(root, 'second-release'), 'continue');
      expect(await first.exited).toBe(0);
      if (second) expect(await second.exited).toBe(0);
    }
    expect(new HookSpool(directory).entries()).toHaveLength(1);
    expect(readdirSync(root).filter(name => name.includes('privacy-lock'))).toEqual([]);
    assertPrivateTree(directory);
  });

  it('recovers cleanup locks left by an exited process or interrupted lock creation', async () => {
    const child = Bun.spawn([process.execPath, '--eval', ''], { stdout: 'ignore', stderr: 'pipe' });
    expect(await child.exited).toBe(0);
    for (const owner of [String(child.pid), '']) {
      const directory = join(root, owner || 'empty');
      const lock = `${directory}.privacy-lock`;
      mkdirSync(lock, { mode: 0o700 });
      if (owner) writeFileSync(join(lock, `owner-${owner}-${'a'.repeat(12)}`), '', { mode: 0o600 });
      const spool = new HookSpool(directory);
      spool.enqueue('observation', observation());
      expect(existsSync(lock)).toBe(false);
      assertPrivateTree(directory);
    }
  });

  it('retries when the previous owner releases immediately after a contended acquisition', () => {
    const directory = join(root, 'spool');
    const lock = `${directory}.privacy-lock`;
    const owner = join(lock, `owner-${process.pid}-${'a'.repeat(12)}`);
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(owner, '', { mode: 0o600 });
    const originalRename = fs.renameSync;
    let released = false;
    const rename = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      try { originalRename(from, to); }
      catch (error) {
        if (String(to) === lock && !released) {
          released = true;
          unlinkSync(owner);
          rmdirSync(lock);
        }
        throw error;
      }
    });
    try { expect(new HookSpool(directory).entries()).toEqual([]); }
    finally { rename.mockRestore(); }
    expect(released).toBe(true);
    expect(existsSync(lock)).toBe(false);
    assertPrivateTree(directory);
  });

  it('retries incomplete cleanup without leaving a completion marker or lock', () => {
    const directory = join(root, 'spool');
    mkdirSync(directory);
    const pending = join(directory, 'observation-call.json');
    writeFileSync(pending, JSON.stringify({ kind: 'observation', payload: observation(), enqueuedAtEpochMs: 123 }));
    const originalRead = fs.readFileSync;
    const read = spyOn(fs, 'readFileSync').mockImplementation((path, ...args) => {
      if (String(path) === pending) throw Object.assign(new Error('locked capture'), { code: 'EACCES' });
      return originalRead(path, args[0]);
    });
    try { expect(() => new HookSpool(directory)).toThrow('locked capture'); }
    finally { read.mockRestore(); }
    expect(existsSync(join(directory, '.privacy-v1'))).toBe(false);
    expect(existsSync(`${directory}.privacy-lock`)).toBe(false);
    expect(new HookSpool(directory).entries()).toHaveLength(1);
    assertPrivateTree(directory);
  });

  it('cleans malformed legacy session-end captures before moving them into the initialized spool', () => {
    const spool = new HookSpool(join(root, 'spool'));
    const legacy = join(root, 'session-end-replay');
    mkdirSync(legacy, { mode: 0o755 });
    writeFileSync(join(legacy, 'broken.json'), `<private>${PRIVATE}</private> ${KEY}`, { mode: 0o644 });
    writeFileSync(join(legacy, 'missing-session.json'), JSON.stringify({ metadata: sensitive() }), { mode: 0o644 });
    expect(migrateLegacySessionEndReplay(spool, legacy)).toBe(0);
    expect(readdirSync(spool.corruptDirectory)).toHaveLength(2);
    assertPrivateTree(spool.directory);
  });

  it('cleans old hosted destinations when the selected destination changes', () => {
    const outbox = join(process.env.MEMINDEX_DATA_DIR!, 'state', 'server-outbox');
    for (const destination of ['old-server', 'old-project']) {
      const directory = join(outbox, destination, 'rejected');
      mkdirSync(directory, { recursive: true, mode: 0o755 });
      writeFileSync(join(directory, 'old.json'), JSON.stringify({ version: 1, entry: event(), heldAtEpochMs: 123 }));
    }
    serverOutboxFor({ serverBaseUrl: 'https://new.example.test', projectId: 'new-project' });
    assertPrivateTree(outbox);
  });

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
    const claimedSnapshots: string[] = [];
    unavailable.recordEvent = async () => {
      // Inspect the .sending file while the capture is claimed.
      claimedSnapshots.push(...readdirSync(directory).filter(name => name.endsWith('.sending')).map(name => readFileSync(join(directory, name), 'utf8')));
      throw new ServerClientError('transport', 'offline');
    };
    expect(await drainServerOutbox(unavailable, directory)).toMatchObject({ remaining: 1 });
    expect(claimedSnapshots).toHaveLength(1);
    for (const secret of [PRIVATE, KEY]) expect(claimedSnapshots[0]).not.toContain(secret);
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
