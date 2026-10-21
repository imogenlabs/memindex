import type { ActiveSession } from '../worker-types.js';

const FALLBACK_INPUT_SHARE = 0.7;
const FALLBACK_OUTPUT_SHARE = 0.3;

export interface ObserverUsageSample {
  tokensUsed?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface ClaudeUsageSample {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function accumulateObserverUsage(session: ActiveSession, sample: ObserverUsageSample): void {
  if (typeof sample.inputTokens === 'number' && typeof sample.outputTokens === 'number') {
    session.cumulativeInputTokens += sample.inputTokens;
    session.cumulativeOutputTokens += sample.outputTokens;
    return;
  }

  const total = sample.tokensUsed || 0;
  session.cumulativeInputTokens += Math.floor(total * FALLBACK_INPUT_SHARE);
  session.cumulativeOutputTokens += Math.floor(total * FALLBACK_OUTPUT_SHARE);
}

export function accumulateClaudeUsage(session: ActiveSession, usage: ClaudeUsageSample): void {
  session.cumulativeInputTokens += usage.input_tokens || 0;
  session.cumulativeOutputTokens += usage.output_tokens || 0;

  if (usage.cache_creation_input_tokens) {
    session.cumulativeInputTokens += usage.cache_creation_input_tokens;
  }

  if (usage.cache_read_input_tokens) {
    session.cumulativeCacheReadTokens =
      (session.cumulativeCacheReadTokens ?? 0) + usage.cache_read_input_tokens;
  }
}

export function observerUsageLogFields(session: ActiveSession): Record<string, number> {
  return {
    cumulativeInputTokens: session.cumulativeInputTokens,
    cumulativeOutputTokens: session.cumulativeOutputTokens,
    ...(session.cumulativeCacheReadTokens
      ? { cumulativeCacheReadTokens: session.cumulativeCacheReadTokens }
      : {}),
  };
}
