import { AppError } from '../services/server/ErrorHandler.js';

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function resolveDateBound(value: string | number, boundary: 'start' | 'end'): number {
  if (typeof value === 'number') return requireValidEpoch(value, value, boundary);

  const normalized = value.trim();
  const epoch = requireValidEpoch(/^\d+$/.test(normalized) ? Number(normalized) : new Date(normalized).getTime(), value, boundary);
  if (boundary === 'end' && DATE_ONLY_PATTERN.test(normalized)) {
    return epoch + MS_PER_DAY - 1;
  }
  return epoch;
}

function requireValidEpoch(epoch: number, original: string | number, boundary: 'start' | 'end'): number {
  if (!Number.isFinite(epoch)) {
    throw new AppError(`Invalid date for the ${boundary} of the range: ${JSON.stringify(original)}. Use an ISO date such as 2025-01-31.`, 400, 'INVALID_DATE');
  }
  return epoch;
}
