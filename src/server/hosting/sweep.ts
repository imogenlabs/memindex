// SPDX-License-Identifier: Apache-2.0
//
// Deletes the data of teams whose 30 days after cancellation are up. Same
// shape as the generation worker's stale-job sweep: once at boot, then on a
// timer, never overlapping itself. sweepOnce() is public so a test can run it
// with a fake clock.

import { logger } from '../../utils/logger.js';
import type { HostingStore } from './store.js';

export const DEFAULT_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export class HostingSweeper {
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;

  constructor(
    private readonly store: HostingStore,
    private readonly intervalMs = DEFAULT_SWEEP_INTERVAL_MS,
    private readonly now: () => Date = () => new Date(),
  ) {}

  start(): void {
    if (this.timer) return;
    void this.sweepOnce();
    this.timer = setInterval(() => { void this.sweepOnce(); }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async sweepOnce(at: Date = this.now()): Promise<string[]> {
    if (this.inFlight) return [];
    this.inFlight = true;
    try {
      const deleted = await this.store.sweepDue(at);
      if (deleted.length > 0) {
        logger.info('HOSTING', 'deleted the data of teams past their retention', { count: deleted.length });
      }
      return deleted;
    } catch (error) {
      logger.error('HOSTING', 'retention sweep failed', {}, error instanceof Error ? error : new Error(String(error)));
      return [];
    } finally {
      this.inFlight = false;
    }
  }
}
