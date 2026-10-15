/**
 * Replay of tool uses a restart cut off from the observer (#4580).
 *
 * The message buffer lives in RAM, so a worker that restarts while the
 * provider is cooling down (or while anything else holds the generator back)
 * loses everything queued behind it. Each tool use now carries a durable
 * disposition (tool-uses.ts), and this puts the ones still `pending` back into
 * the buffer. `sent`, `parked` and `done` rows are never replayed: a sent batch
 * may have been billed, a parked one needs an operator's resend, and a done one
 * is consumed even when it stored no observation.
 *
 * Replay goes tool use by tool use, never session by session: a hook spool
 * drain can reach a session before the replay does, and that must not hide the
 * older rows behind it. Replaying twice is safe, because the buffer dedups on
 * the original tool_use_id.
 */
import { logger } from '../../utils/logger.js';
import type { ObservationData } from '../worker-types.js';
import type { ToolUseRow, PendingToolUseSession } from '../sqlite/tool-uses.js';

/**
 * Upper bound on sessions read in one replay. Replay runs once per start and
 * nothing else looks at sessions the buffer no longer holds, so it takes every
 * session it finds; the bound only keeps a corrupt table from loading forever.
 */
export const TOOL_USE_REPLAY_MAX_SESSIONS = 1000;

export interface ToolUseReplayDeps {
  store: {
    findSessionsWithPendingToolUses(limit: number): PendingToolUseSession[];
    getPendingToolUses(contentSessionId: string): ToolUseRow[];
  };
  sessionManager: {
    /** Returns the buffer id, or 0 when the tool use is already buffered. */
    queueObservation(sessionDbId: number, data: ObservationData, enqueuedAtEpochMs?: number): number;
  };
  /**
   * Whether the user's CURRENT settings now keep this tool use from the
   * observer (an excluded project, a skipped tool). Ingest checked when the
   * row was captured; the settings may have changed since.
   */
  isExcluded(row: ToolUseRow): boolean;
  /** Mark rows the settings now exclude as handled, so they are not asked about at every start. */
  markExcluded(contentSessionId: string, toolUseIds: string[]): void;
  ensureGeneratorRunning(sessionDbId: number, source: string): void | Promise<void>;
}

export interface ToolUseReplayResult {
  /** Sessions put back in the buffer. */
  replayedSessions: number;
  /** Tool uses queued across them. */
  replayedToolUses: number;
}

export async function replayPendingToolUses(
  deps: ToolUseReplayDeps,
  source: string,
): Promise<ToolUseReplayResult> {
  const result: ToolUseReplayResult = { replayedSessions: 0, replayedToolUses: 0 };
  const candidates = deps.store.findSessionsWithPendingToolUses(TOOL_USE_REPLAY_MAX_SESSIONS);

  for (const candidate of candidates) {
    try {
      const pending = deps.store.getPendingToolUses(candidate.content_session_id);
      const excluded = pending.filter(row => deps.isExcluded(row));
      if (excluded.length > 0) deps.markExcluded(candidate.content_session_id, excluded.map(row => row.tool_use_id));
      const rows = pending.filter(row => !excluded.includes(row));
      let queued = 0;
      for (const row of rows) {
        const messageId = deps.sessionManager.queueObservation(candidate.session_db_id, {
          tool_name: row.tool_name,
          tool_input: row.tool_input ?? '{}',
          tool_response: row.tool_response ?? '{}',
          prompt_number: row.prompt_number ?? 0,
          cwd: row.cwd ?? '',
          agentId: row.agent_id ?? undefined,
          agentType: row.agent_type ?? undefined,
          toolUseId: row.tool_use_id,
          // The stored capture time, so the observation is dated when the tool ran, not at restart.
        }, row.created_at_epoch);
        if (messageId !== 0) queued++;
      }
      if (queued === 0) continue;
      result.replayedSessions++;
      result.replayedToolUses += queued;
      logger.info('SESSION', 'Replaying tool uses a restart cut off from the observer', {
        sessionId: candidate.session_db_id,
        source,
        contentSessionId: candidate.content_session_id,
        toolUses: queued,
        excluded: excluded.length,
      });
      await deps.ensureGeneratorRunning(candidate.session_db_id, `tool-use-replay:${source}`);
    } catch (error) {
      // One bad session (its row is gone, its generator will not start) must
      // not strand the ones behind it. Its tool uses stay `pending`, so the
      // next round tries again.
      logger.warn('SESSION', 'Tool use replay failed for a session', {
        sessionId: candidate.session_db_id,
        source,
      }, error instanceof Error ? error : new Error(String(error)));
    }
  }
  return result;
}
