import type { EventHandler } from '../types.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { markTimelinePending } from '../../shared/codex-compaction-gate.js';

export const postCompactHandler: EventHandler = {
  async execute(input) {
    if (input.platform === 'codex') markTimelinePending(input.sessionId, input.agentId);
    return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
  },
};
