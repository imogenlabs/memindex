const CONNECTION_REFUSED_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ConnectionRefused']);

function hasConnectionRefusedCode(error: unknown, seen: Set<unknown>): boolean {
  if (!error || typeof error !== 'object' || seen.has(error)) return false;
  seen.add(error);
  if (error instanceof Error && error.message.includes('ECONNREFUSED')) return true;
  const candidate = error as { code?: unknown; cause?: unknown; errors?: unknown };
  if (typeof candidate.code === 'string' && CONNECTION_REFUSED_CODES.has(candidate.code)) return true;
  if (hasConnectionRefusedCode(candidate.cause, seen)) return true;
  return Array.isArray(candidate.errors)
    && candidate.errors.some((nested) => hasConnectionRefusedCode(nested, seen));
}

export function isConnectionRefusedError(error: unknown): boolean {
  if (hasConnectionRefusedCode(error, new Set())) return true;
  return error instanceof Error && error.message.includes('ECONNREFUSED');
}

export function isUnbindablePortError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return code === 'EACCES' || code === 'EADDRNOTAVAIL';
}

export const UNBINDABLE_PORT_REMEDIATION =
  'Set MEMINDEX_WORKER_PORT to a port between 1024 and 65535 and MEMINDEX_WORKER_HOST to an address of this machine (127.0.0.1 by default) in memindex settings';

export function refusedWorkerPortMessage(diagnostic: string, expectedPort?: number): string | null {
  const match = /Worker port (\d+) cannot be bound \((EACCES|EADDRNOTAVAIL)\)/i.exec(diagnostic);
  if (!match || (expectedPort !== undefined && Number(match[1]) !== expectedPort)) return null;
  if (match[2].toUpperCase() === 'EADDRNOTAVAIL') return 'the worker address cannot be used. Set MEMINDEX_WORKER_HOST to 127.0.0.1 in MemIndex settings.';
  return `port ${Number(match[1])} cannot be used. Set MEMINDEX_WORKER_PORT to a free port in MemIndex settings.`;
}
