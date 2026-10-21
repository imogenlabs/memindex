export const PROTECTED_EXTRA_BODY_KEYS: readonly string[] = [
  'model',
  'models',
  'messages',
  'stream',
  'stream_options',
  'max_tokens',
  'max_completion_tokens',
];


export interface ParsedExtraBody {
  extraBody?: Record<string, unknown>;
  warning?: string;
}

export function parseOpenRouterExtraBody(raw: unknown): ParsedExtraBody {
  let parsed: unknown = raw;
  if (raw === undefined || raw === null) return {};
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return {};
    try {
      parsed = JSON.parse(text);
    } catch {
      return { warning: 'MEMINDEX_OPENROUTER_EXTRA_BODY is not valid JSON; ignoring it' };
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { warning: 'MEMINDEX_OPENROUTER_EXTRA_BODY must be a JSON object; ignoring it' };
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  const dropped = entries.map(([key]) => key).filter(key => PROTECTED_EXTRA_BODY_KEYS.includes(key));
  const extraBody = Object.fromEntries(entries.filter(([key]) => !PROTECTED_EXTRA_BODY_KEYS.includes(key)));
  return {
    ...(Object.keys(extraBody).length > 0 ? { extraBody } : {}),
    ...(dropped.length > 0
      ? { warning: `MEMINDEX_OPENROUTER_EXTRA_BODY cannot set ${dropped.join(', ')}; ignoring ${dropped.length === 1 ? 'that field' : 'those fields'}` }
      : {}),
  };
}

export function withOpenRouterExtraBody(
  body: Record<string, unknown>,
  extraBody: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!extraBody) return body;
  const merged = { ...body };
  for (const [key, value] of Object.entries(extraBody)) {
    if (PROTECTED_EXTRA_BODY_KEYS.includes(key)) continue;
    merged[key] = value;
  }
  return merged;
}
