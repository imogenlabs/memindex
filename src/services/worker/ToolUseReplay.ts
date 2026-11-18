import { logger } from '../../utils/logger.js';
import type { ObservationData } from '../worker-types.js';
import type { ToolUseRow, PendingToolUseSession } from '../sqlite/tool-uses.js';

export const TOOL_USE_REPLAY_MAX_SESSIONS = 1000;

export interface ToolUseReplayDeps {
  store: {
    findSessionsWithPendingToolUses(limit: number): PendingToolUseSession[];
    getPendingToolUses(contentSessionId: string, sessionDbId?: number): ToolUseRow[];
  };
  sessionManager: {
    queueObservation(sessionDbId: number, data: ObservationData, enqueuedAtEpochMs?: number): number;
  };
  isExcluded(row: ToolUseRow): boolean;
  markExcluded(contentSessionId: string, toolUseIds: string[], platformSource?: string): void;
  ensureGeneratorRunning(sessionDbId: number, source: string): void | Promise<void>;
}

export interface ToolUseReplayResult {
  replayedSessions: number;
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
      const pending = deps.store.getPendingToolUses(candidate.content_session_id, candidate.session_db_id);
      const excluded = pending.filter(row => deps.isExcluded(row));
      for (const platformSource of new Set(excluded.map(row => row.platform_source))) {
        deps.markExcluded(candidate.content_session_id,
          excluded.filter(row => row.platform_source === platformSource).map(row => row.tool_use_id), platformSource);
      }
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
      logger.warn('SESSION', 'Tool use replay failed for a session', {
        sessionId: candidate.session_db_id,
        source,
      }, error instanceof Error ? error : new Error(String(error)));
    }
  }
  return result;
}
