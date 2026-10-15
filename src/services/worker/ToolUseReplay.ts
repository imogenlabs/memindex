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
 * A session this process is running owns its own pending rows, so only
 * sessions the buffer no longer holds are replayed. Replaying twice is safe:
 * the buffer dedups on the original tool_use_id and the first replay makes the
 * session live.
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
    getSession(sessionDbId: number): unknown;
    queueObservation(sessionDbId: number, data: ObservationData, enqueuedAtEpochMs?: number): void;
  };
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
  const candidates = deps.store.findSessionsWithPendingToolUses(TOOL_USE_REPLAY_MAX_SESSIONS)
    .filter(candidate => !deps.sessionManager.getSession(candidate.session_db_id));

  for (const candidate of candidates) {
    try {
      const rows = deps.store.getPendingToolUses(candidate.content_session_id);
      for (const row of rows) {
        deps.sessionManager.queueObservation(candidate.session_db_id, {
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
      }
      result.replayedSessions++;
      result.replayedToolUses += rows.length;
      logger.info('SESSION', 'Replaying tool uses a restart cut off from the observer', {
        sessionId: candidate.session_db_id,
        source,
        contentSessionId: candidate.content_session_id,
        toolUses: rows.length,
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
