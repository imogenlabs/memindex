// IO discipline (see src/shared/hook-io.ts): PURE helpers for the SessionStart
// handler. No stdout/stderr writes, no process.exit; logger.* only.
/**
 * Endless Mode (AMEM-74), the SessionStart half.
 *
 * After Claude Code compacts a session, the model keeps only a short summary.
 * The full record survives on disk (the transcript and MemIndex's database),
 * so SessionStart asks the worker to write the session's record (the
 * "bottle") and hands Claude a short pointer to it: read this file, continue
 * from where it ends. The pointer is small; the bottle comes in through a
 * Read, which the next compaction drops first, so records never pile up
 * across compactions.
 *
 * Any failure (worker down, nothing to render, a slow render) returns null and
 * SessionStart does exactly what it did before Endless Mode existed.
 */
import type { NormalizedHookInput } from '../types.js';
import { executeWithWorkerFallback, isWorkerFallback } from '../../shared/worker-utils.js';
import { archiveBottle, isSafeBottleSessionId } from '../../shared/bottle-files.js';
import { resolveRuntimeContext } from '../../services/hooks/runtime-selector.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { logger } from '../../utils/logger.js';

export const RENDER_BOTTLE_PATH = '/api/sessions/render-bottle';

/** One budget for the worker check and the render; SessionStart's own limit is 60 s. */
export const RENDER_BOTTLE_TIMEOUT_MS = 10_000;

interface RenderedBottleResponse {
  status: 'rendered';
  bottlePath: string;
  mode: 'full' | 'reconstructed';
  lineCount?: number;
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

/**
 * Past this many lines the pointer asks for the end of the record first. A
 * marathon session's record can be bigger than the context Claude just got
 * back; reading all of it would compact the session again, and the next
 * SessionStart would start the same read over.
 */
export const BOTTLE_TAIL_LINES = 800;

/** The short block SessionStart injects: where the record is and how to use it. */
export function buildBottlePointer(bottle: { bottlePath: string; mode: 'full' | 'reconstructed'; lineCount?: number; currentTask?: string | null }): string {
  const size = bottle.lineCount ? `  (${bottle.lineCount} lines)` : '';
  const howToRead = bottle.lineCount && bottle.lineCount > BOTTLE_TAIL_LINES
    ? `- It is long. Read its last part first (offset ${bottle.lineCount - BOTTLE_TAIL_LINES + 1}), then earlier parts only when you need something from them; the original request is at the top.`
    : '- If it is longer than one Read allows, read it in parts (offset and limit) through to the end; the end matters most.';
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

/**
 * The pointer to inject for this SessionStart, or null to keep today's
 * behaviour. Runs only for Claude Code on the worker runtime: in server
 * runtime there is no local worker or database to render from.
 *
 * - compact: render and point.
 * - resume: render and point only when the session was compacted before.
 *   A never-compacted resume gets its whole conversation back from Claude
 *   Code, and SessionStart deliberately adds nothing then, to keep the
 *   prompt cache (see context.ts).
 */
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
    return buildBottlePointer(result);
  } catch (error) {
    logger.debug('HOOK', 'Endless Mode: render request failed, using the usual SessionStart context', {
      sessionId: input.sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** `/clear` ends the old session on purpose: move its bottle to the archive. Never throws. */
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
