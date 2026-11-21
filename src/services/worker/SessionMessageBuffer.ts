import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import type { SummaryJobStore } from './SummaryJobStore.js';
import type { PendingMessage, PendingMessageWithId } from '../worker-types.js';
import { logger } from '../../utils/logger.js';

export const IDLE_TIMEOUT_MS = 3 * 60 * 1000;
const IDLE_WAIT_SLICE_MS = 1_000;

export type SummaryOutcome = 'stored' | 'skipped' | 'discarded';

interface BufferedMessage {
  id: number;
  message: PendingMessage;
  claimed: boolean;
  parked: boolean;
  parkedClientAttemptId?: string;
  enqueuedAt: number;
}

export interface DrainOptions {
  sessionDbId: number;
  signal: AbortSignal;
  onIdleTimeout?: () => void;
  idleTimeoutMs?: number;
  shouldReleaseIdleSlot?: () => boolean;
}

export class SessionMessageBuffer {
  private readonly buffers = new Map<number, BufferedMessage[]>();
  private readonly events = new Map<number, EventEmitter>();
  private readonly seenToolUseIds = new Map<number, Set<string>>();
  private nextId = 1;

  constructor(
    private readonly onMutate?: () => void,
    private readonly summaryJobs?: () => SummaryJobStore | undefined,
  ) {}

  enqueue(sessionDbId: number, message: PendingMessage, enqueuedAt = Date.now()): number {
    if (message.type === 'summarize' && this.summaryJobs) {
      const jobs = this.summaryJobs();
      if (jobs) {
        message = { ...message, summaryJobKey: message.summaryJobKey ?? randomUUID() };
        const existing = this.buffers.get(sessionDbId)?.find(m => m.message.summaryJobKey === message.summaryJobKey);
        if (existing) return existing.id;
        const job = jobs.enqueue(message.summaryJobKey!, sessionDbId, message, enqueuedAt);
        if (job.state === 'done') return 0;
        message = JSON.parse(job.message);
        enqueuedAt = job.enqueued_at;
      }
    }
    const toolUseId = message.toolUseId;
    if (toolUseId) {
      const seen = this.getSeen(sessionDbId);
      if (seen.has(toolUseId)) {
        return 0;
      }
      seen.add(toolUseId);
    }

    const id = this.nextId++;
    this.getList(sessionDbId).push({ id, message, claimed: false, parked: false, enqueuedAt });
    this.onMutate?.();
    this.signal(sessionDbId);
    return id;
  }

  confirm(messageId: number, summaryOutcome: SummaryOutcome = 'discarded'): number {
    for (const [sessionDbId, list] of this.buffers) {
      const idx = list.findIndex(m => m.id === messageId);
      if (idx !== -1) {
        this.completeSummary(list[idx], summaryOutcome);
        const [removed] = list.splice(idx, 1);
        if (removed.message.type === 'summarize') {
          const event = summaryOutcome === 'discarded' ? 'summary-discarded' : 'summary-confirmed';
          this.events.get(sessionDbId)?.emit(event, messageId);
        }
        this.onMutate?.();
        return 1;
      }
    }
    return 0;
  }

  waitForSummaries(sessionDbId: number, timeoutMs?: number, messageId?: number, waitWhileParked = false): Promise<boolean> {
    const summaries = (this.buffers.get(sessionDbId) ?? []).filter(m =>
      m.message.type === 'summarize' && (messageId === undefined || m.id === messageId));
    if (summaries.length === 0) return Promise.resolve(messageId === undefined);
    if (!waitWhileParked && summaries.some(m => m.parked)) return Promise.resolve(false);
    const remaining = new Set(summaries.map(m => m.id));
    const events = this.getEvents(sessionDbId);

    return new Promise<boolean>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (stored: boolean) => {
        if (timer !== undefined) clearTimeout(timer);
        events.off('summary-confirmed', onConfirmed);
        events.off('summary-discarded', onDiscarded);
        events.off('summary-parked', onDiscarded);
        resolve(stored);
      };
      const onConfirmed = (messageId: number) => {
        remaining.delete(messageId);
        if (remaining.size === 0) finish(true);
      };
      const onDiscarded = (messageId?: number) => {
        if (messageId === undefined || remaining.has(messageId)) finish(false);
      };
      events.on('summary-confirmed', onConfirmed);
      events.on('summary-discarded', onDiscarded);
      if (!waitWhileParked) events.on('summary-parked', onDiscarded);
      if (timeoutMs !== undefined) timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  resetClaimed(sessionDbId: number): number {
    const list = this.buffers.get(sessionDbId);
    if (!list) return 0;
    let reset = 0;
    for (const m of list) {
      if (m.claimed) {
        m.claimed = false;
        reset++;
      }
    }
    if (reset > 0) {
      this.onMutate?.();
      this.signal(sessionDbId);
    }
    return reset;
  }

  unclaim(sessionDbId: number, messageId: number): void {
    const message = this.buffers.get(sessionDbId)?.find(m => m.id === messageId);
    if (!message?.claimed) return;
    message.claimed = false;
    this.onMutate?.();
  }

  park(sessionDbId: number, messageIds: readonly number[], clientAttemptId: string): number[] {
    const wanted = new Set(messageIds);
    const parkedIds: number[] = [];
    for (const m of this.buffers.get(sessionDbId) ?? []) {
      if (wanted.has(m.id) && !m.parked) {
        if (m.message.summaryJobKey) this.summaryJobs?.()?.park(m.message.summaryJobKey, clientAttemptId);
        m.parked = true;
        m.parkedClientAttemptId = clientAttemptId;
        m.claimed = false;
        parkedIds.push(m.id);
        if (m.message.type === 'summarize') {
          this.events.get(sessionDbId)?.emit('summary-parked', m.id);
        }
      }
    }
    if (parkedIds.length > 0) this.onMutate?.();
    return parkedIds;
  }

  getParkedMessages(sessionDbId: number): Array<{ messageId: number; clientAttemptId: string | undefined }> {
    return (this.buffers.get(sessionDbId) ?? [])
      .filter(m => m.parked)
      .map(m => ({ messageId: m.id, clientAttemptId: m.parkedClientAttemptId }));
  }

  unpark(sessionDbId: number, messageIds?: readonly number[]): number[] {
    const wanted = messageIds ? new Set(messageIds) : undefined;
    const unparkedIds: number[] = [];
    for (const m of this.buffers.get(sessionDbId) ?? []) {
      if (m.parked && (!wanted || wanted.has(m.id))) {
        if (m.message.summaryJobKey) this.summaryJobs?.()?.unpark(m.message.summaryJobKey);
        m.parked = false;
        m.parkedClientAttemptId = undefined;
        unparkedIds.push(m.id);
      }
    }
    if (unparkedIds.length > 0) {
      this.onMutate?.();
      this.signal(sessionDbId);
    }
    return unparkedIds;
  }

  clear(sessionDbId: number): number {
    for (const message of this.buffers.get(sessionDbId) ?? []) this.completeSummary(message, 'discarded');
    const cleared = this.buffers.get(sessionDbId)?.length ?? 0;
    this.buffers.delete(sessionDbId);
    this.events.get(sessionDbId)?.emit('summary-discarded');
    this.seenToolUseIds.delete(sessionDbId);
    if (cleared > 0) {
      this.onMutate?.();
    }
    return cleared;
  }

  clearUnclaimed(sessionDbId: number): number {
    const list = this.buffers.get(sessionDbId) ?? [];
    const kept = list.filter(message => message.claimed);
    const removed = list.filter(message => !message.claimed);
    if (removed.length === 0) return 0;
    for (const message of removed) this.completeSummary(message, 'discarded');
    if (removed.some(message => message.message.type === 'summarize')) this.events.get(sessionDbId)?.emit('summary-discarded');
    if (kept.length) this.buffers.set(sessionDbId, kept);
    else this.buffers.delete(sessionDbId);
    this.onMutate?.();
    return removed.length;
  }

  discardKeepingDedup(sessionDbId: number): number {
    for (const message of this.buffers.get(sessionDbId) ?? []) this.completeSummary(message, 'discarded');
    const discarded = this.buffers.get(sessionDbId)?.length ?? 0;
    this.buffers.delete(sessionDbId);
    this.events.get(sessionDbId)?.emit('summary-discarded');
    if (discarded > 0) this.onMutate?.();
    return discarded;
  }

  dispose(sessionDbId: number): void {
    this.buffers.delete(sessionDbId);
    this.events.get(sessionDbId)?.emit('summary-discarded');
    this.seenToolUseIds.delete(sessionDbId);
    this.events.get(sessionDbId)?.removeAllListeners();
    this.events.delete(sessionDbId);
  }

  private completeSummary(message: BufferedMessage, outcome: SummaryOutcome): void {
    if (message.message.summaryJobKey) this.summaryJobs?.()?.complete(message.message.summaryJobKey, outcome);
  }

  getPendingCount(sessionDbId: number): number {
    return (this.buffers.get(sessionDbId) ?? []).filter(m => !m.parked).length;
  }

  getLastAssignedId(): number {
    return this.nextId - 1;
  }

  getOldestPendingId(sessionDbId: number): number | null {
    let oldest: number | null = null;
    for (const message of this.buffers.get(sessionDbId) ?? []) {
      if (oldest === null || message.id < oldest) oldest = message.id;
    }
    return oldest;
  }

  getTotalDepth(): number {
    let total = 0;
    for (const list of this.buffers.values()) {
      total += list.filter(m => !m.parked).length;
    }
    return total;
  }

  getMessagesByIds(sessionDbId: number, messageIds?: number[]): PendingMessageWithId[] {
    if (messageIds?.length === 0) {
      return [];
    }

    const lookup = new Map<number, PendingMessageWithId>();
    for (const buffered of this.buffers.get(sessionDbId) ?? []) {
      lookup.set(buffered.id, {
        ...buffered.message,
        _persistentId: buffered.id,
        _originalTimestamp: buffered.enqueuedAt,
      });
    }

    const messages: PendingMessageWithId[] = [];
    for (const messageId of messageIds ?? lookup.keys()) {
      const message = lookup.get(messageId);
      if (message) {
        messages.push(message);
      }
    }
    return messages;
  }

  peekTypes(sessionDbId: number): Array<{ message_type: string; tool_name: string | null }> {
    return (this.buffers.get(sessionDbId) ?? []).filter(m => !m.parked).map(m => ({
      message_type: m.message.type,
      tool_name: m.message.tool_name ?? null
    }));
  }

  async *drain(options: DrainOptions): AsyncIterableIterator<PendingMessageWithId> {
    const { sessionDbId, signal, onIdleTimeout, idleTimeoutMs = IDLE_TIMEOUT_MS } = options;
    let lastActivityTime = Date.now();

    while (!signal.aborted) {
      const claimed = this.claimNext(sessionDbId);
      if (claimed) {
        yield {
          ...claimed.message,
          _persistentId: claimed.id,
          _originalTimestamp: claimed.enqueuedAt
        };
        lastActivityTime = Date.now();
        continue;
      }

      const received = await this.waitForMessage(sessionDbId, signal, Math.min(idleTimeoutMs, IDLE_WAIT_SLICE_MS));
      if (!received && !signal.aborted) {
        const idleDuration = Date.now() - lastActivityTime;
        if (idleDuration >= idleTimeoutMs || options.shouldReleaseIdleSlot?.()) {
          logger.info('SESSION', 'Releasing idle generator subprocess', {
            sessionDbId,
            idleDurationMs: idleDuration,
            thresholdMs: idleTimeoutMs
          });
          onIdleTimeout?.();
          return;
        }
      } else {
        lastActivityTime = Date.now();
      }
    }
  }

  claimNextMatching(sessionDbId: number, accepts: (message: PendingMessageWithId) => boolean): PendingMessageWithId | null {
    const next = this.buffers.get(sessionDbId)?.find(message => !message.claimed && !message.parked);
    if (!next) return null;
    const message = { ...next.message, _persistentId: next.id, _originalTimestamp: next.enqueuedAt };
    if (!accepts(message)) return null;
    next.claimed = true;
    this.onMutate?.();
    return message;
  }

  private claimNext(sessionDbId: number): BufferedMessage | null {
    const list = this.buffers.get(sessionDbId);
    if (!list) return null;
    const next = list.find(m => !m.claimed && !m.parked);
    if (!next) return null;
    next.claimed = true;
    this.onMutate?.();
    return next;
  }

  private waitForMessage(sessionDbId: number, signal: AbortSignal, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const events = this.getEvents(sessionDbId);
      let timeoutId: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
        events.off('message', onMessage);
        signal.removeEventListener('abort', onAbort);
      };

      const onMessage = () => {
        cleanup();
        resolve(true);
      };
      const onAbort = () => {
        cleanup();
        resolve(false);
      };
      const onTimeout = () => {
        cleanup();
        resolve(false);
      };

      events.once('message', onMessage);
      signal.addEventListener('abort', onAbort, { once: true });
      timeoutId = setTimeout(onTimeout, timeoutMs);
    });
  }

  private getList(sessionDbId: number): BufferedMessage[] {
    let list = this.buffers.get(sessionDbId);
    if (!list) {
      list = [];
      this.buffers.set(sessionDbId, list);
    }
    return list;
  }

  private getSeen(sessionDbId: number): Set<string> {
    let seen = this.seenToolUseIds.get(sessionDbId);
    if (!seen) {
      seen = new Set<string>();
      this.seenToolUseIds.set(sessionDbId, seen);
    }
    return seen;
  }

  private getEvents(sessionDbId: number): EventEmitter {
    let events = this.events.get(sessionDbId);
    if (!events) {
      events = new EventEmitter();
      this.events.set(sessionDbId, events);
    }
    return events;
  }

  private signal(sessionDbId: number): void {
    this.events.get(sessionDbId)?.emit('message');
  }
}
