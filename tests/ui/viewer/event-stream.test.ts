import { afterEach, describe, expect, it } from 'bun:test';
import { openEventStream } from '../../../src/ui/viewer/utils/event-stream.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function watch(chunksOrStatus: string[] | number, withRefused = true) {
  const calls: string[] = [];
  let requested: RequestInit | undefined;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    requested = init;
    if (typeof chunksOrStatus === 'number') return new Response('no', { status: chunksOrStatus });
    return new Response(streamOf(chunksOrStatus), { status: 200 });
  }) as typeof fetch;
  let settle!: () => void;
  const finished = new Promise<void>(resolve => { settle = resolve; });
  const handle = openEventStream('/stream', {
    onOpen: () => calls.push('open'),
    onMessage: data => calls.push(`message:${data}`),
    onError: () => { calls.push('error'); settle(); },
    ...(withRefused ? { onRefused: () => { calls.push('refused'); settle(); } } : {}),
  });
  return { calls, finished, handle, requested: () => requested };
}

describe('openEventStream', () => {
  it('asks for an event stream and passes each event once, across chunk boundaries and CRLF line ends', async () => {
    const run = watch(['data: {"a":1}\r\n\r\nda', 'ta: first\ndata: second\n', '\n: comment only\n\n']);
    await run.finished;
    expect(run.requested()?.headers).toEqual({ Accept: 'text/event-stream' });
    // The stream closing on its own is an error, so the caller reconnects.
    expect(run.calls).toEqual(['open', 'message:{"a":1}', 'message:first\nsecond', 'error']);
  });

  it('stops on 401 without reporting an error when the caller handles refusal', async () => {
    const run = watch(401);
    await run.finished;
    expect(run.calls).toEqual(['refused']);
  });

  it('reports an error for a refused stream when the caller does not handle refusal', async () => {
    const run = watch(401, false);
    await run.finished;
    expect(run.calls).toEqual(['error']);
  });

  it('reports an error when the worker answers with a failure status', async () => {
    const run = watch(503);
    await run.finished;
    expect(run.calls).toEqual(['error']);
  });

  it('stays quiet after the caller closes it', async () => {
    let aborted = false;
    globalThis.fetch = ((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('aborted', 'AbortError')); });
    })) as typeof fetch;
    const calls: string[] = [];
    const handle = openEventStream('/stream', {
      onOpen: () => calls.push('open'), onMessage: () => calls.push('message'), onError: () => calls.push('error'),
    });
    handle.close();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(aborted).toBe(true);
    expect(calls).toEqual([]);
  });
});
