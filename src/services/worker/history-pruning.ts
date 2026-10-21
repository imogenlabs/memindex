import type { ConversationMessage } from '../worker-types.js';
import { SUMMARY_MODE_MARKER } from '../../sdk/prompts.js';
import { logger } from '../../utils/logger.js';

const PRUNED_ATTRIBUTE = 'pruned="true"';

const TOOL_PAYLOAD_TAG = '<what_happened>';

const USER_REQUEST_TAG = '<user_request>';

export const KEEP_RECENT_MESSAGES = 8;

export const MIN_PRUNABLE_CHARS = 600;

function extractTag(content: string, tag: string): string | null {
  const match = content.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return match ? match[1] : null;
}

function buildStub(content: string): string {
  const toolName = extractTag(content, 'what_happened') ?? 'unknown';
  const occurredAt = extractTag(content, 'occurred_at') ?? '';
  return `<observed_from_primary_session ${PRUNED_ATTRIBUTE}>
  <what_happened>${toolName}</what_happened>${occurredAt ? `\n  <occurred_at>${occurredAt}</occurred_at>` : ''}
  <note>Tool payload removed after it was recorded as observations. Do not re-describe this event.</note>
</observed_from_primary_session>`;
}

export function pruneProcessedObservationPayloads(
  history: ConversationMessage[],
  keepRecent: number = KEEP_RECENT_MESSAGES,
  minPrunableChars: number = MIN_PRUNABLE_CHARS,
): number {
  const end = history.length - keepRecent;
  let pruned = 0;

  for (let i = 1; i < end; i++) {
    const message = history[i];
    if (message.role !== 'user') continue;
    if (message.content.length <= minPrunableChars) continue;
    if (message.content.includes(PRUNED_ATTRIBUTE)) continue;
    if (!message.content.includes(TOOL_PAYLOAD_TAG) || message.content.includes(USER_REQUEST_TAG)) continue;
    if (message.content.includes(SUMMARY_MODE_MARKER)) continue;

    message.content = buildStub(message.content);
    pruned++;
  }

  if (pruned > 0) {
    logger.debug('SDK', 'Pruned processed observation payloads from history', {
      prunedCount: pruned,
      historyLength: history.length,
    });
  }

  return pruned;
}
