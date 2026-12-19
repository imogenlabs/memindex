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

it('OpenCode capture POSTs opt out of connection reuse, so a lost reply cannot resend them', async () => {
  const originalFetch = globalThis.fetch;
  const posts: Array<{ route: string; keepalive: boolean | undefined }> = [];
  globalThis.fetch = answeringWorkerChallenge(async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push({ route: new URL(String(url)).pathname, keepalive: init.keepalive });
    return Response.json({ ok: true });
  }) as typeof fetch;
  try {
    const core = createCore({ directory: '/work/no-replay' });
    await core.captureUserPrompt('no-replay', 'prompt');
    await core.captureTool({ tool: 'read', sessionID: 'no-replay', output: 'result' });
    await core.captureSummary('no-replay', { lastAssistantMessage: 'summary' });
    expect(posts).toEqual([
      { route: '/api/sessions/init', keepalive: false },
      { route: '/api/sessions/observations', keepalive: false },
      { route: '/api/sessions/summarize', keepalive: false },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
