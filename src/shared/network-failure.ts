export interface NetworkFailureDetail {
  code?: string;
  host?: string;
  localNetworkHint?: string;
}

function isLocalNetworkHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host.endsWith('.local')) return true;
  return /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^169\.254\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

function errorCode(cause: unknown): string | undefined {
  const own = (cause as { code?: unknown } | null)?.code;
  if (typeof own === 'string' && own) return own;
  const nested = (cause as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof nested === 'string' && nested ? nested : undefined;
}

export function describeNetworkFailure(cause: unknown, requestUrl?: string): NetworkFailureDetail {
  const code = errorCode(cause);
  let host: string | undefined;
  let hostname: string | undefined;
  try {
    if (requestUrl) {
      const url = new URL(requestUrl);
      host = url.host;
      hostname = url.hostname;
    }
  } catch {
  }
  return {
    ...(code ? { code } : {}),
    ...(host ? { host } : {}),
    ...(hostname && isLocalNetworkHostname(hostname)
      ? {
          localNetworkHint: `${host} is on your local network. If the same URL works from a terminal, the background worker may not be allowed to reach it: on macOS, check System Settings > Privacy & Security > Local Network.`,
        }
      : {}),
  };
}

export function isConnectionRefused(detail: NetworkFailureDetail): boolean {
  return detail.code === 'ConnectionRefused' || detail.code === 'ECONNREFUSED';
}

export function networkFailureSuffix(detail: NetworkFailureDetail): string {
  const parts = [detail.code, detail.host ? `reaching ${detail.host}` : undefined].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}
