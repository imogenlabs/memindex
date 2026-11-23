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
  'Remove MEMINDEX_WORKER_PORT from memindex settings so MemIndex chooses a port itself, or set it to a free port between 1024 and 65535; MEMINDEX_WORKER_HOST must be an address of this machine (127.0.0.1 by default)';

export function refusedWorkerPortMessage(diagnostic: string, expectedPort?: number): string | null {
  const match = /Worker port (\d+) cannot be bound \((EACCES|EADDRNOTAVAIL)\)/i.exec(diagnostic);
  if (!match || (expectedPort !== undefined && Number(match[1]) !== expectedPort)) return null;
  if (match[2].toUpperCase() === 'EADDRNOTAVAIL') return 'the worker address cannot be used. Set MEMINDEX_WORKER_HOST to 127.0.0.1 in MemIndex settings.';
  return `port ${Number(match[1])} cannot be used. Remove MEMINDEX_WORKER_PORT from MemIndex settings and MemIndex will choose a port itself, or set it to a free port.`;
}
