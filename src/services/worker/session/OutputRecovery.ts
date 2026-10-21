import type { ActiveSession } from '../../worker-types.js';

export type RejectedOutputDisposition = 'retry' | 'drop';

export function recordRejectedOutput(session: ActiveSession): RejectedOutputDisposition {
  const batchKey = String(session.claimedMessageIds[0] ?? '');
  if (session.invalidOutputBatchKey !== batchKey) {
    session.invalidOutputBatchKey = batchKey;
    session.consecutiveInvalidOutputs = 0;
  }
  session.consecutiveInvalidOutputs += 1;
  return session.consecutiveInvalidOutputs === 1 ? 'retry' : 'drop';
}

export function clearRejectedOutput(session: ActiveSession): void {
  session.consecutiveInvalidOutputs = 0;
  session.invalidOutputBatchKey = null;
}
