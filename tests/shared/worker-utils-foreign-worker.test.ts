import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { join } from 'path';
import { resolveDataDir } from '../../src/shared/paths.js';
import { clearPortCache, executeWithWorkerFallback, isWorkerFallback } from '../../src/shared/worker-utils.js';

const originalFetch = global.fetch;
let requested: string[] = [];

function workerWritingTo(dataDir: string | undefined): void {
  global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const path = new URL(url).pathname;
    requested.push(`${(init?.method ?? 'GET').toUpperCase()} ${path}`);
    if (path === '/api/readiness') return new Response('{"status":"ready"}', { status: 200 });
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

beforeEach(() => {
  requested = [];
  clearPortCache();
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
