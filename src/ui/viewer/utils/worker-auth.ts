const SECRET_KEY = 'memindex-worker-secret';
const MISSING_SECRET = 'Open the viewer from MemIndex to authorize changes, then try again.';

function captureWorkerSecret(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const secret = params.get('worker-secret');
  if (!secret || !/^[a-f0-9]{64}$/.test(secret)) return null;
  window.sessionStorage.setItem(SECRET_KEY, secret);
  params.delete('worker-secret');
  const remaining = params.toString();
  window.history.replaceState(window.history.state, '',
    `${window.location.pathname}${window.location.search}${remaining ? `#${remaining}` : ''}`);
  return secret;
}

// Capture before navigation replaces the fragment with a viewer route.
try { captureWorkerSecret(); } catch { /* A write reports unavailable browser storage. */ }

export function viewerWriteHeaders(existing?: HeadersInit): Headers {
  let secret: string | null = null;
  try {
    secret = captureWorkerSecret() ?? (typeof window === 'undefined'
      ? null : window.sessionStorage.getItem(SECRET_KEY));
  } catch {
    throw new Error(MISSING_SECRET);
  }
  if (!secret || !/^[a-f0-9]{64}$/.test(secret)) throw new Error(MISSING_SECRET);
  const headers = new Headers(existing);
  headers.set('X-Memindex-Secret', secret);
  return headers;
}
