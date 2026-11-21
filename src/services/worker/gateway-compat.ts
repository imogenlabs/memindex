import { logger } from '../../utils/logger.js';

export const REASONING_FIELDS = ['reasoning', 'reasoning_effort', 'thinking'] as const;

export const REASONING_OFF_FIELD = { reasoning_effort: 'none' } as const;

const endpointsThatRefuseReasoningFields = new Set<string>();

function endpointKey(url: string, body: Record<string, unknown>): string {
  const model = typeof body.model === 'string' ? body.model : Array.isArray(body.models) ? String(body.models[0]) : '';
  return `${url}|${model}`;
}

export function resetReasoningEndpointMemoryForTests(): void {
  endpointsThatRefuseReasoningFields.clear();
}

export function hasReasoningField(body: Record<string, unknown>): boolean {
  return REASONING_FIELDS.some(field => field in body);
}

export function withoutReasoningFields<T extends Record<string, unknown> | undefined>(body: T): T {
  if (!body) return body;
  const plain: Record<string, unknown> = { ...body };
  for (const field of REASONING_FIELDS) delete plain[field];
  return plain as T;
}

export function endpointRefusesReasoningFields(url: string, body: Record<string, unknown>): boolean {
  return endpointsThatRefuseReasoningFields.has(endpointKey(url, body));
}

export function isMandatoryReasoningRefusal(text: string): boolean {
  return /\breasoning\b/i.test(text)
    && /\b(mandatory|cannot be disabled|cannot disable|does not support none|reasoning is required|requires reasoning)\b/i.test(text);
}

export function isReasoningFieldRefusal(status: number, bodyText: string, body?: Record<string, unknown>): boolean {
  if (status !== 400 && status !== 404 && status !== 422) return false;
  if (!/\b(reasoning|reasoning_effort|thinking)\b/i.test(bodyText)) return false;
  if (isMandatoryReasoningRefusal(bodyText)) {
    const reasoning = body?.reasoning as { enabled?: unknown; effort?: unknown } | undefined;
    return reasoning?.enabled === false || reasoning?.effort === 'none' || body?.reasoning_effort === 'none';
  }
  return /unknown (?:parameter|field|argument)|unrecogni[sz]ed (?:parameter|field|argument)|unexpected (?:parameter|field|argument)|unsupported parameter|extra (?:fields?|inputs?)|additional propert|not permitted|cannot be represented/i.test(bodyText);
}

export function rememberEndpointRefusesReasoningFields(label: string, url: string, body: Record<string, unknown>, status: number, bodyText: string): void {
  const key = endpointKey(url, body);
  if (endpointsThatRefuseReasoningFields.has(key)) return;
  endpointsThatRefuseReasoningFields.add(key);
  logger.info('SDK', `${label} rejected the reasoning setting; sending it without one for the rest of this process`, {
    url,
    status,
    body: bodyText.substring(0, 300),
  });
}

export function isCutOff(finishReason: unknown): boolean {
  return finishReason === 'length' || finishReason === 'MAX_TOKENS';
}

interface ReplyWithChoices {
  choices?: Array<{
    message?: { content?: unknown; refusal?: unknown } | null;
    finish_reason?: string | null;
  }>;
}

function contentLength(reply: ReplyWithChoices): number {
  const content = reply.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.length;
  return Array.isArray(content) ? JSON.stringify(content).length : 0;
}

export async function resendOnceIfCutOff<T extends ReplyWithChoices>(
  first: T,
  resend: () => Promise<T>,
  label: string,
  signal?: AbortSignal,
): Promise<T> {
  if (!isCutOff(first.choices?.[0]?.finish_reason)) return first;
  logger.warn('SDK', `${label} reply was cut off; asking once more`, { contentChars: contentLength(first) });
  let second: T;
  try {
    second = await resend();
  } catch (error: unknown) {
    signal?.throwIfAborted();
    logger.warn('SDK', `${label} second attempt after a cut-off reply failed; keeping the first reply`, {},
      error instanceof Error ? error : new Error(String(error)));
    return first;
  }
  const finished = !isCutOff(second.choices?.[0]?.finish_reason) && contentLength(second) > 0;
  return finished || contentLength(second) > contentLength(first) ? second : first;
}

export function refusalOf(reply: ReplyWithChoices): string | undefined {
  const choice = reply.choices?.[0];
  const refusal = choice?.message?.refusal;
  if (typeof refusal === 'string' && refusal.trim()) return refusal.trim().slice(0, 300);
  if (choice?.finish_reason === 'content_filter' && contentLength(reply) === 0) {
    return 'the provider blocked the reply with its content filter';
  }
  return undefined;
}
