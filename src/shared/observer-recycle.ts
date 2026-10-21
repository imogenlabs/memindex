import type { ConversationMessage } from '../services/worker-types.js';

export const OBSERVER_CONVERSATION_MAX_CHARS = 400_000;

const CHARS_PER_TOKEN = 4;

const GENERATION_WINDOW_SHARE = 0.5;

export function windowAwareConversationMaxChars(
  maxChars: number,
  contextWindowTokens: number | undefined,
): number {
  if (!contextWindowTokens) return maxChars;
  return Math.min(maxChars, Math.floor(contextWindowTokens * GENERATION_WINDOW_SHARE * CHARS_PER_TOKEN));
}

export function conversationChars(history: ConversationMessage[]): number {
  let sum = 0;
  for (const message of history) {
    sum += message.content.length;
  }
  return sum;
}

export function generationUsageChars(
  history: ConversationMessage[],
  lastContextTokens?: number,
): number {
  return Math.max(conversationChars(history), (lastContextTokens ?? 0) * CHARS_PER_TOKEN);
}

export function describeGenerationUsage(
  history: ConversationMessage[],
  lastContextTokens?: number,
): string {
  const chars = conversationChars(history);
  return lastContextTokens
    ? `conversation reached ${chars} chars; the last turn read ${lastContextTokens} tokens`
    : `conversation reached ${chars} chars`;
}

export function shouldRecycleConversation(
  history: ConversationMessage[],
  maxChars: number = OBSERVER_CONVERSATION_MAX_CHARS,
  lastContextTokens?: number,
): boolean {
  return generationUsageChars(history, lastContextTokens) >= maxChars;
}

export function resolveConversationMaxChars(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return OBSERVER_CONVERSATION_MAX_CHARS;
  }
  return parsed;
}
