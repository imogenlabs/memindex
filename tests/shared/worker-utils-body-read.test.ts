import { afterEach, describe, expect, it } from 'bun:test';
import '../../src/shared/paths.js';
import { executeWithWorkerFallback, isWorkerFallback } from '../../src/shared/worker-utils.js';
import { identityProofFor } from '../helpers/worker-identity.js';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

describe('executeWithWorkerFallback body read (#3161)', () => {
  it('returns the worker fallback, not a thrown error, when the worker dies mid-body', async () => {
    global.fetch = (async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith('/api/readiness')) {
        return new Response('{"status":"ready"}', { status: 200 });
      }
      if (new URL(url).pathname === '/api/health') {
        return new Response(JSON.stringify({ status: 'ok', ...identityProofFor(url) }), { status: 200 });
      }
      const bodyThatDiesMidRead = new ReadableStream({
        start(controller) {
          controller.error(new Error('socket closed mid-body'));
        },
      });
      return new Response(bodyThatDiesMidRead, { status: 200 });
    }) as typeof fetch;

    const result = await executeWithWorkerFallback<string>('/api/context/inject?projects=demo', 'GET', undefined, {
      workerStartupTimeoutMs: 1_000,
      timeoutMs: 1_000,
    });

    expect(isWorkerFallback(result)).toBe(true);
    expect((result as { reason?: string }).reason).toBe('worker_body_read_failed');
  });
});
