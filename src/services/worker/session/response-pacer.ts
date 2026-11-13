import type { ActiveSession } from '../../worker-types.js';
import { logger } from '../../../utils/logger.js';

export type PacerWaitOutcome = 'answered' | 'aborted' | 'closed' | 'stalled';

export const RESPONSE_STALL_MS = 3 * 60 * 1000;

export const RESPONSE_STALL_RESUME_DELAY_MS = 30_000;

export const MAX_CONSECUTIVE_STALL_RESUMES = 3;

export const MAX_CONSECUTIVE_SDK_STREAM_EXITS = 3;

export const MAX_CONSECUTIVE_RATE_LIMIT_RESUMES = 3;

export function planResponseStallResume(session: ActiveSession): { resume: boolean; attempts: number } {
  return planBoundedResume(session, 'consecutiveResponseStalls', MAX_CONSECUTIVE_STALL_RESUMES);
}

export function planRateLimitResume(session: ActiveSession): { resume: boolean; attempts: number } {
  return planBoundedResume(session, 'consecutiveRateLimitResumes', MAX_CONSECUTIVE_RATE_LIMIT_RESUMES);
}

function planBoundedResume(
  session: ActiveSession,
  counter: 'consecutiveResponseStalls' | 'consecutiveRateLimitResumes',
  maxResumes: number,
): { resume: boolean; attempts: number } {
  const attempts = (session[counter] ?? 0) + 1;
  session[counter] = attempts;
  return { resume: attempts <= maxResumes, attempts };
}

export class ObserverResponsePacer {
  private answeredTurns = 0;
  private closed = false;
  private stalled = false;
  private wake: (() => void) | null = null;
  private rearm: ((graceMs: number) => void) | null = null;
  private suspend: (() => void) | null = null;
  private processing = false;

  mark(): number {
    return this.answeredTurns;
  }

  answer(): void {
    this.answeredTurns += 1;
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  activity(graceMs = 0): void {
    this.rearm?.(graceMs);
  }

  processingStarted(): void {
    this.processing = true;
    this.suspend?.();
  }

  processingFinished(): void {
    this.processing = false;
    this.rearm?.(0);
  }

  get hasStalled(): boolean {
    return this.stalled;
  }

  waitForAnswer(since: number, signal: AbortSignal, stallMs: number): Promise<PacerWaitOutcome> {
    const settled = (): PacerWaitOutcome | null => {
      if (signal.aborted) return 'aborted';
      if (this.closed) return 'closed';
      if (this.answeredTurns > since) return 'answered';
      return null;
    };
    const immediate = settled();
    if (immediate) return Promise.resolve(immediate);

    return new Promise<PacerWaitOutcome>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = (graceMs: number) => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        if (this.processing) return;
        timer = setTimeout(() => {
          this.stalled = true;
          logger.debug('SDK', 'Observer response pacer stalled; fencing late frames', { stallMs, graceMs });
          finish('stalled');
        }, stallMs + Math.max(0, graceMs));
        timer.unref?.();
      };
      const finish = (outcome: PacerWaitOutcome) => {
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.wake = null;
        this.rearm = null;
        this.suspend = null;
        resolve(outcome);
      };
      const onAbort = () => finish('aborted');
      this.wake = () => {
        const outcome = settled();
        if (outcome) finish(outcome);
      };
      this.rearm = arm;
      this.suspend = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
      };
      signal.addEventListener('abort', onAbort, { once: true });
      arm(0);
    });
  }
}
