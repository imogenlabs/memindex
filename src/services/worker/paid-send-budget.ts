import { randomUUID } from 'crypto';
import type { ActiveSession } from '../worker-types.js';

export const DEFAULT_MAX_PAID_SENDS_PER_BATCH = 2;

export class PaidSendBudget {
  readonly clientAttemptId = randomUUID();
  readonly batchMessageIds = new Set<number>();
  private paidSendsSpent = 0;

  constructor(
    readonly batchHeadMessageId: number,
    readonly maxPaidSends: number = DEFAULT_MAX_PAID_SENDS_PER_BATCH,
    private readonly persistBeforeSend?: (clientAttemptId: string, sent: boolean) => void,
  ) {}

  reservePaidSend(): void {
    this.persistBeforeSend?.(this.clientAttemptId, true);
  }

  releaseUnspentReservation(): void {
    if (this.paidSendsSpent === 0) this.persistBeforeSend?.(this.clientAttemptId, false);
  }

  get spentPaidSends(): number {
    return this.paidSendsSpent;
  }

  hasRemainingPaidSend(): boolean {
    return this.paidSendsSpent < this.maxPaidSends;
  }

  recordPaidSend(): void {
    this.paidSendsSpent += 1;
  }
}

export function paidSendBudgetForClaimedBatch(session: ActiveSession): PaidSendBudget | undefined {
  const batchHeadMessageId = session.claimedMessageIds[0];
  if (batchHeadMessageId === undefined) return undefined;
  if (session.paidSendBudget?.batchHeadMessageId !== batchHeadMessageId) {
    session.paidSendBudget = new PaidSendBudget(batchHeadMessageId, DEFAULT_MAX_PAID_SENDS_PER_BATCH, session.persistSummaryPaidSend);
  }
  for (const messageId of session.claimedMessageIds) {
    session.paidSendBudget.batchMessageIds.add(messageId);
  }
  return session.paidSendBudget;
}

/**
 * Whether the claimed batch may not be sent again.
 */
export function isClaimedBatchOutOfPaidSends(session: ActiveSession): boolean {
  return paidSendBudgetForClaimedBatch(session)?.hasRemainingPaidSend() === false;
}
