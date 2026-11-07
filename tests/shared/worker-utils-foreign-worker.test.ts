import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { DATA_DIR, resolveDataDir } from '../../src/shared/paths.js';
import {
  __resetWorkerFailureCounterForTesting,
  clearPortCache,
  executeWithWorkerFallback,
  isWorkerFallback,
  resetWorkerUnreachableState,
} from '../../src/shared/worker-utils.js';
import { identityProofFor } from '../helpers/worker-identity.js';

const originalFetch = global.fetch;
let requested: string[] = [];
let sentSecret: string[] = [];

function consecutiveFailures(): number {
  const statePath = join(DATA_DIR, 'state', 'hook-failures.json');
  if (!existsSync(statePath)) return 0;
  return Number((JSON.parse(readFileSync(statePath, 'utf-8')) as { consecutiveFailures?: unknown }).consecutiveFailures ?? 0);
}

type Proof = 'ours' | 'none' | 'wrong';

function workerWritingTo(dataDir: string | undefined | 'health-fails', proof: Proof = 'ours'): void {
  global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const path = new URL(url).pathname;
    requested.push(`${(init?.method ?? 'GET').toUpperCase()} ${path}`);
    const secret = new Headers(init?.headers).get('X-Memindex-Secret');
    if (secret !== null) sentSecret.push(`${(init?.method ?? 'GET').toUpperCase()} ${path}`);
    if (path === '/api/readiness') return new Response('{"status":"ready"}', { status: 200 });
    if (path === '/api/health' && dataDir === 'health-fails') throw new Error('health timed out');
    if (path === '/api/health') {
      const answer = proof === 'ours' ? identityProofFor(url) : proof === 'wrong' ? { proof: 'ab'.repeat(32) } : {};
      return new Response(JSON.stringify({ status: 'ok', pid: 4242, dataDir, version: '1.4.0', ...answer }), { status: 200 });
    }
    return new Response('{"sessionDbId":1,"promptNumber":1}', { status: 200 });
  }) as typeof fetch;
}

async function initSession() {
  return executeWithWorkerFallback('/api/sessions/init', 'POST', { contentSessionId: 's1', prompt: 'hello' }, {
    workerStartupTimeoutMs: 1_000,
    timeoutMs: 1_000,
  });
}

beforeEach(async () => {
  requested = [];
  sentSecret = [];
  clearPortCache();
  resetWorkerUnreachableState();
  await __resetWorkerFailureCounterForTesting();
});

afterEach(() => {
  global.fetch = originalFetch;
  clearPortCache();
});

describe('hooks and a worker that writes to another data folder', () => {
  it('falls back without sending when the worker writes somewhere else', async () => {
    workerWritingTo(join(resolveDataDir(), 'not-ours', '.memindex'));

    const result = await initSession();

    expect(isWorkerFallback(result)).toBe(true);
    expect((result as { reason?: string }).reason).toBe('worker_foreign_data_dir');
    expect(requested).not.toContain('POST /api/sessions/init');
  });

  it('counts a foreign worker as an outage, so the next session is told', async () => {
    workerWritingTo(join(resolveDataDir(), 'not-ours', '.memindex'));
    expect(consecutiveFailures()).toBe(0);

    await initSession();

    expect(consecutiveFailures()).toBe(1);
  });

  it('asks a worker for its folder once per hook, and sends nothing when that question fails', async () => {
    workerWritingTo('health-fails');

    await initSession();
    await initSession();

    expect(requested.filter(request => request === 'GET /api/health')).toHaveLength(3);
    expect(requested).not.toContain('POST /api/sessions/init');
    expect(sentSecret).toEqual([]);
  });

  it('sends as before to a worker on our own folder, or one too old to name its folder', async () => {
    workerWritingTo(resolveDataDir());
    expect(await initSession()).toEqual({ sessionDbId: 1, promptNumber: 1 });
    expect(requested).toContain('POST /api/sessions/init');
    expect(sentSecret).toEqual(['POST /api/sessions/init']);

    clearPortCache();
    requested = [];
    workerWritingTo(undefined);
    expect(await initSession()).toEqual({ sessionDbId: 1, promptNumber: 1 });
    expect(requested).toContain('POST /api/sessions/init');
  });

  it('asks for the folder and the proof in one request, so a hook pays no extra round trip', async () => {
    workerWritingTo(resolveDataDir());
    await initSession();
    expect(requested.filter(request => request === 'GET /api/health')).toHaveLength(1);
  });
});

describe('hooks and a listener that cannot prove it is our worker', () => {
  for (const proof of ['none', 'wrong'] as const) {
    it(`sends it neither the secret nor the hook data (${proof === 'none' ? 'no proof' : 'a wrong proof'})`, async () => {
      workerWritingTo(resolveDataDir(), proof);

      const result = await initSession();

      expect(isWorkerFallback(result)).toBe(true);
      expect((result as { reason?: string }).reason).toBe('worker_unverified');
      expect(requested).not.toContain('POST /api/sessions/init');
      expect(sentSecret).toEqual([]);
    });
  }

  it('counts it as an outage, so the next session is told', async () => {
    workerWritingTo(resolveDataDir(), 'none');
    expect(consecutiveFailures()).toBe(0);

    await initSession();

    expect(consecutiveFailures()).toBe(1);
  });

  it('refuses a proof made with the secret of another data folder', async () => {
    const otherDataDir = join(resolveDataDir(), 'someone-else', '.memindex');
    mkdirSync(otherDataDir, { recursive: true });
    global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const path = new URL(url).pathname;
      requested.push(`${(init?.method ?? 'GET').toUpperCase()} ${path}`);
      if (new Headers(init?.headers).get('X-Memindex-Secret') !== null) sentSecret.push(path);
      if (path === '/api/readiness') return new Response('{"status":"ready"}', { status: 200 });
      if (path === '/api/health') {
        return new Response(JSON.stringify({ status: 'ok', version: '1.4.0', ...identityProofFor(url, otherDataDir) }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const result = await initSession();

    expect((result as { reason?: string }).reason).toBe('worker_unverified');
    expect(sentSecret).toEqual([]);
  });
});
