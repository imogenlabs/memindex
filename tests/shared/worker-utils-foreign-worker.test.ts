import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { DATA_DIR, resolveDataDir } from '../../src/shared/paths.js';
import {
  __resetWorkerFailureCounterForTesting,
  clearPortCache,
  executeWithWorkerFallback,
  isWorkerFallback,
  resetWorkerUnreachableState,
} from '../../src/shared/worker-utils.js';

const originalFetch = global.fetch;
let requested: string[] = [];

function consecutiveFailures(): number {
  const statePath = join(DATA_DIR, 'state', 'hook-failures.json');
  if (!existsSync(statePath)) return 0;
  return Number((JSON.parse(readFileSync(statePath, 'utf-8')) as { consecutiveFailures?: unknown }).consecutiveFailures ?? 0);
}

function workerWritingTo(dataDir: string | undefined | 'health-fails'): void {
  global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const path = new URL(url).pathname;
    requested.push(`${(init?.method ?? 'GET').toUpperCase()} ${path}`);
    if (path === '/api/readiness') return new Response('{"status":"ready"}', { status: 200 });
    if (path === '/api/health' && dataDir === 'health-fails') throw new Error('health timed out');
    if (path === '/api/health') return new Response(JSON.stringify({ status: 'ok', pid: 4242, dataDir }), { status: 200 });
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

  it('asks a worker for its folder once per hook, even when that question fails', async () => {
    workerWritingTo('health-fails');

    await initSession();
    await initSession();

    expect(requested.filter(request => request === 'GET /api/health')).toHaveLength(1);
    expect(requested.filter(request => request === 'POST /api/sessions/init')).toHaveLength(2);
  });

  it('sends as before to a worker on our own folder, or one too old to say', async () => {
    workerWritingTo(resolveDataDir());
    expect(await initSession()).toEqual({ sessionDbId: 1, promptNumber: 1 });
    expect(requested).toContain('POST /api/sessions/init');

    clearPortCache();
    requested = [];
    workerWritingTo(undefined);
    expect(await initSession()).toEqual({ sessionDbId: 1, promptNumber: 1 });
    expect(requested).toContain('POST /api/sessions/init');
  });
});
