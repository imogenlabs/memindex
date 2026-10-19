import { closeSync, openSync, readSync } from 'fs';
import type { EventHandler } from '../types.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { logger } from '../../utils/logger.js';
import { contextHandler } from './context.js';

// Rollouts begin with session_meta, including potentially large base instructions.
// Read only that record and cap the allocation regardless of conversation size.
const MAX_METADATA_BYTES = 1024 * 1024;

function inheritedHistory(transcriptPath: string | undefined): boolean {
  if (!transcriptPath) return false;
  try {
    const fd = openSync(transcriptPath, 'r');
    try {
      const buffer = Buffer.alloc(MAX_METADATA_BYTES);
      const length = readSync(fd, buffer, 0, buffer.length, 0);
      const text = buffer.toString('utf8', 0, length);
      const newline = text.indexOf('\n');
      const record = JSON.parse(newline === -1 ? text : text.slice(0, newline));
      const fork = record?.payload?.forked_from_id;
      return record?.type === 'session_meta' && typeof fork === 'string' && fork.trim().length > 0;
    } finally {
      closeSync(fd);
    }
  } catch (error: unknown) {
    logger.debug('HOOK', 'Could not read Codex subagent metadata; injecting startup memory', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export const subagentContextHandler: EventHandler = {
  async execute(input) {
    // Parent attribution is present for fresh children too. Only forked_from_id
    // establishes that the parent's conversation (and timeline) was inherited.
    if (inheritedHistory(input.transcriptPath)) {
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const { hookSpecificOutput, ...result } = await contextHandler.execute(input);
    const additionalContext = hookSpecificOutput?.additionalContext;
    // Codex stores even an empty context as a message. Preserve any user notice
    // while omitting that empty message when no memory was rendered.
    return additionalContext
      ? { ...result, hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext } }
      : result;
  },
};
