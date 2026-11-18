import { describe, it, expect, beforeEach, afterEach, afterAll } from 'bun:test';
import type { ActiveSession } from '../../src/services/worker-types.js';
import { getQuotaCooldown, resetQuotaCooldownsForTesting } from '../../src/shared/quota-cooldown.js';
import { resetDependencyStatusesForTesting } from '../../src/shared/dependency-health.js';
import { globalRateLimitStore } from '../../src/services/worker/RateLimitStore.js';
import * as observerHealth from '../../src/shared/observer-health.js';
import { SessionMessageBuffer } from '../../src/services/worker/SessionMessageBuffer.js';

const { SessionRoutes } = await import('../../src/services/worker/http/routes/SessionRoutes.js');
const { OBSERVER_TEXT_QUOTA_MESSAGE, quotaPauseForExit } = await import('../../src/services/worker/session/GeneratorRunner.js');
const {
  MAX_CONSECUTIVE_STALL_RESUMES,
  RESPONSE_STALL_RESUME_DELAY_MS,
} = await import('../../src/services/worker/session/response-pacer.js');

function makeSession(): ActiveSession {
  return {
    sessionDbId: 77,
    contentSessionId: 'content-77',
    memorySessionId: 'memory-77',
    project: 'project',
    platformSource: 'claude',
    userPrompt: 'prompt',
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber: 3,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: null,
    claimedMessageIds: [],
    conversationHistory: [],
    currentProvider: null,
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    consecutiveContextOverflows: 0,
    lastGeneratorActivity: Date.now(),
  };
}

function nextTick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

function buildRoutes(session: ActiveSession, startSession: () => Promise<void>) {
  let finalizeCalls = 0;
  let removed = 0;
  let active: ActiveSession | undefined = session;

  const buffer = new SessionMessageBuffer();
  const firstId = buffer.enqueue(session.sessionDbId, { type: 'observation', tool_name: 'Read', toolUseId: 'held-work' });
  const sessionManager = {
    getSession: () => active,
    getMessageBuffer: () => buffer,
    discardBufferedWork: () => {
      session.claimedMessageIds = [];
      session.earliestPendingTimestamp = null;
      return buffer.discardKeepingDedup(session.sessionDbId);
    },
    removeSessionImmediate: () => {
      removed += 1;
      active = undefined;
    },
  };

  const routes = new SessionRoutes(
    sessionManager as any,
    {} as any,
    { startSession } as any,
    { startSession: async () => {} } as any,
    { startSession: async () => {} } as any,
    {} as any,
    {} as any,
    { finalizeSession: async () => { finalizeCalls += 1; } } as any,
  );

  return { routes, buffer, firstId, stats: () => ({ finalizeCalls, removed, active }) };
}

describe('observer resumes itself after recycling its conversation (#3800)', () => {
  beforeEach(() => {
    resetQuotaCooldownsForTesting();
    resetDependencyStatusesForTesting();
  });

  afterAll(() => {
    resetQuotaCooldownsForTesting();
  });

  it('starts a replacement generation without waiting for another captured tool call', async () => {
    const session = makeSession();
    let starts = 0;

    const { routes } = buildRoutes(session, async () => {
      starts += 1;
      if (starts === 1) {
        session.abortReason = 'overflow:recycle';
        return;
      }
      await new Promise<void>(() => {});
    });

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;
    await nextTick();

    expect(starts).toBe(2);
  });

  it('resumes buffered work at once after a generator ends at a message boundary to switch providers (#4846)', async () => {
    const session = makeSession();
    let starts = 0;

    const { routes, stats } = buildRoutes(session, async () => {
      starts += 1;
      if (starts === 1) {
        session.abortReason = 'provider_switch:boundary';
        return;
      }
      await new Promise<void>(() => {});
    });

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;
    await nextTick();

    // Kept, not finalized, and restarted without waiting for another tool call.
    expect(starts).toBe(2);
    expect(stats().finalizeCalls).toBe(0);
    expect(stats().removed).toBe(0);
  });

  it('does not resume once the recycle budget is exhausted', async () => {
    const session = makeSession();
    let starts = 0;

    const { routes } = buildRoutes(session, async () => {
      starts += 1;
      session.abortReason = 'overflow:exhausted';
    });

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;
    await nextTick();

    expect(starts).toBe(1);
  });

  it('does not resume on a quota pause — that one waits for the user', async () => {
    const session = makeSession();
    let starts = 0;

    const { routes } = buildRoutes(session, async () => {
      starts += 1;
      session.abortReason = 'quota:weekly';
    });

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;
    await nextTick();

    expect(starts).toBe(1);
  });

  it('books a reserve-threshold abort as the guard pause it was, in the ledger and the cooldown', async () => {
    const session = makeSession();
    const savedSevenDay = globalRateLimitStore.get('seven_day');
    globalRateLimitStore.set({ rateLimitType: 'seven_day', utilization: 0.95 });
    try {
      const { routes, stats } = buildRoutes(session, async () => {
        session.abortReason = 'quota:seven_day:quota_guard';
        session.abortController.abort();
      });

      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;

      const health = observerHealth.readObserverHealth()!;
      expect(health.lastErrorKind).toBe('quota_guard');
      expect(health.lastErrorMessage).toContain('weekly Claude usage is 95.0%');
      expect(health.lastErrorMessage).toContain('pause threshold');
      expect(observerHealth.renderObserverHealthWarning(health)).toContain('paused to preserve your Claude allowance');
      expect(getQuotaCooldown('claude')?.message).toBe(health.lastErrorMessage);
      expect(getQuotaCooldown('claude')?.window).toBe('seven_day');
      expect(session.abortReason).toBeNull();
      expect(stats().finalizeCalls).toBe(0);
      expect(stats().removed).toBe(0);
    } finally {
      globalRateLimitStore.restoreForTesting('seven_day', savedSevenDay);
      observerHealth.recordObserverSuccess();
    }
  });

  it('keeps a provider refusal booked as exhausted after the snapshot changed', async () => {
    const session = makeSession();
    const savedSevenDay = globalRateLimitStore.get('seven_day');
    globalRateLimitStore.set({ rateLimitType: 'seven_day', status: 'allowed', utilization: 0.95 });
    try {
      const { routes } = buildRoutes(session, async () => {
        session.abortReason = 'quota:seven_day:quota_exhausted';
        session.abortController.abort();
      });

      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;

      const health = observerHealth.readObserverHealth()!;
      expect(health.lastErrorKind).toBe('quota_exhausted');
      expect(health.lastErrorMessage).not.toBe(observerHealth.AMBIGUOUS_QUOTA_MESSAGE);
    } finally {
      globalRateLimitStore.restoreForTesting('seven_day', savedSevenDay);
      observerHealth.recordObserverSuccess();
    }
  });

  it('books quota prose from a non-Claude provider as a spent allowance, not ambiguous', () => {
    const pause = quotaPauseForExit('openrouter', 'quota:observer_text');
    expect(pause).toEqual({ kind: 'quota_exhausted', message: OBSERVER_TEXT_QUOTA_MESSAGE });
    expect(observerHealth.renderObserverHealthWarning({
      consecutiveFailures: 3,
      lastErrorKind: pause.kind,
      lastErrorMessage: pause.message,
      lastErrorProvider: 'openrouter',
      failingSinceAt: Date.now(),
      lastSuccessAt: null,
      lastErrorAt: Date.now(),
    } as never)).toContain('used up');
  });

  it('does not resume on an auth pause', async () => {
    const session = makeSession();
    let starts = 0;

    const { routes } = buildRoutes(session, async () => {
      starts += 1;
      session.abortReason = 'auth:observer_text';
    });

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;
    await nextTick();

    expect(starts).toBe(1);
  });

  it('preserves the session across a recycle instead of finalizing it', async () => {
    const session = makeSession();
    let starts = 0;

    const { routes, stats } = buildRoutes(session, async () => {
      starts += 1;
      if (starts === 1) {
        session.abortReason = 'overflow:recycle';
        return;
      }
      await new Promise<void>(() => {});
    });

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;
    await nextTick();

    expect(stats().finalizeCalls).toBe(0);
    expect(stats().removed).toBe(0);
    expect(stats().active).toBe(session);
  });

  describe('after a response stall (#4066)', () => {
    const realSetTimeout = globalThis.setTimeout;
    let requestedDelays: number[] = [];

    beforeEach(() => {
      requestedDelays = [];
      globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (ms === RESPONSE_STALL_RESUME_DELAY_MS) {
          requestedDelays.push(ms);
          return realSetTimeout(fn, 0, ...args);
        }
        return realSetTimeout(fn, ms, ...args);
      }) as typeof setTimeout;
    });

    afterEach(() => {
      globalThis.setTimeout = realSetTimeout;
    });

    it('resumes the preserved backlog after a delay', async () => {
      const session = makeSession();
      let starts = 0;
      let pausedWhenScheduled: string | null | undefined;
      const delayOnly = globalThis.setTimeout;
      globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (ms === RESPONSE_STALL_RESUME_DELAY_MS) pausedWhenScheduled = session.pausedReason;
        return delayOnly(fn, ms, ...args);
      }) as typeof setTimeout;

      const { routes, stats } = buildRoutes(session, async () => {
        starts += 1;
        if (starts === 1) {
          session.abortReason = 'transport:response_stall';
          return;
        }
        await new Promise<void>(() => {});
      });

      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
      await nextTick();

      expect(requestedDelays).toEqual([RESPONSE_STALL_RESUME_DELAY_MS]);
      expect(starts).toBe(2);
      expect(session.consecutiveResponseStalls).toBe(1);
      expect(pausedWhenScheduled).toBe('response_stall');
      expect(session.pausedReason).toBeNull();
      expect(stats().finalizeCalls).toBe(0);
    });

    it('stops resuming once the consecutive stall cap is reached', async () => {
      const session = makeSession();
      session.consecutiveResponseStalls = MAX_CONSECUTIVE_STALL_RESUMES;
      let starts = 0;

      const { routes, stats, buffer } = buildRoutes(session, async () => {
        starts += 1;
        session.abortReason = 'transport:response_stall';
      });

      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
      await nextTick();

      expect(requestedDelays).toEqual([]);
      expect(starts).toBe(1);
      expect(session.pausedReason).toBe('transport');
      expect(session.stallResumesExhaustedAt).toBeGreaterThan(0);
      expect(buffer.getPendingCount(session.sessionDbId)).toBe(0);
      expect(buffer.enqueue(session.sessionDbId, { type: 'observation', toolUseId: 'held-work' })).toBe(0);
      expect(buffer.enqueue(session.sessionDbId, { type: 'observation', toolUseId: 'fresh-work' })).toBeGreaterThan(0);
      expect(stats().finalizeCalls).toBe(0);
      expect(stats().active).toBe(session);
    });
  });
});
