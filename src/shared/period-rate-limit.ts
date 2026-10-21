const PERIOD_RATE_LIMIT = /limit exceeded:\s*[\w-]*per-(day|week|month)\b/;

export function namesPeriodRateLimit(lowerBody: string): boolean {
  return PERIOD_RATE_LIMIT.test(lowerBody);
}
