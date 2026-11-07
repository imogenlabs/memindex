const SECRET_KEY = 'memindex-worker-secret';
const MISSING_SECRET = 'Open the viewer from MemIndex to authorize changes, then try again.';
const SECRET_PATTERN = /^[a-f0-9]{64}$/;
export const ACCESS_REFUSED_EVENT = 'memindex-access-refused';

function captureWorkerSecret(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const secret = params.get('worker-secret');
  if (!secret || !SECRET_PATTERN.test(secret)) return null;
  window.sessionStorage.setItem(SECRET_KEY, secret);
  params.delete('worker-secret');
  const remaining = params.toString();
  window.history.replaceState(window.history.state, '',
    `${window.location.pathname}${window.location.search}${remaining ? `#${remaining}` : ''}`);
  return secret;
}

try { captureWorkerSecret(); } catch { }

function storedSecret(): string | null {
  try {
    const secret = captureWorkerSecret() ?? (typeof window === 'undefined'
      ? null : window.sessionStorage.getItem(SECRET_KEY));
    return secret && SECRET_PATTERN.test(secret) ? secret : null;
  } catch {
    return null;
  }
}

export function viewerWriteHeaders(existing?: HeadersInit): Headers {
  const secret = storedSecret();
  if (!secret) throw new Error(MISSING_SECRET);
  const headers = new Headers(existing);
  headers.set('X-Memindex-Secret', secret);
  return headers;
}

function isWorkerPath(pathname: string): boolean {
  const path = pathname.toLowerCase();
  return path === '/stream' || path.startsWith('/api/') || path.startsWith('/v1/');
}

/**
 * The worker wants the install secret on every read of memory, and nothing in the page can
 * add a header to a stream or a forgotten fetch call. So every same-origin request to the
 * worker goes out with the secret, and a refusal tells the page to explain itself.
 */
export function installViewerFetchAuth(): void {
  if (typeof window === 'undefined') return;
  const original = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input), window.location.href);
    if (url.origin !== window.location.origin || !isWorkerPath(url.pathname)) return original(input, init);
    const secret = storedSecret();
    let finalInit = init;
    if (secret) {
      const headers = new Headers(init?.headers ?? request?.headers);
      headers.set('X-Memindex-Secret', secret);
      finalInit = { ...init, headers, redirect: 'error' };
    }
    const response = await original(input, finalInit);
    if (response.status === 401) window.dispatchEvent(new Event(ACCESS_REFUSED_EVENT));
    return response;
  }) as typeof fetch;
}
