
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function resolveDateBound(value: string | number, boundary: 'start' | 'end'): number {
  if (typeof value === 'number') return value;

  const normalized = value.trim();
  const epoch = new Date(normalized).getTime();
  if (boundary === 'end' && DATE_ONLY_PATTERN.test(normalized)) {
    return epoch + MS_PER_DAY - 1;
  }
  return epoch;
}
