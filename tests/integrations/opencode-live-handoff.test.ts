import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type MemIndexCore } from '../../src/integrations/opencode-plugin/core.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { answeringWorkerChallenge } from '../helpers/worker-identity.js';

let dataDir: string;
let previousDataDir: string | undefined;
beforeEach(() => {
  previousDataDir = process.env.MEMINDEX_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), 'opencode-response-'));
  process.env.MEMINDEX_DATA_DIR = dataDir;
});
afterEach(() => {
  if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR; else process.env.MEMINDEX_DATA_DIR = previousDataDir;
  removeTree(dataDir, tmpdir());
});
const ignoredResponses: Array<{ name: string; status: number; run: (core: MemIndexCore) => Promise<unknown> }> = [
  { name: 'accepted session init', status: 200, run: core => core.captureUserPrompt('accepted-body', 'prompt') },
  { name: 'rejected session init', status: 503, run: core => core.captureUserPrompt('rejected-body', 'prompt') },
  { name: 'rejected context', status: 503, run: core => core.memoryContext('rejected-context-body') },
  { name: 'rejected search', status: 503, run: core => core.search('query') },
];
for (const { name, status, run } of ignoredResponses) {
  it(`${name} releases its unread response when the operation returns`, async () => {
    const originalFetch = globalThis.fetch;
    const originalWarn = console.warn;
    let cancelled = false;
    let calls = 0;
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('ignored worker response')); },
      cancel() { cancelled = true; },
    }), { status });
    globalThis.fetch = answeringWorkerChallenge(async () => { calls++; return response; }) as typeof fetch;
    console.warn = () => {};
    try {
      await run(createCore({ directory: '/work/response-ownership' }));
      expect(calls).toBe(1);
      expect(cancelled).toBe(true);
    } finally {
      await response.body?.cancel();
      globalThis.fetch = originalFetch;
      console.warn = originalWarn;
    }
  });
}
