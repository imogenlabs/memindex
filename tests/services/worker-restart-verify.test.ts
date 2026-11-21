import { describe, it, expect, beforeEach, afterEach, mock } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { verifyRestartedWorker, getCurrentWorkerPid } from '../../src/services/restart-verify.js';
import { clearPortCache } from '../../src/shared/worker-utils.js';

const EXPECTED_VERSION = '13.5.5-test';
const OLD_PID = 11111;
const NEW_PID = 22222;
const PORT = 45678;

const fetchLog: Array<{ url: string; method: string }> = [];

let healthResponder: (callIndex: number) =>
  | { pid?: number; version?: string }
  | { status: number; body: { pid?: number; version?: string } }
  | 'unreachable';

function installFetchMock(): void {
  fetchLog.length = 0;
  let callIndex = 0;
  global.fetch = mock((url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === 'string' ? url : url.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    fetchLog.push({ url: u, method });

    if (u.endsWith('/api/readiness')) return Promise.resolve(Response.json({ status: 'ready' }));

    const scripted = healthResponder(callIndex++);
    if (scripted === 'unreachable') {
      return Promise.reject(new Error('connect ECONNREFUSED'));
    }
    const status = 'body' in scripted ? scripted.status : 200;
    const body = 'body' in scripted ? scripted.body : scripted;
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(JSON.stringify(body)),
      json: () => Promise.resolve(body),
    } as unknown as Response);
  }) as unknown as typeof fetch;
}

const FAST = { pollIntervalMs: 10, requestTimeoutMs: 100 };
const DEADLINE_MS = 300;

async function supportsIpv6Loopback(): Promise<boolean> {
  const probe = http.createServer();
  return new Promise((resolve, reject) => {
    probe.once('error', (error: NodeJS.ErrnoException) => {
      probe.close(() => undefined);
      if (['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT'].includes(error.code ?? '')) {
        resolve(false);
      } else {
        reject(error);
      }
    });
    probe.listen(0, '::1', () => {
      probe.close(error => error ? reject(error) : resolve(true));
    });
  });
}

const ipv6LoopbackSupported = await supportsIpv6Loopback();

describe('verifyRestartedWorker — restart must prove itself', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    installFetchMock();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('succeeds when health flips to the new pid with the expected version', async () => {
    healthResponder = i =>
      i === 0
        ? { pid: OLD_PID, version: EXPECTED_VERSION }
        : { pid: NEW_PID, version: EXPECTED_VERSION };

    const result = await verifyRestartedWorker(PORT, OLD_PID, EXPECTED_VERSION, DEADLINE_MS, FAST);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pid).toBe(NEW_PID);
      expect(result.version).toBe(EXPECTED_VERSION);
    }
    expect(fetchLog.length).toBeGreaterThanOrEqual(2);
    expect(fetchLog.every(c => /\/api\/(health|readiness)$/.test(c.url) && c.method === 'GET')).toBe(true);
    expect(fetchLog.some(c => c.url.endsWith('/api/readiness'))).toBe(true);
  });

  it('succeeds when health answers 503 (degraded) but reports the new pid and expected version', async () => {
    healthResponder = () => ({ status: 503, body: { pid: NEW_PID, version: EXPECTED_VERSION } });

    const result = await verifyRestartedWorker(PORT, OLD_PID, EXPECTED_VERSION, DEADLINE_MS, FAST);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pid).toBe(NEW_PID);
      expect(result.version).toBe(EXPECTED_VERSION);
    }
  });

  it('succeeds on version alone when no previous worker existed (oldPid null)', async () => {
    healthResponder = () => ({ pid: NEW_PID, version: EXPECTED_VERSION });

    const result = await verifyRestartedWorker(PORT, null, EXPECTED_VERSION, DEADLINE_MS, FAST);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pid).toBe(NEW_PID);
      expect(result.version).toBe(EXPECTED_VERSION);
    }
  });

  it('fails when health keeps returning the stale (old) pid', async () => {
    healthResponder = () => ({ pid: OLD_PID, version: EXPECTED_VERSION });

    const result = await verifyRestartedWorker(PORT, OLD_PID, EXPECTED_VERSION, DEADLINE_MS, FAST);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.lastObserved).toContain(String(OLD_PID));
      expect(result.lastPollSawHealth).toBe(true);
    }
  });

  it('fails when the new worker reports the wrong version', async () => {
    healthResponder = () => ({ pid: NEW_PID, version: '0.0.1-stale' });

    const result = await verifyRestartedWorker(PORT, OLD_PID, EXPECTED_VERSION, DEADLINE_MS, FAST);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.lastObserved).toContain('0.0.1-stale');
      expect(result.lastPollSawHealth).toBe(true);
    }
  });

  it('fails on timeout when health is unreachable, reporting the connection error', async () => {
    healthResponder = () => 'unreachable';

    const start = Date.now();
    const result = await verifyRestartedWorker(PORT, OLD_PID, EXPECTED_VERSION, DEADLINE_MS, FAST);
    const elapsed = Date.now() - start;

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.lastObserved).toContain('connection error');
      expect(result.lastObserved).toContain('ECONNREFUSED');
      expect(result.lastPollSawHealth).toBe(false);
    }
    expect(elapsed).toBeLessThan(DEADLINE_MS + 1000);
  });
});

describe('getCurrentWorkerPid — old-pid capture before shutdown', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    installFetchMock();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('returns the running worker pid from /api/health', async () => {
    healthResponder = () => ({ pid: OLD_PID, version: EXPECTED_VERSION });
    expect(await getCurrentWorkerPid(PORT, 100)).toBe(OLD_PID);
  });

  it('returns null when no worker is reachable', async () => {
    healthResponder = () => 'unreachable';
    expect(await getCurrentWorkerPid(PORT, 100)).toBeNull();
  });
});

describe('restart verification against an IPv6 worker host', () => {
  const originalHost = process.env.MEMINDEX_WORKER_HOST;
  let server: http.Server | null = null;

  afterEach(async () => {
    if (originalHost === undefined) delete process.env.MEMINDEX_WORKER_HOST;
    else process.env.MEMINDEX_WORKER_HOST = originalHost;
    clearPortCache();
    await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  it.skipIf(!ipv6LoopbackSupported)('reads the pid of a worker listening on ::1', async () => {
    server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ pid: OLD_PID, version: EXPECTED_VERSION }));
    });
    await new Promise<void>(resolve => server!.listen(0, '::1', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    process.env.MEMINDEX_WORKER_HOST = '::1';
    clearPortCache();

    expect(await getCurrentWorkerPid(port, 2000)).toBe(OLD_PID);
  });
});
