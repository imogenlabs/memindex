import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
    useRef: (value: unknown) => ({ current: value }),
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
    useEffect: () => {},
  };
});

const SECRET = 'a'.repeat(64);
const STORAGE_KEY = 'memindex-worker-secret';

function browser(hash = '') {
  const location = new URL(`http://localhost:38777/viewer?project=test${hash}`);
  const storage = new Map<string, string>();
  const replaceState = vi.fn((_state: unknown, _title: string, url: string) => {
    location.href = new URL(url, location).href;
  });
  const sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  };
  vi.stubGlobal('window', { location, sessionStorage, history: { state: { tab: 'viewer' }, replaceState } });
  return { location, storage, replaceState, sessionStorage };
}

function findButton(node: ReactNode, title: string): ReactElement<{ onClick: () => Promise<void> }> | undefined {
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined;
  const element = node as ReactElement<{ title?: string; children?: ReactNode; onClick: () => Promise<void> }>;
  if (element.props.title === title) return element;
  for (const child of [element.props.children].flat(Infinity) as ReactNode[]) {
    const match = findButton(child, title);
    if (match) return match;
  }
  return undefined;
}

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('viewer write authorization', () => {
  it('captures the fragment at import before navigation and removes only its secret parameter', async () => {
    const page = browser(`#project=example&worker-secret=${SECRET}&view=sessions`);
    const { viewerWriteHeaders } = await import('../src/ui/viewer/utils/worker-auth');
    expect(page.storage.get(STORAGE_KEY)).toBe(SECRET);
    expect(page.location.pathname).toBe('/viewer');
    expect(page.location.search).toBe('?project=test');
    expect(page.location.hash).toBe('#project=example&view=sessions');
    expect(page.replaceState).toHaveBeenCalledWith({ tab: 'viewer' }, '', '/viewer?project=test#project=example&view=sessions');
    page.location.hash = '#/sessions';
    expect(viewerWriteHeaders().get('X-Memindex-Secret')).toBe(SECRET);
  });

  it('reuses the tab secret and preserves supplied request headers', async () => {
    const page = browser();
    page.sessionStorage.setItem(STORAGE_KEY, SECRET);
    const { viewerWriteHeaders } = await import('../src/ui/viewer/utils/worker-auth');
    const headers = viewerWriteHeaders({ 'Content-Type': 'application/json', 'X-Request-ID': 'settings' });
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-Request-ID')).toBe('settings');
    expect(headers.get('X-Memindex-Secret')).toBe(SECRET);
    expect(page.replaceState).not.toHaveBeenCalled();
  });

  it('refuses a missing or malformed token with an actionable message', async () => {
    const page = browser('#worker-secret=invalid');
    const { viewerWriteHeaders } = await import('../src/ui/viewer/utils/worker-auth');
    expect(() => viewerWriteHeaders()).toThrow('Open the viewer from MemIndex');
    page.sessionStorage.setItem(STORAGE_KEY, 'invalid');
    expect(() => viewerWriteHeaders()).toThrow('Open the viewer from MemIndex');
    expect(page.replaceState).not.toHaveBeenCalled();
  });

  it('authorizes settings saves while preserving JSON and the injected fetch', async () => {
    browser(`#worker-secret=${SECRET}`);
    const { submitSettings } = await import('../src/ui/viewer/hooks/useSettings');
    const { DEFAULT_SETTINGS } = await import('../src/ui/viewer/constants/settings');
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true }));
    const setSettings = vi.fn();
    await submitSettings(DEFAULT_SETTINGS, {
      fetchImpl, setSettings, setSaveStatus: vi.fn(), setIsSaving: vi.fn(), setStatusTimeout: vi.fn(),
    });
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/settings');
    expect(options?.method).toBe('POST');
    expect(new Headers(options?.headers).get('Content-Type')).toBe('application/json');
    expect(new Headers(options?.headers).get('X-Memindex-Secret')).toBe(SECRET);
    expect(JSON.parse(options?.body as string).MEMINDEX_MODEL).toBe(DEFAULT_SETTINGS.MEMINDEX_MODEL);
    expect(setSettings).toHaveBeenCalledWith(DEFAULT_SETTINGS);
  });

  it('authorizes both memory deletes and session deletes through injected clients', async () => {
    browser(`#worker-secret=${SECRET}`);
    const { deleteFeedItem } = await import('../src/ui/viewer/utils/feed-deletion');
    const { deleteSession } = await import('../src/ui/viewer/utils/sessions');
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true }));
    await deleteFeedItem('observation', 42, fetchImpl);
    await deleteFeedItem('summary', 43, fetchImpl);
    await deleteSession({ platformSource: 'claude', contentSessionId: 'session/name' }, fetchImpl);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      '/api/observation/42', '/api/summary/43', '/api/sessions/claude/session%2Fname',
    ]);
    for (const [, options] of fetchImpl.mock.calls) {
      expect(options?.method).toBe('DELETE');
      expect(new Headers(options?.headers).get('X-Memindex-Secret')).toBe(SECRET);
    }
  });

  it('does not send a deletion when the viewer has no authorization', async () => {
    browser();
    const { deleteFeedItem } = await import('../src/ui/viewer/utils/feed-deletion');
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(deleteFeedItem('observation', 42, fetchImpl)).rejects.toThrow('Open the viewer from MemIndex');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('authorizes log clearing and keeps its abort signal', async () => {
    browser(`#worker-secret=${SECRET}`);
    vi.stubGlobal('confirm', () => true);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true }));
    vi.stubGlobal('fetch', fetchImpl);
    const { LogsDrawer } = await import('../src/ui/viewer/components/LogsModal');
    const button = findButton(LogsDrawer({ isOpen: true, onClose: vi.fn() }), 'Clear logs');
    expect(button).toBeDefined();
    await button!.props.onClick();
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/logs/clear');
    expect(options?.method).toBe('POST');
    expect(new Headers(options?.headers).get('X-Memindex-Secret')).toBe(SECRET);
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('viewer read authorization', () => {
  async function installed(hash = `#worker-secret=${SECRET}`) {
    browser(hash);
    const original = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
    const events: string[] = [];
    Object.assign(window as object, { fetch: original, dispatchEvent: (event: Event) => { events.push(event.type); return true; } });
    const { installViewerFetchAuth, ACCESS_REFUSED_EVENT } = await import('../src/ui/viewer/utils/worker-auth');
    installViewerFetchAuth();
    return { original, events, refused: ACCESS_REFUSED_EVENT, send: (input: RequestInfo | URL, init?: RequestInit) => window.fetch(input, init) };
  }

  it('sends the secret on every read of the worker, including the live stream', async () => {
    const { original, send } = await installed();
    for (const path of ['/api/observations?limit=5', '/stream', '/v1/info']) await send(path);
    for (const [, options] of original.mock.calls) {
      expect(new Headers(options?.headers).get('X-Memindex-Secret')).toBe(SECRET);
      expect(options?.redirect).toBe('error');
    }
    expect(original).toHaveBeenCalledTimes(3);
  });

  it('keeps the headers a caller already set', async () => {
    const { original, send } = await installed();
    await send('/api/search', { headers: { Accept: 'text/event-stream' } });
    const headers = new Headers(original.mock.calls[0][1]?.headers);
    expect(headers.get('Accept')).toBe('text/event-stream');
    expect(headers.get('X-Memindex-Secret')).toBe(SECRET);
  });

  it('leaves other addresses alone, so the secret never leaves the worker', async () => {
    const { original, send } = await installed();
    await send('https://example.com/api/search');
    await send('/assets/viewer.js');
    for (const [, options] of original.mock.calls) expect(options).toBeUndefined();
  });

  it('tells the page when the worker refuses a read', async () => {
    const { original, events, refused, send } = await installed('');
    original.mockResolvedValue(new Response('no', { status: 401 }));
    const response = await send('/api/observations');
    expect(response.status).toBe(401);
    expect(events).toEqual([refused]);
    expect(new Headers(original.mock.calls[0][1]?.headers).get('X-Memindex-Secret')).toBeNull();
  });
});

describe('viewer live stream', () => {
  it('reads data lines from a fetch stream, across chunk boundaries', async () => {
    const encoder = new TextEncoder();
    const chunks = ['data: {"type":"a"}\n\nda', 'ta: {"type":"b"}\r\n\r\n: keep-alive\n\n'];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); controller.close(); },
    }))));
    const { openEventStream } = await import('../src/ui/viewer/utils/event-stream');
    const seen: string[] = [];
    const ended = await new Promise<string>(resolve => {
      openEventStream('/stream', { onOpen: () => seen.push('open'), onMessage: data => seen.push(data), onError: () => resolve('ended') });
    });
    expect(ended).toBe('ended');
    expect(seen).toEqual(['open', '{"type":"a"}', '{"type":"b"}']);
  });

  it('reports a failed stream as an error, so the page retries', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const { openEventStream } = await import('../src/ui/viewer/utils/event-stream');
    await new Promise<void>(resolve => {
      openEventStream('/stream', { onOpen: () => { throw new Error('should not open'); }, onMessage: () => {}, onError: resolve });
    });
  });

  it('reports a refused stream as refused, not as an error, so the page stops retrying', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 401 })));
    const { openEventStream } = await import('../src/ui/viewer/utils/event-stream');
    const outcome = await new Promise<string>(resolve => {
      openEventStream('/stream', {
        onOpen: () => resolve('opened'), onMessage: () => {}, onError: () => resolve('error'), onRefused: () => resolve('refused'),
      });
    });
    expect(outcome).toBe('refused');
  });
});

