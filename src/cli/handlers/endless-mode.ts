import { readFileSync } from 'fs';
import type { NormalizedHookInput } from '../types.js';
import { executeWithWorkerFallback, isWorkerFallback } from '../../shared/worker-utils.js';
import { archiveBottle, isSafeBottleSessionId } from '../../shared/bottle-files.js';
import { resolveRuntimeContext } from '../../services/hooks/runtime-selector.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { logger } from '../../utils/logger.js';

export const RENDER_BOTTLE_PATH = '/api/sessions/render-bottle';

export const RENDER_BOTTLE_TIMEOUT_MS = 10_000;

export const INLINE_RECORD_MAX_CHARS = 7_000;

export const RECORD_END_TAG = '</session-record-end>';

export const CUT_MESSAGE_MARKER = '[… the start of this message is in the full record]';

const TURN_START = /\n\*\*(?:User|Assistant)\*\*(?: \(|\n)/g;

function lastTurnHeading(text: string): { index: number; line: string } | null {
  let last: RegExpExecArray | null = null;
  for (const match of text.matchAll(TURN_START)) last = match as RegExpExecArray;
  if (!last) return null;
  const index = last.index + 1;
  const lineEnd = text.indexOf('\n', index);
  return { index, line: text.slice(index, lineEnd === -1 ? undefined : lineEnd) };
}

export function readRecordEnd(bottlePath: string, maxChars = INLINE_RECORD_MAX_CHARS): string | null {
  let text: string;
  try {
    text = readFileSync(bottlePath, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
  if (text.length <= maxChars) return text.trim() || null;
  const tail = text.slice(-maxChars);
  const turn = tail.search(new RegExp(TURN_START.source));
  if (turn >= 0) return tail.slice(turn + 1).trim() || null;

  const heading = lastTurnHeading(text);
  const room = maxChars - (heading ? heading.line.length + 1 : 0) - CUT_MESSAGE_MARKER.length - 1;
  const end = text.slice(-room);
  const space = end.search(/\s/);
  const body = (space >= 0 ? end.slice(space) : end).trim();
  return [heading?.line, CUT_MESSAGE_MARKER, body].filter(Boolean).join('\n') || null;
}

interface RenderedBottleResponse {
  status: 'rendered';
  bottlePath: string;
  mode: 'full' | 'reconstructed';
  lineCount?: number;
  tailStartLine?: number;
  currentTask?: string | null;
}

function isRenderedBottle(value: unknown): value is RenderedBottleResponse {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.status === 'rendered'
    && typeof v.bottlePath === 'string' && v.bottlePath.length > 0
    && (v.mode === 'full' || v.mode === 'reconstructed');
}

export function endlessModeEnabled(settings: Record<string, unknown>): boolean {
  return settings.MEMINDEX_ENDLESS_MODE_ENABLED !== 'false';
}

type PointerBottle = {
  bottlePath: string;
  mode: 'full' | 'reconstructed';
  lineCount?: number;
  tailStartLine?: number;
  currentTask?: string | null;
};

export function buildBottlePointer(bottle: PointerBottle, recordEnd: string | null = null): string {
  const size = bottle.lineCount ? `  (${bottle.lineCount} lines)` : '';
  if (recordEnd) return buildInlineRecord(bottle, size, recordEnd);
  const howToRead = bottle.tailStartLine && bottle.tailStartLine > 1
    ? `- It is long. Read from line ${bottle.tailStartLine} to the end first (offset ${bottle.tailStartLine}), then earlier parts only when you need something from them; the original request is at the top.`
    : '- It is short enough to read in one go.';
  const bullets = bottle.mode === 'full'
    ? [
        '- It is the authoritative session record: the conversation word for word, with',
        '  observations in place of tool activity. Where it conflicts with the summary',
        '  above, the bottle wins.',
        '- The final assistant message in it was already delivered to the user.',
        '  Do not repeat it or redo work it describes as done — continue from its',
        '  end state.',
        '- The newest tool activity may still be settling into observations;',
        '  check the timeline if the last few minutes look thin.',
        howToRead,
      ]
    : [
        '- It is a partial reconstruction: only the user\'s messages are word for word.',
        '  Your own replies were not preserved — do not assume prior phrasings.',
        '  Session summary blocks are generated, not your words.',
        '- The last session summary describes where you left off; continue from there.',
        howToRead,
      ];
  const lines = [
    '# [memindex] Endless Mode — session continuation',
    '',
    'Before doing anything else, Read this file and continue the session from',
    'where it ends:',
    '',
    `    ${bottle.bottlePath}${size}`,
    '',
    ...bullets,
  ];
  if (bottle.currentTask) lines.push('', `Current task: ${bottle.currentTask}`);
  return lines.join('\n');
}

function buildInlineRecord(bottle: PointerBottle, size: string, recordEnd: string): string {
  const bullets = bottle.mode === 'full'
    ? [
        '- It is the conversation word for word, with observations in place of tool',
        '  activity. Where it conflicts with the summary above, this record wins.',
        '- The final assistant message in it was already delivered to the user.',
        '  Do not repeat it or redo work it describes as done — continue from its',
        '  end state.',
      ]
    : [
        '- It is a partial reconstruction: only the user\'s messages are word for word.',
        '  Your own replies were not preserved — do not assume prior phrasings.',
        '  Session summary blocks are generated, not your words.',
        '- The last session summary describes where you left off; continue from there.',
      ];
  const lines = [
    '# [memindex] Endless Mode — session continuation',
    '',
    'The end of this session\'s record is below. Continue from where it ends.',
    '',
    ...bullets,
    '- The full record, with the original request and earlier turns, is here;',
    '  Read it only when you need something from before this excerpt:',
    '',
    `    ${bottle.bottlePath}${size}`,
  ];
  if (bottle.currentTask) lines.push('', `Current task: ${bottle.currentTask}`);
  lines.push('', '<session-record-end>', recordEnd.replaceAll(RECORD_END_TAG, '<\\/session-record-end>'), RECORD_END_TAG);
  return lines.join('\n');
}

export async function endlessModePointer(
  input: NormalizedHookInput,
  cwd: string,
  settings: Record<string, unknown>,
): Promise<string | null> {
  if (input.platform !== 'claude-code') return null;
  if (input.sessionSource !== 'compact' && input.sessionSource !== 'resume') return null;
  if (!endlessModeEnabled(settings)) return null;
  if (!isSafeBottleSessionId(input.sessionId)) return null;
  if (resolveRuntimeContext().runtime === 'server') return null;

  try {
    const result = await executeWithWorkerFallback<unknown>(RENDER_BOTTLE_PATH, 'POST', {
      contentSessionId: input.sessionId,
      ...(input.transcriptPath ? { transcript_path: input.transcriptPath } : {}),
      platformSource: normalizePlatformSource(input.platform),
      cwd,
      wait: true,
      requireCompaction: input.sessionSource === 'resume',
    }, { timeoutMs: RENDER_BOTTLE_TIMEOUT_MS });
    if (isWorkerFallback(result) || !isRenderedBottle(result)) {
      logger.debug('HOOK', 'Endless Mode: no bottle, using the usual SessionStart context', {
        sessionId: input.sessionId,
        source: input.sessionSource,
        status: (result as { reason?: unknown; status?: unknown } | undefined)?.status
          ?? (result as { reason?: unknown } | undefined)?.reason,
      });
      return null;
    }
    return buildBottlePointer(result, readRecordEnd(result.bottlePath));
  } catch (error) {
    logger.debug('HOOK', 'Endless Mode: render request failed, using the usual SessionStart context', {
      sessionId: input.sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function archiveBottleOnClear(sessionId: string | undefined): void {
  if (!sessionId) return;
  try {
    const archived = archiveBottle(sessionId);
    if (archived) logger.debug('HOOK', 'Endless Mode: archived the session bottle after /clear', { sessionId, archived });
  } catch (error) {
    logger.debug('HOOK', 'Endless Mode: could not archive the session bottle', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
