import { test, expect } from 'bun:test';
import { createServer } from 'node:http';
import { FIELD_OPTIMIZE_TIMEOUT_MS, optimizeField } from '../../src/services/worker/field-optimizer.js';
import { OpenRouterProvider } from '../../src/services/worker/OpenRouterProvider.js';

test('field deadline cancels real OpenRouter fetch and prevents retries', async () => {
  let requests = 0;
  let disconnected = false;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    fetch(req) {
      requests++;
      req.signal.addEventListener('abort', () => { disconnected = true; });
      return new Promise<Response>(() => {});
    },
  });
  const address = { port: server.port };
  const nativeTimeout = globalThis.setTimeout;
  const priorLlmTimeout = process.env.MEMINDEX_LLM_TIMEOUT_MS;
  process.env.MEMINDEX_LLM_TIMEOUT_MS = '1000';
  globalThis.setTimeout = ((fn: any, ms: number, ...args: any[]) =>
    nativeTimeout(fn, ms === FIELD_OPTIMIZE_TIMEOUT_MS ? 100 : ms, ...args)) as typeof setTimeout;
  const provider = new OpenRouterProvider({} as any, {} as any);
  const raw = JSON.stringify({ oldString: 'a', newString: 'b', content: 'x'.repeat(20_000) });
  let signal: AbortSignal | undefined;
  try {
    const result = await optimizeField(raw, (text, budget, abortSignal) => {
      signal = abortSignal;
      return (provider as any).compressField(text, budget, {
        apiKey: 'fixture-not-a-secret', model: 'fixture',
        apiUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
      }, abortSignal);
    }, { sessionDbId: 0, field: 'outcome', toolName: 'Edit' });
    await new Promise(resolve => nativeTimeout(resolve, 450));
    expect(result).toBe(raw);
    expect(signal?.aborted).toBe(true);
    expect(requests).toBe(1);
    expect(disconnected).toBe(true);
  } finally {
    globalThis.setTimeout = nativeTimeout;
    if (priorLlmTimeout === undefined) delete process.env.MEMINDEX_LLM_TIMEOUT_MS;
    else process.env.MEMINDEX_LLM_TIMEOUT_MS = priorLlmTimeout;
    server.stop(true);
  }
}, 5000);

test('a field deadline longer than MEMINDEX_LLM_TIMEOUT_MS governs the OpenRouter request (#4134)', async () => {
  const server = createServer((req, res) => {
    req.resume();
    const reply = setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'condensed by the model' } }] }));
    }, 1200);
    res.on('close', () => clearTimeout(reply));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const originalLlmTimeout = process.env.MEMINDEX_LLM_TIMEOUT_MS;
  process.env.MEMINDEX_LLM_TIMEOUT_MS = '600';
  const provider = new OpenRouterProvider({} as any, {} as any);
  const config = {
    apiKey: 'fixture-not-a-secret', model: 'fixture',
    apiUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
  };
  const raw = JSON.stringify({ content: 'x'.repeat(20_000) });
  const context = { sessionDbId: 0, field: 'outcome' };
  try {
    const condensed = await optimizeField(raw, (text, budget, signal, deadlineMs) =>
      (provider as any).compressField(text, budget, config, signal, deadlineMs), context, undefined, 3000);
    expect(String(condensed)).toContain('condensed by the model');

    const withoutForwardedDeadline = await optimizeField(raw, (text, budget, signal) =>
      (provider as any).compressField(text, budget, config, signal), context, undefined, 3000);
    expect(String(withoutForwardedDeadline)).toContain('condensed by the model');
  } finally {
    if (originalLlmTimeout === undefined) delete process.env.MEMINDEX_LLM_TIMEOUT_MS;
    else process.env.MEMINDEX_LLM_TIMEOUT_MS = originalLlmTimeout;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 10_000);
