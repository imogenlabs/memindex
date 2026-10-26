import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, renameSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ServerClient } from '../../src/services/hooks/server-client.js';
import {
  consumeServerOutageNotice,
  countHeldForServer,
  drainServerOutbox,
  holdForServer,
  serverOutboxFor,
  shouldHoldForServer,
} from '../../src/services/hooks/server-outbox.js';
import { ServerClientError } from '../../src/services/hooks/server-client.js';

interface Received {
  method: string;
  path: string;
  body: any;
}

// A stand-in for the hosted server that can be genuinely stopped and started
// on the same port, so "down" means connection refused, as in a real outage.
class FakeHostedServer {
  received: Received[] = [];
  status = 201;
  delayMs = 0;
  private server: ReturnType<typeof Bun.serve> | null = null;
  port = 0;

  start(): void {
    this.server = Bun.serve({
      port: this.port,
      fetch: async (req) => {
        const url = new URL(req.url);
        const body = req.method === 'POST' ? await req.json().catch(() => null) : null;
        this.received.push({ method: req.method, path: url.pathname, body });
        if (this.delayMs) await Bun.sleep(this.delayMs);
        if (this.status !== 201) return Response.json({ error: 'x' }, { status: this.status });
        if (url.pathname === '/v1/sessions/start') return Response.json({ session: { id: 'srv-1', projectId: 'p', teamId: 't', externalSessionId: null, contentSessionId: null } }, { status: 201 });
        if (url.pathname.endsWith('/end')) return Response.json({ session: { id: 'srv-1' } }, { status: 200 });
        return Response.json({ event: { id: `e${this.received.length}`, projectId: 'p', serverSessionId: null } }, { status: 201 });
      },
    });
    this.port = this.server.port;
  }

  stop(): void {
    this.server?.stop(true);
    this.server = null;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }
}

function event(n: number) {
  return {
    projectId: 'proj-1',
    contentSessionId: 'session-a',
    platformSource: 'claude-code',
    sourceType: 'hook' as const,
    eventType: 'tool_use',
    occurredAtEpoch: 1_700_000_000_000 + n,
    payload: { tool_name: 'Bash', tool_input: { command: `echo ${n}` }, tool_response: 'ok', cwd: '/w' },
  };
}

let dir: string;
let server: FakeHostedServer;
let client: ServerClient;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'memindex-outbox-'));
  server = new FakeHostedServer();
  server.start();
  client = new ServerClient({ serverBaseUrl: server.url, apiKey: 'test-key', timeoutMs: 1_000 });
});

afterEach(() => {
  server.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('server outbox', () => {
  it('holds captures made during an outage and delivers each exactly once, oldest first, when the server returns', async () => {
    server.stop();
    const failures: unknown[] = [];
    for (const n of [1, 2, 3]) {
      try {
        await client.recordEvent(event(n));
      } catch (error) {
        failures.push(error);
        expect(shouldHoldForServer(error)).toBe(true);
        holdForServer({ op: 'event', request: event(n) }, dir);
      }
    }
    expect(failures).toHaveLength(3);
    expect(countHeldForServer(dir)).toBe(3);

    // Still down: nothing is lost and nothing is sent.
    const stillDown = await drainServerOutbox(client, dir);
    expect(stillDown).toEqual({ delivered: 0, remaining: 3, rejected: 0 });

    server.start();
    const result = await drainServerOutbox(client, dir);
    expect(result).toEqual({ delivered: 3, remaining: 0, rejected: 0 });
    const sent = server.received.filter(r => r.path === '/v1/events');
    expect(sent.map(r => r.body.payload.tool_input.command)).toEqual(['echo 1', 'echo 2', 'echo 3']);
    // The resent request is the original, so the server's own de-duplication key matches it.
    expect(sent[0].body.occurredAtEpoch).toBe(event(1).occurredAtEpoch);

    const again = await drainServerOutbox(client, dir);
    expect(again.delivered).toBe(0);
    expect(server.received.filter(r => r.path === '/v1/events')).toHaveLength(3);
  });

  it('replays a held prompt and a held summary through the same routes a live hook uses', async () => {
    holdForServer({ op: 'session_start', request: { projectId: 'proj-1', externalSessionId: 'session-a', contentSessionId: 'session-a', platformSource: 'claude-code', metadata: { project: 'w', prompt: 'fix the login' } } }, dir);
    holdForServer({ op: 'summarize', request: { projectId: 'proj-1', contentSessionId: 'session-a', platformSource: 'claude-code', lastAssistantMessage: 'Done.', occurredAtEpoch: 1_700_000_000_500 } }, dir);

    const result = await drainServerOutbox(client, dir);
    expect(result.delivered).toBe(2);
    expect(server.received.map(r => r.path)).toEqual([
      '/v1/sessions/start',
      '/v1/sessions/start',
      '/v1/events',
      '/v1/sessions/srv-1/end',
    ]);
    expect(server.received[0].body.metadata.prompt).toBe('fix the login');
    expect(server.received[2].body.payload.last_assistant_message).toBe('Done.');
    expect(server.received[2].body.occurredAtEpoch).toBe(1_700_000_000_500);
  });

  it('stops at the first sign the server is still failing and keeps the rest', async () => {
    for (const n of [1, 2, 3]) holdForServer({ op: 'event', request: event(n) }, dir);
    server.status = 503;
    const result = await drainServerOutbox(client, dir);
    expect(result).toEqual({ delivered: 0, remaining: 3, rejected: 0 });
    expect(server.received).toHaveLength(1);
  });

  it('moves a capture the server refuses aside instead of retrying it forever, and keeps going', async () => {
    holdForServer({ op: 'event', request: event(1) }, dir);
    holdForServer({ op: 'event', request: event(2) }, dir);
    server.status = 400;
    const first = await drainServerOutbox(client, dir, { maxEntries: 1 });
    expect(first).toEqual({ delivered: 0, remaining: 1, rejected: 1 });
    expect(readdirSync(join(dir, 'rejected'))).toHaveLength(1);

    server.status = 201;
    const second = await drainServerOutbox(client, dir);
    expect(second).toEqual({ delivered: 1, remaining: 0, rejected: 0 });
  });

  it('sends no more than the per-hook cap so a long outage cannot stall one hook', async () => {
    for (let n = 0; n < 5; n++) holdForServer({ op: 'event', request: event(n) }, dir);
    const result = await drainServerOutbox(client, dir, { maxEntries: 2 });
    expect(result).toEqual({ delivered: 2, remaining: 3, rejected: 0 });
  });

  it('picks a capture back up when the hook sending it died part way', async () => {
    const path = holdForServer({ op: 'event', request: event(1) }, dir);
    const claimed = `${path}.sending`;
    renameSync(path, claimed);
    expect(countHeldForServer(dir)).toBe(0);

    const fresh = await drainServerOutbox(client, dir);
    expect(fresh.delivered).toBe(0);

    const old = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(claimed, old, old);
    const result = await drainServerOutbox(client, dir);
    expect(result.delivered).toBe(1);
    expect(existsSync(claimed)).toBe(false);
  });

  it('does not hold requests that can never succeed by being sent again', () => {
    expect(shouldHoldForServer(new ServerClientError('missing_api_key', 'no key'))).toBe(false);
    expect(shouldHoldForServer(new ServerClientError('http_error', 'bad', { status: 400 }))).toBe(false);
    expect(shouldHoldForServer(new ServerClientError('transport', 'refused'))).toBe(true);
    expect(shouldHoldForServer(new ServerClientError('timeout', 'slow'))).toBe(true);
    expect(shouldHoldForServer(new ServerClientError('http_error', 'busy', { status: 429 }))).toBe(true);
  });
});

describe('review findings', () => {
  it('keeps captures for each server and project apart, so none is sent to a server it was not meant for', async () => {
    const saved = process.env.MEMINDEX_DATA_DIR;
    process.env.MEMINDEX_DATA_DIR = dir;
    try {
      const a = serverOutboxFor({ serverBaseUrl: 'https://memindex.ai', projectId: 'proj-1' });
      const otherServer = serverOutboxFor({ serverBaseUrl: 'https://elsewhere.example', projectId: 'proj-1' });
      const otherProject = serverOutboxFor({ serverBaseUrl: 'https://memindex.ai/', projectId: 'proj-2' });
      expect(new Set([a, otherServer, otherProject]).size).toBe(3);
      expect(serverOutboxFor({ serverBaseUrl: 'https://MemIndex.ai/', projectId: 'proj-1' })).toBe(a);
      expect(serverOutboxFor({ serverBaseUrl: 'https://example.com/Primary', projectId: 'proj-1' }))
        .not.toBe(serverOutboxFor({ serverBaseUrl: 'https://example.com/primary', projectId: 'proj-1' }));

      holdForServer({ op: 'event', request: event(1) }, a);
      const result = await drainServerOutbox(client, otherServer);
      expect(result.delivered).toBe(0);
      expect(server.received).toHaveLength(0);
      expect(countHeldForServer(a)).toBe(1);
    } finally {
      if (saved === undefined) delete process.env.MEMINDEX_DATA_DIR;
      else process.env.MEMINDEX_DATA_DIR = saved;
    }
  });

  it('gives the first held request a live request\'s time and the rest only what is left of the budget', async () => {
    for (const n of [1, 2, 3]) holdForServer({ op: 'event', request: event(n) }, dir);
    server.delayMs = 800;
    const patientClient = new ServerClient({ serverBaseUrl: server.url, apiKey: 'test-key', timeoutMs: 30_000 });
    const started = Date.now();
    const result = await drainServerOutbox(patientClient, dir, { budgetMs: 300 });
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(result).toEqual({ delivered: 1, remaining: 2, rejected: 0 });
  });

  it('keeps moving when the server stays slower than the whole drain budget', async () => {
    for (const n of [1, 2]) holdForServer({ op: 'event', request: event(n) }, dir);
    server.delayMs = 2_000;
    const patientClient = new ServerClient({ serverBaseUrl: server.url, apiKey: 'test-key', timeoutMs: 30_000 });
    expect((await drainServerOutbox(patientClient, dir, { budgetMs: 1_500 })).delivered).toBe(1);
    expect((await drainServerOutbox(patientClient, dir, { budgetMs: 1_500 })).delivered).toBe(1);
    expect(countHeldForServer(dir)).toBe(0);
  }, 20_000);

  it('resumes a summary where the last hook stopped, so a slow server cannot block the outbox', async () => {
    holdForServer({ op: 'summarize', request: { projectId: 'proj-1', contentSessionId: 's', platformSource: 'claude-code', lastAssistantMessage: 'x', occurredAtEpoch: 1 } }, dir);
    holdForServer({ op: 'event', request: event(9) }, dir);
    server.delayMs = 400;
    const patientClient = new ServerClient({ serverBaseUrl: server.url, apiKey: 'test-key', timeoutMs: 30_000 });
    let delivered = 0;
    for (let hook = 0; hook < 4 && delivered < 2; hook++) {
      delivered += (await drainServerOutbox(patientClient, dir, { budgetMs: 1_000 })).delivered;
    }
    expect(delivered).toBe(2);
    expect(server.received.filter(r => r.path === '/v1/sessions/start')).toHaveLength(1);
    expect(server.received.filter(r => r.path.endsWith('/end')).length).toBeGreaterThanOrEqual(1);
  });

  it('does not let a second hook take back a capture that is being sent, however old the capture is', async () => {
    const path = holdForServer({ op: 'event', request: event(1) }, dir);
    const old = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(path, old, old);
    server.delayMs = 300;
    const first = drainServerOutbox(client, dir, { budgetMs: 2_000 });
    await Bun.sleep(100);
    const second = await drainServerOutbox(client, dir, { budgetMs: 2_000 });
    expect((await first).delivered).toBe(1);
    expect(second.delivered).toBe(0);
    expect(server.received.filter(r => r.path === '/v1/events')).toHaveLength(1);
  });
});

describe('privacy', () => {
  it('never writes private text to disk while a capture is held', () => {
    const path = holdForServer({ op: 'session_start', request: { projectId: 'proj-1', contentSessionId: 's', metadata: { project: 'w', prompt: 'deploy with <private>hunter2</private> now' } } }, dir);
    holdForServer({ op: 'event', request: { ...event(1), payload: { tool_name: 'Bash', tool_input: { command: 'echo <private>token-123</private>' } } } }, dir);
    const written = readdirSync(dir).filter(n => n.endsWith('.json')).map(n => readFileSync(join(dir, n), 'utf-8')).join('\n');
    expect(written).not.toContain('hunter2');
    expect(written).not.toContain('token-123');
    expect(readFileSync(path, 'utf-8')).toContain('deploy with');
  });
});

describe('server outage notice', () => {
  it('tells the user once per session while captures are held, with the count', () => {
    expect(consumeServerOutageNotice('s1', dir)).toBeNull();
    holdForServer({ op: 'event', request: event(1) }, dir);
    holdForServer({ op: 'event', request: event(2) }, dir);

    const notice = consumeServerOutageNotice('s1', dir);
    expect(notice).toContain("can't reach your hosted memory server");
    expect(notice).toContain('2 captures');
    expect(consumeServerOutageNotice('s1', dir)).toBeNull();
    expect(consumeServerOutageNotice('s2', dir)).toContain('2 captures');
  });

  it('starts over after everything held has been delivered', async () => {
    holdForServer({ op: 'event', request: event(1) }, dir);
    expect(consumeServerOutageNotice('s1', dir)).not.toBeNull();
    await drainServerOutbox(client, dir);

    holdForServer({ op: 'event', request: event(2) }, dir);
    expect(consumeServerOutageNotice('s1', dir)).toContain('1 capture from this computer is saved');
  });
});
