// Invalid retention settings keep data rather than accidentally deleting it.
export function parseRetentionDays(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
  }
  if (typeof raw !== 'string') return 0;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  const days = Number(trimmed);
  return Number.isSafeInteger(days) ? days : 0;
}
