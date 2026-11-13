import { mock } from 'bun:test';

// Keep hook and transport doubles in this child so the suite's React is untouched.
const cells: any[] = [];
const effects: Array<() => (() => void) | void> = [];
let cursor = 0;
let mounted = true;
let updatesAfterUnmount = 0;
mock.module('react', () => ({
  useState(initial: unknown) {
    const index = cursor++;
    if (!(index in cells)) cells[index] = initial;
    return [cells[index], (next: any) => {
      if (!mounted) updatesAfterUnmount++;
      cells[index] = typeof next === 'function' ? next(cells[index]) : next;
    }];
  },
  useRef(initial: unknown) {
    const index = cursor++;
    if (!(index in cells)) cells[index] = { current: initial };
    return cells[index];
  },
  useCallback: (callback: unknown) => callback,
  useEffect(effect: () => (() => void) | void) {
    const index = cursor++;
    if (!(index in cells)) { cells[index] = true; effects.push(effect); }
  },
}));

let streamHandlers: any;
let closedStreams = 0;
mock.module('../../../../src/ui/viewer/utils/event-stream.ts', () => ({
  openEventStream: (_url: string, handlers: unknown) => {
    streamHandlers = handlers;
    return { close() { closedStreams++; } };
  },
}));

const windowEvents = new EventTarget();
const documentEvents = new EventTarget();
const listeners: Array<{ target: EventTarget; name: string; listener: EventListenerOrEventListenerObject }> = [];
function events(target: EventTarget) {
  return {
    addEventListener(name: string, listener: EventListenerOrEventListenerObject) {
      listeners.push({ target, name, listener });
      target.addEventListener(name, listener);
    },
    removeEventListener(name: string, listener: EventListenerOrEventListenerObject) {
      const index = listeners.findIndex(entry => entry.target === target && entry.name === name && entry.listener === listener);
      if (index !== -1) listeners.splice(index, 1);
      target.removeEventListener(name, listener);
    },
    dispatchEvent: target.dispatchEvent.bind(target),
  };
}
Object.assign(globalThis, events(windowEvents), {
  window: globalThis,
  document: { ...events(documentEvents), visibilityState: 'visible' },
  location: { href: 'http://viewer.invalid/', origin: 'http://viewer.invalid', hash: '' },
  sessionStorage: { getItem: () => 'a'.repeat(64) },
});

interface RequestProbe {
  signal: AbortSignal;
  headers: Headers;
  answer: (body: unknown) => void;
}
const requests: RequestProbe[] = [];
globalThis.fetch = (async (url: string, init: RequestInit) => {
  if (url !== '/api/processing-status') throw new Error(`Unexpected worker read: ${url}`);
  return await new Promise<Response>((resolve, reject) => {
    const signal = init.signal!;
    requests.push({ signal, headers: new Headers(init.headers), answer: body => resolve(Response.json(body)) });
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  });
}) as typeof fetch;
const { installViewerFetchAuth } = await import('../../../../src/ui/viewer/utils/worker-auth.ts');
installViewerFetchAuth();
const { useSSE } = await import('../../../../src/ui/viewer/hooks/useSSE.ts');

let now = 0;
let nextTimer = 1;
const timers = new Map<number, { at: number; callback: () => void; interval: number }>();
globalThis.setTimeout = ((callback: () => void, delay = 0) => {
  const id = nextTimer++;
  timers.set(id, { at: now + delay, callback, interval: 0 });
  return id;
}) as any;
globalThis.setInterval = ((callback: () => void, delay: number) => {
  const id = nextTimer++;
  timers.set(id, { at: now + delay, callback, interval: delay });
  return id;
}) as any;
globalThis.clearTimeout = globalThis.clearInterval = ((id: number) => { timers.delete(id); }) as any;

const flush = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
async function advance(ms: number) {
  const until = now + ms;
  for (;;) {
    const next = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    const [id, timer] = next;
    now = timer.at;
    if (timer.interval) timer.at += timer.interval;
    else timers.delete(id);
    timer.callback();
    await flush();
  }
  now = until;
}
function snapshot() {
  cursor = 0;
  const value = useSSE({ onItemDeleted() {}, onSessionDeleted() {}, onLiveItem() {} });
  return { isProcessing: value.isProcessing, queueDepth: value.queueDepth };
}
snapshot();
const cleanups = effects.map(effect => effect()).filter((cleanup): cleanup is () => void => typeof cleanup === 'function');
async function answer(body: unknown) { requests.at(-1)?.answer(body); await flush(); }
function unmount() { mounted = false; for (const cleanup of cleanups) cleanup(); }
const result: Record<string, unknown> = {};

switch (process.env.VIEWER_STATUS_SCENARIO) {
  case 'recover':
    await answer({ isProcessing: true, queueDepth: 7 });
    result.initial = snapshot();
    streamHandlers.onMessage('incomplete frame');
    await advance(15_000);
    await answer({ isProcessing: false, queueDepth: 0 });
    result.recovered = snapshot();
    result.authenticated = requests.length > 0 && requests.every(request => request.headers.get('X-Memindex-Secret') === 'a'.repeat(64));
    break;
  case 'events':
    await answer({ isProcessing: false, queueDepth: 0 });
    streamHandlers.onOpen();
    await answer({ isProcessing: true, queueDepth: 2 });
    result.opened = snapshot();
    streamHandlers.onError();
    streamHandlers.onMessage(JSON.stringify({ type: 'processing_status', isProcessing: true, queueDepth: 5 }));
    await answer({ isProcessing: false, queueDepth: 0 });
    result.afterOlderHttp = snapshot();
    break;
  case 'visibility':
    await answer({ isProcessing: false, queueDepth: 0 });
    document.visibilityState = 'hidden';
    await advance(15_000);
    windowEvents.dispatchEvent(new Event('focus'));
    result.hiddenRequests = requests.length;
    document.visibilityState = 'visible';
    documentEvents.dispatchEvent(new Event('visibilitychange'));
    await answer({ isProcessing: true, queueDepth: 3 });
    result.visible = snapshot();
    windowEvents.dispatchEvent(new Event('focus'));
    await answer({ isProcessing: false, queueDepth: 0 });
    result.focused = snapshot();
    break;
  case 'cleanup': {
    await advance(9_999);
    result.beforeDeadline = requests[0]?.signal.aborted ?? false;
    await advance(1);
    result.atDeadline = requests[0]?.signal.aborted ?? false;
    await advance(5_000);
    result.requestsAtNextTick = requests.length;
    const pending = requests.at(-1);
    unmount();
    await flush();
    result.abortedOnUnmount = pending?.signal.aborted ?? false;
    await advance(100_000);
    result.requestsAfterUnmount = requests.length;
    result.remainingTimers = timers.size;
    result.remainingListeners = listeners.length;
    result.updatesAfterUnmount = updatesAfterUnmount;
    result.closedStreams = closedStreams;
    break;
  }
  default: throw new Error('Unknown fixture scenario');
}
result.requests = requests.length;
if (mounted) unmount();
console.log(JSON.stringify(result));
