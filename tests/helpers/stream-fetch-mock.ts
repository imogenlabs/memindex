import { answeringWorkerChallenge } from './worker-identity.js';

export type StreamBodyStep =
  | { chunk: string | Uint8Array; delayMs?: number }
  | { pings: number; intervalMs: number; text?: string }
  | { fail: Error; delayMs?: number }
  | { hang: true };

export interface StreamFetchScript {
  status?: number;
  headers?: Record<string, string>;
  headersDelayMs?: number;
  hangBeforeHeaders?: boolean;
  failBeforeHeaders?: Error;
  body?: StreamBodyStep[];
}

export interface StreamFetchMock {
  fetch: typeof fetch;
  calls: Array<{ url: string; init: RequestInit | undefined }>;
}

const encoder = new TextEncoder();

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

export function createStreamFetchMock(...scripts: StreamFetchScript[]): StreamFetchMock {
  const calls: StreamFetchMock['calls'] = [];

  const mockFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const script = scripts[Math.min(calls.length - 1, scripts.length - 1)];

    const lifetime = new AbortController();
    const callerSignal = init?.signal;
    const forwardAbort = () => lifetime.abort(callerSignal?.reason);
    if (callerSignal?.aborted) throw callerSignal.reason;
    callerSignal?.addEventListener('abort', forwardAbort, { once: true });
    const detach = () => callerSignal?.removeEventListener('abort', forwardAbort);

    try {
      if (script.failBeforeHeaders) throw script.failBeforeHeaders;
      if (script.hangBeforeHeaders) await waitForAbort(lifetime.signal);
      if (script.headersDelayMs) await abortableSleep(script.headersDelayMs, lifetime.signal);
    } catch (err) {
      detach();
      throw err;
    }

    const steps = script.body ?? [];
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for (const step of steps) {
            if ('chunk' in step) {
              if (step.delayMs) await abortableSleep(step.delayMs, lifetime.signal);
              controller.enqueue(typeof step.chunk === 'string' ? encoder.encode(step.chunk) : step.chunk);
            } else if ('pings' in step) {
              for (let i = 0; i < step.pings; i++) {
                await abortableSleep(step.intervalMs, lifetime.signal);
                controller.enqueue(encoder.encode(step.text ?? ': ping\n\n'));
              }
            } else if ('fail' in step) {
              if (step.delayMs) await abortableSleep(step.delayMs, lifetime.signal);
              throw step.fail;
            } else {
              await waitForAbort(lifetime.signal);
            }
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        } finally {
          detach();
        }
      },
      cancel() {
        lifetime.abort(new Error('stream cancelled by consumer'));
      },
    });

    return new Response(stream, { status: script.status ?? 200, headers: script.headers });
  };

  // Our worker answers the identity challenge before the scripted request; the scripts describe only that request.
  return { fetch: answeringWorkerChallenge(mockFetch) as typeof fetch, calls };
}

export interface LiveTimerTracker {
  liveCount(): number;
  restore(): void;
}

const OWNED_TIMER_SOURCE_PATHS = [
  '/src/shared/worker-utils.ts',
  '/src/shared/sse-reader.ts',
  '/src/servers/corpus-worker-stream.ts',
  '/src/services/worker/',
  '/tests/helpers/stream-fetch-mock.ts',
];

function scheduledByOwnedSource(): boolean {
  const frames = (new Error().stack ?? '').split('\n').slice(3);
  const microtaskBoundary = frames.findIndex((frame) => frame.includes('processTicksAndRejections'));
  const synchronousFrames = microtaskBoundary === -1 ? frames : frames.slice(0, microtaskBoundary);
  return synchronousFrames.some((frame) => OWNED_TIMER_SOURCE_PATHS.some((path) => frame.includes(path)));
}

export function trackLiveTimers(): LiveTimerTracker {
  const original = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };
  const live = new Set<unknown>();

  globalThis.setTimeout = ((handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle = original.setTimeout((...inner: unknown[]) => { live.delete(handle); handler(...inner); }, ms, ...args);
    if (scheduledByOwnedSource()) live.add(handle);
    return handle;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((handle?: Parameters<typeof clearTimeout>[0]) => {
    live.delete(handle);
    original.clearTimeout(handle);
  }) as typeof clearTimeout;
  globalThis.setInterval = ((handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle = original.setInterval(handler, ms, ...args);
    if (scheduledByOwnedSource()) live.add(handle);
    return handle;
  }) as typeof setInterval;
  globalThis.clearInterval = ((handle?: Parameters<typeof clearInterval>[0]) => {
    live.delete(handle);
    original.clearInterval(handle);
  }) as typeof clearInterval;

  return {
    liveCount: () => live.size,
    restore: () => Object.assign(globalThis, original),
  };
}
