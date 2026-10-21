export function parseStoredStringList(rawValue: string | null | undefined): string[] {
  if (!rawValue) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    return rawValue.trim() ? [rawValue] : [];
  }
  if (Array.isArray(parsed)) {
    return parsed.filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  }
  if (typeof parsed === 'string') return parsed.trim() ? [parsed] : [];
  return [];
}
