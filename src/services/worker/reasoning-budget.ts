/** Reasoning allowance added to the answer cap for typed OpenRouter efforts. */
export const OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT = {
  minimal: 455,
  low: 1024,
  medium: 4096,
  high: 16384,
} as const;

const endpointsThatRejectTemperature = new Set<string>();

function temperatureRejectionKey(url: string, model: string): string {
  return `${url}\u0000${model}`;
}

export function endpointRejectsTemperature(url: string, model: string): boolean {
  return endpointsThatRejectTemperature.has(temperatureRejectionKey(url, model));
}

/** Remember an endpoint+model that rejects `temperature`. True the first time. */
export function rememberEndpointRejectsTemperature(url: string, model: string): boolean {
  const key = temperatureRejectionKey(url, model);
  if (endpointsThatRejectTemperature.has(key)) return false;
  endpointsThatRejectTemperature.add(key);
  return true;
}

export function resetTemperatureRejectionsForTesting(): void {
  endpointsThatRejectTemperature.clear();
}

/**
 * A 400 that names a non-default/unsupported temperature, not a generic bad
 * request. The last alternative is LiteLLM's generic form, which v1.110.0
 * returned for any temperature on fixed-sampling Claude models:
 * "anthropic does not support parameters: ['temperature'], for model=..."
 * (BerriAI/litellm#5884, #52341, #44307). A list that names only other
 * fields, such as ['top_p'], does not match.
 */
export function isTemperatureRejection(text: string): boolean {
  try {
    const body = JSON.parse(text);
    if (typeof body?.error?.message === 'string') text = body.error.message;
  } catch { /* Plain-text error bodies are also supported. */ }
  const lower = text.toLowerCase();
  const temperatureAt = lower.indexOf('temperature');
  if (temperatureAt === -1) return false;
  if (/non-default temperature|does not support (?:a )?temperature|temperature (?:is )?not supported|unsupported temperature|unsupported parameter: ["']temperature["']|fixed temperature|does(?: not|n't) support (?:parameters: )?[\[{][^\]}\r\n]{0,256}["']temperature["']/.test(lower)) return true;
  // Fixed phrases keep this linear even for repetitive bodies at the read cap.
  // Requiring the value immediately after the refusal excludes permitted ranges.
  return /\b(?:must be(?: set to)?|only(?: supports?)?)\s+(?:(?:the|its)\s+)?(?:default\b|1(?:\.0)?(?![\d.]))/.test(lower.slice(temperatureAt));
}
