import type { ContextConfig } from './types.js';

export const CONTEXT_OUTPUT_LIMIT = 10_000;

// Leave room for the viewer link and hook notices in the same terminal field.
export const TERMINAL_BANNER_RESERVE_CHARS = 512;

export interface ContextBudgetResult {
  text: string;
  config: ContextConfig;
  observationCount: number;
  reductions: number;
  overBudget: boolean;
}

function reduceConfig(config: ContextConfig, observationCount: number): { config: ContextConfig; observationCount: number } | null {
  if (config.fullObservationCount > 0) {
    return { config: { ...config, fullObservationCount: 0 }, observationCount };
  }
  if (config.showLastSummary) {
    return { config: { ...config, showLastSummary: false }, observationCount };
  }
  if (config.showLastMessage) {
    return { config: { ...config, showLastMessage: false }, observationCount };
  }
  if (config.sessionCount > 0) {
    return { config: { ...config, sessionCount: Math.floor(config.sessionCount / 2) }, observationCount };
  }
  if (observationCount > 1) {
    return { config, observationCount: Math.floor(observationCount / 2) };
  }
  return null;
}

export function fitContextToBudget<T>(
  observations: T[],
  config: ContextConfig,
  render: (observations: T[], config: ContextConfig) => string,
  limit: number = CONTEXT_OUTPUT_LIMIT
): ContextBudgetResult {
  let currentConfig = config;
  let currentCount = observations.length;
  let text = render(observations, currentConfig);
  let reductions = 0;

  while (text.length > limit) {
    const next = reduceConfig(currentConfig, currentCount);
    if (!next) {
      return { text, config: currentConfig, observationCount: currentCount, reductions, overBudget: true };
    }
    const previousConfig = currentConfig;
    const previousCount = currentCount;
    currentConfig = next.config;
    currentCount = next.observationCount;
    text = render(observations.slice(0, currentCount), currentConfig);
    reductions++;

    // Halving finds a fitting interval quickly, but stopping there can discard
    // almost half the timeline for a one-character overflow. Refine only the
    // last count reduction, preserving the existing priority of earlier losses.
    if (text.length <= limit) {
      const sessionsReduced = currentConfig.sessionCount < previousConfig.sessionCount;
      let low = (sessionsReduced ? currentConfig.sessionCount : currentCount) + 1;
      let high = (sessionsReduced ? previousConfig.sessionCount : previousCount) - 1;
      while (low <= high) {
        const mid = low + Math.floor((high - low) / 2);
        const candidateConfig = sessionsReduced ? { ...currentConfig, sessionCount: mid } : currentConfig;
        const candidateCount = sessionsReduced ? currentCount : mid;
        const candidateText = render(observations.slice(0, candidateCount), candidateConfig);
        if (candidateText.length <= limit) {
          currentConfig = candidateConfig;
          currentCount = candidateCount;
          text = candidateText;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
    }
  }

  return { text, config: currentConfig, observationCount: currentCount, reductions, overBudget: false };
}
