export interface GeminiErrorDetails {
  periodQuotaExhausted: boolean;
  retryDelayMs?: number;
}

const PERIOD_QUOTA_ID = /per(day|week|month)/i;

export function parseRetryDelayMs(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const match = /^(\d+(?:\.\d+)?)s$/.exec(value.trim());
  if (!match) return undefined;
  const milliseconds = Math.round(Number(match[1]) * 1000);
  return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
}

function typeOf(detail: unknown): string {
  return detail && typeof detail === 'object' ? String((detail as { '@type'?: unknown })['@type'] ?? '') : '';
}

export function parseGeminiErrorDetails(bodyText: string): GeminiErrorDetails {
  const result: GeminiErrorDetails = { periodQuotaExhausted: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return result;
  }
  const details = (parsed as { error?: { details?: unknown } } | null)?.error?.details;
  if (!Array.isArray(details)) return result;

  for (const detail of details) {
    const type = typeOf(detail);
    if (type.endsWith('google.rpc.QuotaFailure')) {
      const violations = (detail as { violations?: unknown }).violations;
      if (!Array.isArray(violations)) continue;
      for (const violation of violations) {
        const quotaId = (violation as { quotaId?: unknown } | null)?.quotaId;
        if (typeof quotaId === 'string' && PERIOD_QUOTA_ID.test(quotaId)) {
          result.periodQuotaExhausted = true;
        }
      }
    } else if (type.endsWith('google.rpc.RetryInfo')) {
      const retryDelay = (detail as { retryDelay?: unknown }).retryDelay;
      const ms = parseRetryDelayMs(typeof retryDelay === 'string' ? retryDelay : undefined);
      if (ms !== undefined) result.retryDelayMs = ms;
    }
  }
  return result;
}

export const GEMINI_REGION_REFUSAL_CODE = 'location_unsupported';

export const GEMINI_REGION_REFUSAL_ACTION =
  'The Gemini API does not serve this region. Set MEMINDEX_PROVIDER to another provider.';

export function isGeminiRegionRefusal(status: number | undefined, bodyText: string): boolean {
  return (status === 400 || status === 403) && bodyText.toLowerCase().includes('location is not supported');
}

export function geminiRegionRefusalMessage(status: number): string {
  return `Gemini is not available in this region (status ${status})`;
}
