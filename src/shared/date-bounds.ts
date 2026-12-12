import { AppError } from '../services/server/ErrorHandler.js';

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_DATE_EPOCH_MS = 8_640_000_000_000_000;

export function resolveDateBound(value: string | number, boundary: 'start' | 'end'): number {
  if (typeof value === 'number') return requireValidEpoch(value, value, boundary);

  const normalized = value.trim();
  const epoch = requireValidEpoch(/^\d+$/.test(normalized) ? Number(normalized) : isCalendarDatePrefix(normalized) ? new Date(normalized).getTime() : Number.NaN, value, boundary);
  if (boundary === 'end' && DATE_ONLY_PATTERN.test(normalized)) {
    return epoch + MS_PER_DAY - 1;
  }
  return epoch;
}

/**
 * False when the value starts with a YYYY-MM-DD date that is not on the
 * calendar. `new Date("2025-02-30")` does not fail: it rolls over to March 2,
 * so a range ending on "February 30" silently ran into March.
 */
function isCalendarDatePrefix(value: string): boolean {
  const match = ISO_DATE_PREFIX.exec(value);
  if (!match) return true;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function requireValidEpoch(epoch: number, original: string | number, boundary: 'start' | 'end'): number {
  if (!Number.isFinite(epoch) || Math.abs(epoch) > MAX_DATE_EPOCH_MS) {
    throw new AppError(`Invalid date for the ${boundary} of the range: ${JSON.stringify(original)}. Use an ISO date such as 2025-01-31.`, 400, 'INVALID_DATE');
  }
  return epoch;
}
