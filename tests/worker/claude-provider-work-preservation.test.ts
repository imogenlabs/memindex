import { describe, it, expect, beforeEach, afterEach, afterAll, mock, spyOn } from 'bun:test';
import codeMode from '../../plugin/modes/code.json';
import type { ActiveSession } from '../../src/services/worker-types.js';
import { paidSendBudgetForClaimedBatch } from '../../src/services/worker/paid-send-budget.js';
import * as observerHealth from '../../src/shared/observer-health.js';

const actualAgentSdk = { ...(await import('@anthropic-ai/claude-agent-sdk')) };
const actualFindClaude = { ...(await import('../../src/shared/find-claude-executable.js')) };
const actualEnvManager = { ...(await import('../../src/shared/EnvManager.js')) };
const actualProcessRegistry = { ...(await import('../../src/supervisor/process-registry.js')) };
const actualModeManager = { ...(await import('../../src/services/domain/ModeManager.js')) };
const actualContextGenerator = { ...(await import('../../src/services/context-generator.js')) };

class FakeSdk {
  readonly prompts: string[] = [];
  private outbox: unknown[] = [];
  private ended = false;
  private failure: Error | null = null;
  private inputDone = false;
  private wakeStream: (() => void) | null = null;
  private progressWaiters: Array<() => void> = [];

  constructor(prompt: AsyncIterable<any>, signal: AbortSignal | undefined) {
    signal?.addEventListener('abort', () => this.end(), { once: true });
    void this.pump(prompt);
  }

  private async pump(prompt: AsyncIterable<any>): Promise<void> {
    const iterator = prompt[Symbol.asyncIterator]();
    while (true) {
      const next = await iterator.next();
      if (next.done) {
        this.inputDone = true;
        this.notify();
        return;
      }
      this.prompts.push(String(next.value.message.content));
      this.notify();
    }
  }

  get inputFinished(): boolean {
    return this.inputDone;
  }

  answer(text: string): void {
    this.textFrame(text);
    this.result();
  }

  textFrame(text: string): void {
    this.push({ type: 'assistant', message: { content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 2 } } });
  }

  result(): void {
    this.push({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 10, output_tokens: 2 } });
  }

  failTurn(): void {
    this.push({ type: 'result', subtype: 'error_during_execution', is_error: true });
  }

  frame(message: Record<string, unknown>): void {
    this.push(message);
  }

  fail(error: Error): void {
    this.failure = error;
    this.wakeStream?.();
  }

  end(): void {
    this.ended = true;
    this.wakeStream?.();
    this.notify();
  }

  private push(message: unknown): void {
    this.outbox.push(message);
    this.wakeStream?.();
  }

  async *stream(): AsyncGenerator<unknown> {
    while (true) {
      while (this.outbox.length > 0) yield this.outbox.shift();
      if (this.failure) throw this.failure;
      if (this.ended) return;
      await new Promise<void>(resolve => { this.wakeStream = resolve; });
      this.wakeStream = null;
    }
  }

  private notify(): void {
    const waiters = this.progressWaiters;
    this.progressWaiters = [];
    for (const waiter of waiters) waiter();
  }

  async until(predicate: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`timed out waiting for: ${label}`);
      await Promise.race([
        new Promise<void>(resolve => this.progressWaiters.push(resolve)),
        new Promise<void>(resolve => setTimeout(resolve, Math.min(remaining, 20))),
      ]);
    }
  }
}

let currentSdk: FakeSdk | null = null;

mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  ...actualAgentSdk,
  query: ({ prompt, options }: { prompt: AsyncIterable<any>; options?: { abortController?: AbortController } }) => {
    currentSdk = new FakeSdk(prompt, options?.abortController?.signal);
    return currentSdk.stream();
  },
}));

mock.module('../../src/shared/find-claude-executable.js', () => ({
  ...actualFindClaude,
  findClaudeExecutable: () => '/mock/claude',
}));

mock.module('../../src/shared/EnvManager.js', () => ({
  ...actualEnvManager,
  buildIsolatedEnvWithFreshOAuth: async () => ({ PATH: process.env.PATH ?? '' }),
  getAuthMethodDescription: () => 'test-auth',
}));

mock.module('../../src/supervisor/process-registry.js', () => ({
  ...actualProcessRegistry,
  waitForSlot: async () => ({ release: () => {} }),
  createSdkSpawnFactory: () => () => {
    throw new Error('spawn factory must not run in this test');
  },
  getSdkProcessForSession: () => undefined,
  ensureSdkProcessExit: async () => {},
}));

mock.module('../../src/services/domain/ModeManager.js', () => ({
  ...actualModeManager,
  ModeManager: {
    getInstance: () => ({
      getActiveMode: () => ({
        name: 'code',
        prompts: codeMode.prompts,
        observation_types: [{ id: 'discovery' }],
        observation_concepts: [],
      }),
    }),
  },
}));

mock.module('../../src/services/context-generator.js', () => ({
  ...actualContextGenerator,
  generateContext: async () => '',
}));

afterAll(() => {
  mock.module('@anthropic-ai/claude-agent-sdk', () => actualAgentSdk);
  mock.module('../../src/shared/find-claude-executable.js', () => actualFindClaude);
  mock.module('../../src/shared/EnvManager.js', () => actualEnvManager);
  mock.module('../../src/supervisor/process-registry.js', () => actualProcessRegistry);
  mock.module('../../src/services/domain/ModeManager.js', () => actualModeManager);
  mock.module('../../src/services/context-generator.js', () => actualContextGenerator);
  resetQuotaCooldownsForTesting();
});

const { ClaudeProvider } = await import('../../src/services/worker/ClaudeProvider.js');
const { SessionManager } = await import('../../src/services/worker/SessionManager.js');
const { SessionStore } = await import('../../src/services/sqlite/SessionStore.js');
const { handleGeneratorExit } = await import('../../src/services/worker/session/GeneratorExitHandler.js');
const { PRESERVED_ABORT_CATEGORIES, abortCategoryOf } = await import('../../src/services/worker/session/abort-reason.js');
const { globalRateLimitStore } = await import('../../src/services/worker/RateLimitStore.js');
const { SessionRoutes } = await import('../../src/services/worker/http/routes/SessionRoutes.js');
const { resetQuotaCooldownsForTesting } = await import('../../src/shared/quota-cooldown.js');
const { resetDependencyStatusesForTesting } = await import('../../src/shared/dependency-health.js');

const SESSION_ID = 6106;
const SKIP_REPLY = '<skip_summary reason="noise" />';

function createSession(sessionDbId = SESSION_ID): ActiveSession {
  return {
    sessionDbId,
    contentSessionId: `content-${sessionDbId}`,
    memorySessionId: null,
    project: 'observer-project',
    platformSource: 'claude',
    userPrompt: 'work through the backlog',
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber: 2,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: null,
    claimedMessageIds: [],
    conversationHistory: [],
    currentProvider: 'claude',
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    consecutiveContextOverflows: 0,
    lastGeneratorActivity: Date.now(),
  } as ActiveSession;
}

function createHarness(backlog: number) {
  const storeObservations = mock(() => ({ observationIds: [1], summaryId: null, createdAtEpoch: Date.now() }));
  const dbManager = {
    getSessionById: () => ({ project: 'observer-project', memory_session_id: null }),
    getSessionStore: () => ({
      ensureMemorySessionIdRegistered: (_id: number, memoryId: string) => memoryId,
      updateMemorySessionId: () => {},
      storeObservations,
      linkToolUsesToObservation: () => 0,
      markCommittedToolUses: () => {},
    }),
    getChromaSync: () => null,
    getCloudSync: () => null,
  };
  const sessionManager = new SessionManager(dbManager as never);
  const session = createSession();
  (sessionManager as any).sessions.set(SESSION_ID, session);

  const buffer = sessionManager.getMessageBuffer();
  for (let i = 0; i < backlog; i++) {
    buffer.enqueue(SESSION_ID, {
      type: 'observation',
      tool_name: 'Bash',
      tool_input: { command: `step ${i}` },
      tool_response: `${i}:`.padEnd(200, 'x'),
      prompt_number: 2,
      toolUseId: `toolu_${i}`,
    });
  }

  const provider = new ClaudeProvider(dbManager as never, sessionManager as never);
  let finalized = 0;
  return {
    session,
    sessionManager,
    provider,
    storeObservations,
    pending: () => buffer.getPendingCount(SESSION_ID),
    exit: async () => {
      await handleGeneratorExit(session, session.abortReason ?? null, {
        sessionManager,
        completionHandler: { finalizeSession: async () => { finalized += 1; } } as never,
      });
      return { finalized, sessionKept: sessionManager.getSession(SESSION_ID) === session, pending: buffer.getPendingCount(SESSION_ID) };
    },
  };
}

function sdk(): FakeSdk {
  if (!currentSdk) throw new Error('query() was never called');
  return currentSdk;
}

async function sdkStarted(previous: FakeSdk | null = null, timeoutMs = 5_000): Promise<FakeSdk> {
  const deadline = Date.now() + timeoutMs;
  while (!currentSdk || currentSdk === previous) {
    if (Date.now() > deadline) throw new Error('query() was never called');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return currentSdk;
}

function settle(ms = 30): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, label: string, ms = 2_000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timed out: ${label}`)), ms)),
  ]);
}

async function claimFirstObservation(h: ReturnType<typeof createHarness>) {
  const run = h.provider.startSession(h.session);
  await sdkStarted();
  await sdk().until(() => sdk().prompts.length >= 1, 'init prompt');
  sdk().answer(SKIP_REPLY);
  await sdk().until(() => sdk().prompts.length >= 2, 'first observation');
  expect(sdk().prompts[1]).toContain('step 0');
  const claimedId = h.session.claimedMessageIds[0];
  expect(claimedId).toBeDefined();
  return { run, claimedId };
}

let liveSessions: ActiveSession[] = [];
let previousObserveBarePrompts: string | undefined;

beforeEach(() => {
  currentSdk = null;
  liveSessions = [];
  resetQuotaCooldownsForTesting();
  resetDependencyStatusesForTesting();
  previousObserveBarePrompts = process.env.MEMINDEX_OBSERVE_BARE_PROMPTS;
  process.env.MEMINDEX_OBSERVE_BARE_PROMPTS = 'true';
});

afterEach(() => {
  for (const session of liveSessions) session.abortController.abort();
  if (previousObserveBarePrompts === undefined) delete process.env.MEMINDEX_OBSERVE_BARE_PROMPTS;
  else process.env.MEMINDEX_OBSERVE_BARE_PROMPTS = previousObserveBarePrompts;
});

describe('work preservation — a failed result frame', () => {
  it('re-queues the claimed batch once and re-sends it, with nothing acknowledged', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    const { run, claimedId } = await claimFirstObservation(h);

    sdk().failTurn();
    await sdk().until(() => sdk().prompts.length >= 3, 're-sent observation');
    expect(sdk().prompts[2]).toContain('step 0');
    expect(h.session.claimedMessageIds).toEqual([claimedId]);
    expect(h.pending()).toBe(1);

    h.session.abortController.abort();
    await withTimeout(run, 'startSession after abort');
  });

  it('a second failure for the same batch is reported, not sent a third time, and the next one goes out', async () => {
    const h = createHarness(2);
    liveSessions.push(h.session);
    const recordFailure = spyOn(observerHealth, 'recordObserverFailure').mockImplementation(() => {});
    const { run } = await claimFirstObservation(h);

    sdk().failTurn();
    await sdk().until(() => sdk().prompts.length >= 3, 're-sent observation');
    try {
      sdk().failTurn();
      await sdk().until(() => sdk().prompts.length >= 4, 'next observation');
      expect(sdk().prompts[3]).toContain('step 1');
      expect(sdk().prompts[3]).not.toContain('step 0');
      expect(recordFailure).toHaveBeenCalledTimes(1);
      expect(h.pending()).toBe(1);
    } finally {
      recordFailure.mockRestore();
    }

    h.session.abortController.abort();
    await withTimeout(run, 'startSession after abort');
  });

  it('on the init turn leaves the unclaimed backlog intact and still sends it', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    const run = h.provider.startSession(h.session);
    await sdkStarted();
    await sdk().until(() => sdk().prompts.length >= 1, 'init prompt');
    expect(h.pending()).toBe(1);

    sdk().failTurn();
    await sdk().until(() => sdk().prompts.length >= 2, 'first observation after failed init');
    expect(sdk().prompts[1]).toContain('step 0');
    expect(h.pending()).toBe(1);
    expect(h.session.claimedMessageIds.length).toBe(1);

    h.session.abortController.abort();
    await withTimeout(run, 'startSession after abort');
  });

  it('continues the live turn on allowed extra usage and stops when Claude withdraws it', async () => {
    const previousSetting = process.env.MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE;
    const previousWindow = globalRateLimitStore.get('five_hour');
    process.env.MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE = 'true';
    try {
      const h = createHarness(2);
      liveSessions.push(h.session);
      const { run } = await claimFirstObservation(h);
      h.session.memorySessionId = 'extra-usage-session';
      sdk().frame({
        type: 'rate_limit_event',
        rate_limit_info: { rateLimitType: 'five_hour', status: 'rejected', overageStatus: 'allowed' },
      });
      sdk().answer('<observation><type>discovery</type><title>Stored on extra usage</title><narrative>The check passed.</narrative></observation>');
      await sdk().until(() => sdk().prompts.length === 3, 'next observation on extra usage');
      expect(h.storeObservations).toHaveBeenCalledTimes(1);
      expect(sdk().prompts[2]).toContain('step 1');
      sdk().frame({
        type: 'rate_limit_event',
        rate_limit_info: { rateLimitType: 'five_hour', status: 'rejected', overageStatus: 'rejected' },
      });
      await withTimeout(run, 'stop after extra usage refusal');
      expect(h.session.abortReason).toBe('quota:five_hour:quota_exhausted');
      expect((await h.exit()).pending).toBe(1);
      expect(h.storeObservations).toHaveBeenCalledTimes(1);
    } finally {
      if (previousSetting === undefined) delete process.env.MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE;
      else process.env.MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE = previousSetting;
      globalRateLimitStore.restoreForTesting('five_hour', previousWindow);
    }
  });
});

describe('work preservation — the SDK stream ends or breaks', () => {
  it('parks the batch after two ambiguous SDK exits and leaves fresh work sendable', async () => {
    const h = createHarness(2);
    liveSessions.push(h.session);
    process.env.MEMINDEX_OBSERVE_BARE_PROMPTS = 'false';
    for (let attempt = 0; attempt < 2; attempt++) {
      h.session.abortController = new AbortController();
      h.session.abortReason = null;
      const previous = currentSdk;
      const run = h.provider.startSession(h.session);
      const stream = await sdkStarted(previous);
      await stream.until(() => stream.prompts.length === 1, 'combined observation');
      expect(stream.prompts[0]).toContain('step 0');
      if (attempt === 0) {
        stream.end();
        await withTimeout(run, 'EOF');
      } else {
        stream.fail(new Error('socket exploded'));
        await expect(withTimeout(run, 'broken stream')).rejects.toThrow('socket exploded');
      }
      await h.exit();
    }
    expect(h.pending()).toBe(1);
    expect(h.sessionManager.getMessageBuffer().getParkedMessages(SESSION_ID)).toHaveLength(1);
    const next = h.sessionManager.getMessageBuffer().claimNextMatching(SESSION_ID, () => true);
    expect(next?.tool_input).toEqual({ command: 'step 1' });
  });

  it('parks an exhausted batch on textless error result when no fallback is available instead of dropping it', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    process.env.MEMINDEX_OBSERVE_BARE_PROMPTS = 'false';
    const recordFailure = spyOn(observerHealth, 'recordObserverFailure').mockImplementation(() => {});
    try {
      // First generation: ambiguous EOF consumes paid send #1 and preserves the batch.
      h.session.abortController = new AbortController();
      h.session.abortReason = null;
      const run1 = h.provider.startSession(h.session);
      const stream1 = await sdkStarted();
      await stream1.until(() => stream1.prompts.length === 1, 'first send');
      stream1.end();
      await withTimeout(run1, 'ambiguous EOF');
      await h.exit();
      expect(h.session.paidSendBudget?.spentPaidSends).toBe(1);

      // Second generation: textless error result spends paid send #2; with no fallback,
      // the unanswered batch must remain parked for operator resend rather than dropped.
      h.session.abortController = new AbortController();
      h.session.abortReason = null;
      const previous = currentSdk;
      const run2 = h.provider.startSession(h.session);
      const stream2 = await sdkStarted(previous);
      await stream2.until(() => stream2.prompts.length === 1, 'second send');
      stream2.failTurn();
      await stream2.until(() => h.sessionManager.getMessageBuffer().getParkedMessages(SESSION_ID).length === 1 || h.pending() === 0, 'settled exhausted batch');
      h.session.abortController.abort();
      await withTimeout(run2, 'abort after exhausted error result');

      expect(h.pending()).toBe(0);
      expect(h.sessionManager.getMessageBuffer().getParkedMessages(SESSION_ID)).toHaveLength(1);
      expect(recordFailure).toHaveBeenCalledTimes(1);
    } finally {
      recordFailure.mockRestore();
    }
  });

  it.each(['assistant text', 'error result'])('keeps the last paid send after a 429 in %s', async (frame) => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    process.env.MEMINDEX_OBSERVE_BARE_PROMPTS = 'false';
    const start = async () => {
      h.session.abortController = new AbortController();
      h.session.abortReason = null;
      const previous = currentSdk;
      const run = h.provider.startSession(h.session);
      const stream = await sdkStarted(previous);
      await stream.until(() => stream.prompts.length === 1, 'queued observation');
      expect(stream.prompts[0]).toContain('step 0');
      return { run, stream };
    };

    const first = await start();
    first.stream.end();
    await withTimeout(first.run, 'ambiguous EOF');
    await h.exit();
    const budget = h.session.paidSendBudget!;
    expect(budget.spentPaidSends).toBe(1);

    const retry = await start();
    const refusal = 'API Error: 429 Too Many Requests';
    if (frame === 'assistant text') retry.stream.answer(refusal);
    else retry.stream.frame({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [refusal] });
    await withTimeout(retry.run, 'throttle');
    await h.exit();
    expect(h.session.pausedReason).toBe('rate_limit');
    expect(h.session.paidSendBudget).toBe(budget);
    expect(budget.spentPaidSends).toBe(1);

    // The next admitted generation can still send the same batch. A real
    // answer quoting the error spends the last send exactly once.
    const admitted = await start();
    admitted.stream.answer(`<skip_summary reason="${refusal}" />`);
    await admitted.stream.until(() => h.pending() === 0, 'confirmed observation');
    h.session.abortController.abort();
    await withTimeout(admitted.run, 'abort after confirmation');
    expect(budget.spentPaidSends).toBe(2);
  });

  it('skips an exhausted provider batch before Claude can send it on fallback', async () => {
    const h = createHarness(2);
    liveSessions.push(h.session);
    const first = h.sessionManager.getMessageBuffer().claimNextMatching(SESSION_ID, () => true)!;
    h.session.claimedMessageIds.push(first._persistentId);
    const budget = paidSendBudgetForClaimedBatch(h.session)!;
    budget.recordPaidSend();
    budget.recordPaidSend();
    await h.sessionManager.resetProcessingToPending(SESSION_ID);

    const run = h.provider.startSession(h.session);
    await sdkStarted();
    await sdk().until(() => sdk().prompts.length === 1, 'init');
    sdk().answer(SKIP_REPLY);
    await sdk().until(() => sdk().prompts.length === 2, 'fresh observation');
    expect(sdk().prompts[1]).toContain('step 1');
    expect(sdk().prompts[1]).not.toContain('step 0');
    h.session.abortController.abort();
    await withTimeout(run, 'abort after fallback');
  });

  it('clean EOF mid-batch releases the claim and leaves the session for the next generation', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    const { run } = await claimFirstObservation(h);

    sdk().end();
    await withTimeout(run, 'startSession after EOF');
    await sdk().until(() => sdk().inputFinished, 'generator released after EOF');

    expect(h.pending()).toBe(1);
    expect(h.session.claimedMessageIds).toEqual([]);
    expect(PRESERVED_ABORT_CATEGORIES.has(abortCategoryOf(h.session.abortReason))).toBe(true);
    const outcome = await h.exit();
    expect(outcome).toEqual({ finalized: 0, sessionKept: true, pending: 1 });
  });

  it('a thrown output iterator mid-batch surfaces the error and preserves the batch', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    const { run } = await claimFirstObservation(h);

    sdk().fail(new Error('socket exploded'));
    await expect(withTimeout(run, 'startSession after throw')).rejects.toThrow('socket exploded');
    await sdk().until(() => sdk().inputFinished, 'generator released after throw');

    expect(h.pending()).toBe(1);
    expect(h.session.claimedMessageIds).toEqual([]);
    expect(PRESERVED_ABORT_CATEGORIES.has(abortCategoryOf(h.session.abortReason))).toBe(true);
    const outcome = await h.exit();
    expect(outcome).toEqual({ finalized: 0, sessionKept: true, pending: 1 });
  });

  it('a throw inside response processing is left to the runner, not paused as transport', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    const { run } = await claimFirstObservation(h);
    h.sessionManager.confirmClaimedMessages = async () => { throw new Error('storage exploded'); };

    sdk().answer(SKIP_REPLY);
    await expect(withTimeout(run, 'startSession after processing throw')).rejects.toThrow('storage exploded');

    expect(h.session.abortReason ?? null).toBeNull();
    expect(h.session.consecutiveSdkStreamExits ?? 0).toBe(0);
  });

  for (const [label, error] of [
    ['a 401 from the SDK', Object.assign(new Error('Request failed'), { status: 401 })],
    ['"Prompt is too long"', new Error('Prompt is too long')],
  ] as const) {
    it(`a non-transient stream error (${label}) is rethrown for the runner to book, not released`, async () => {
      const h = createHarness(1);
      liveSessions.push(h.session);
      const { run } = await claimFirstObservation(h);

      sdk().fail(error);
      await expect(withTimeout(run, 'startSession after non-transient throw')).rejects.toBe(error);

      expect(h.session.abortReason ?? null).toBeNull();
      expect(h.session.consecutiveSdkStreamExits ?? 0).toBe(0);
    });
  }

  it('books observer health once when the stream keeps exiting without answering', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    const recordFailure = spyOn(observerHealth, 'recordObserverFailure').mockImplementation(() => {});
    try {
      const release = (h.provider as unknown as {
        releaseClaimedBatchForTransportExit(session: ActiveSession, reason: string): Promise<void>;
      }).releaseClaimedBatchForTransportExit.bind(h.provider);
      for (let exit = 0; exit < 4; exit++) {
        h.session.abortReason = null;
        await release(h.session, 'transport:sdk_eof');
      }

      expect(h.session.consecutiveSdkStreamExits).toBe(4);
      expect(recordFailure).toHaveBeenCalledTimes(1);
      expect(recordFailure.mock.calls[0][0]).toBe('claude');
      expect(recordFailure.mock.calls[0][1]).toMatchObject({ kind: 'transient' });
    } finally {
      recordFailure.mockRestore();
    }
  });

  it('EOF during the init turn keeps the unclaimed backlog for the next generation', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    const run = h.provider.startSession(h.session);
    await sdkStarted();
    await sdk().until(() => sdk().prompts.length >= 1, 'init prompt');

    sdk().end();
    await withTimeout(run, 'startSession after init EOF');
    await sdk().until(() => sdk().inputFinished, 'generator released after init EOF');

    expect(sdk().prompts.length).toBe(1);
    expect(h.session.paidSendBudget).toBeUndefined();
    expect(h.pending()).toBe(1);
    const outcome = await h.exit();
    expect(outcome).toEqual({ finalized: 0, sessionKept: true, pending: 1 });
  });

  it('EOF while the generator waits between turns releases the generator', async () => {
    const h = createHarness(0);
    liveSessions.push(h.session);
    const run = h.provider.startSession(h.session);
    await sdkStarted();
    await sdk().until(() => sdk().prompts.length >= 1, 'init prompt');
    sdk().answer(SKIP_REPLY);
    await settle();
    expect(sdk().inputFinished).toBe(false);

    sdk().end();
    await withTimeout(run, 'startSession after between-turn EOF');
    await sdk().until(() => sdk().inputFinished, 'generator released after between-turn EOF');
  });

  it('a session abort while the generator waits between turns releases the generator', async () => {
    const h = createHarness(0);
    liveSessions.push(h.session);
    const run = h.provider.startSession(h.session);
    await sdkStarted();
    await sdk().until(() => sdk().prompts.length >= 1, 'init prompt');
    sdk().answer(SKIP_REPLY);
    await settle();
    expect(sdk().inputFinished).toBe(false);

    h.session.abortReason = 'shutdown';
    h.session.abortController.abort();
    await withTimeout(run, 'startSession after abort');
    await sdk().until(() => sdk().inputFinished, 'generator released after abort');
    expect(h.session.abortReason).toBe('shutdown');
  });
});

describe('work preservation — ordering and durable state', () => {
  it('claims no later work before each successful result', async () => {
    const h = createHarness(3);
    liveSessions.push(h.session);
    const { run } = await claimFirstObservation(h);

    sdk().textFrame(SKIP_REPLY);
    await settle();
    expect(sdk().prompts.length).toBe(2);
    expect(h.pending()).toBeGreaterThanOrEqual(2);

    sdk().result();
    await sdk().until(() => sdk().prompts.length >= 3, 'second observation');
    await settle();
    expect(sdk().prompts.length).toBe(3);
    expect(sdk().prompts[2]).toContain('step 1');
    expect(h.session.claimedMessageIds.length).toBe(1);
    expect(h.pending()).toBe(2);

    h.session.abortController.abort();
    await withTimeout(run, 'startSession after abort');
  });


  it('carries the actual quota-guard window out of the stream and keeps the claimed batch', async () => {
    const h = createHarness(1);
    liveSessions.push(h.session);
    const { run, claimedId } = await claimFirstObservation(h);

    try {
      sdk().frame({ type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'seven_day', utilization: 0.95 } });
      await withTimeout(run, 'startSession after quota guard');
      await sdk().until(() => sdk().inputFinished, 'generator released after quota guard');

      expect(h.session.abortReason).toBe('quota:seven_day:quota_guard');
      expect(h.session.abortController.signal.aborted).toBe(true);
      expect(h.pending()).toBe(1);
      const outcome = await h.exit();
      expect(outcome).toEqual({ finalized: 0, sessionKept: true, pending: 1 });

      h.session.abortController = new AbortController();
      const next = h.sessionManager.getMessageIterator(SESSION_ID);
      const reclaimed = await withTimeout(next.next(), 'reclaim after quota guard');
      expect(reclaimed.value?._persistentId).toBe(claimedId);
      h.session.abortController.abort();
      await next.return?.(undefined);
    } finally {
      globalRateLimitStore.set({ rateLimitType: 'seven_day', utilization: 0, status: 'allowed' });
    }
  });

  it('starts a recycled generation without nulling durable observation and summary rows', async () => {
    const store = new SessionStore(':memory:');
    try {
      const oldMemorySessionId = 'memory-before-recycle';
      const sessionDbId = store.createSDKSession('content-recycle', 'observer-project', 'prompt');
      store.updateMemorySessionId(sessionDbId, oldMemorySessionId);
      const stored = store.storeObservations(
        oldMemorySessionId,
        'observer-project',
        [{
          type: 'discovery',
          title: 'Durable observation',
          subtitle: null,
          facts: ['Must survive recycle'],
          narrative: 'The prior observer turn completed.',
          concepts: [],
          files_read: [],
          files_modified: [],
        }],
        {
          request: 'Preserve durable memory',
          investigated: 'The recycle path',
          learned: 'Foreign keys must stay non-null',
          completed: 'Stored existing memory',
          next_steps: 'Start a fresh SDK generation',
          notes: null,
        },
      );
      const dbManager = {
        getSessionById: () => store.getSessionById(sessionDbId),
        getSessionStore: () => store,
        getChromaSync: () => null,
        getCloudSync: () => null,
      };
      const sessionManager = new SessionManager(dbManager as never);
      const session = createSession(sessionDbId);
      session.memorySessionId = oldMemorySessionId;
      session.forceInit = true;
      (sessionManager as any).sessions.set(sessionDbId, session);
      liveSessions.push(session);
      const provider = new ClaudeProvider(dbManager as never, sessionManager as never);

      const run = provider.startSession(session);
      await sdkStarted();
      await sdk().until(() => sdk().prompts.length >= 1, 'init prompt');

      expect(session.memorySessionId).toBeNull();
      expect(store.getSessionById(sessionDbId)?.memory_session_id).toBe(oldMemorySessionId);
      expect(store.getObservationById(stored.observationIds[0])?.memory_session_id).toBe(oldMemorySessionId);
      expect(store.getSummaryForSession(oldMemorySessionId)?.request).toBe('Preserve durable memory');

      sdk().frame({ type: 'system', subtype: 'init', session_id: 'memory-after-recycle' });
      await settle();
      const registered = store.getSessionById(sessionDbId)?.memory_session_id;
      expect(registered).not.toBeNull();
      expect(store.getObservationById(stored.observationIds[0])?.memory_session_id).toBe(registered!);
      expect(store.getSummaryForSession(registered!)?.request).toBe('Preserve durable memory');

      session.abortController.abort();
      await withTimeout(run, 'startSession after abort');
    } finally {
      store.close();
    }
  });
});

describe('work preservation — a generator that throws, seen from the runner', () => {
  async function buildRoutesWithRealBuffer(sessionDbId: number, startSession: () => Promise<void>) {
    const dbManager = {
      getSessionById: () => ({
        content_session_id: `content-${sessionDbId}`,
        memory_session_id: null,
        project: 'project',
        platform_source: 'claude',
        user_prompt: 'prompt',
        observed_model: null,
        observed_billing: null,
      }),
      getSessionStore: () => ({ getPromptNumberFromUserPrompts: () => 1 }),
    };
    const sessionManager = new SessionManager(dbManager as never);
    const session = sessionManager.initializeSession(sessionDbId, 'prompt', 1);
    sessionManager.queueObservation(sessionDbId, {
      tool_name: 'Read',
      tool_input: { file_path: 'queued.ts' },
      tool_response: 'queued work',
      prompt_number: 2,
      toolUseId: `tool-${sessionDbId}`,
    });
    let finalizeCalls = 0;
    const routes = new SessionRoutes(
      sessionManager,
      dbManager as never,
      { startSession } as never,
      { startSession: async () => {} } as never,
      { startSession: async () => {} } as never,
      {} as never,
      {} as never,
      { finalizeSession: async () => { finalizeCalls += 1; } } as never,
    );
    return { routes, session, sessionManager, finalizeCalls: () => finalizeCalls };
  }

  async function buildRoutesWithRealProvider(sessionDbId: number) {
    const dbManager = {
      getSessionById: () => ({
        content_session_id: `content-${sessionDbId}`,
        memory_session_id: null,
        project: 'observer-project',
        platform_source: 'claude',
        user_prompt: 'work through the backlog',
        observed_model: null,
        observed_billing: null,
      }),
      getSessionStore: () => ({
        getPromptNumberFromUserPrompts: () => 1,
        ensureMemorySessionIdRegistered: (_id: number, memoryId: string) => memoryId,
        updateMemorySessionId: () => {},
        storeObservations: () => ({ observationIds: [1], summaryId: null, createdAtEpoch: Date.now() }),
        linkToolUsesToObservation: () => 0,
        markCommittedToolUses: () => {},
      }),
      getChromaSync: () => null,
      getCloudSync: () => null,
    };
    const sessionManager = new SessionManager(dbManager as never);
    const session = sessionManager.initializeSession(sessionDbId, 'work through the backlog', 1);
    sessionManager.queueObservation(sessionDbId, {
      tool_name: 'Bash',
      tool_input: { command: 'step 0' },
      tool_response: 'queued work',
      prompt_number: 2,
      toolUseId: `tool-${sessionDbId}`,
    });
    const provider = new ClaudeProvider(dbManager as never, sessionManager as never);
    let finalizeCalls = 0;
    const routes = new SessionRoutes(
      sessionManager,
      dbManager as never,
      provider as never,
      { startSession: async () => {} } as never,
      { startSession: async () => {} } as never,
      {} as never,
      {} as never,
      { finalizeSession: async () => { finalizeCalls += 1; } } as never,
    );
    return { routes, session, sessionManager, finalizeCalls: () => finalizeCalls };
  }

  it('an Invalid API key status line is booked as the refused credential it is, not paused as transport', async () => {
    const booked: Array<{ args: unknown[]; abortReason: string | null; claimed: number[] }> = [];
    const { routes, session, sessionManager, finalizeCalls } = await buildRoutesWithRealProvider(6109);
    liveSessions.push(session);
    const recordFailure = spyOn(observerHealth, 'recordObserverFailure').mockImplementation((...args: unknown[]) => {
      booked.push({ args, abortReason: session.abortReason ?? null, claimed: [...session.claimedMessageIds] });
    });
    try {
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await sdkStarted();
      await sdk().until(() => sdk().prompts.length >= 1, 'init prompt');
      sdk().answer(SKIP_REPLY);
      await sdk().until(() => sdk().prompts.length >= 2, 'first observation');
      const claimedId = session.claimedMessageIds[0];
      expect(claimedId).toBeDefined();

      sdk().frame({
        type: 'assistant',
        error: 'authentication_failed',
        message: { content: [{ type: 'text', text: 'Invalid API key · Please run /login' }], usage: {} },
      });
      await withTimeout(session.generatorPromise ?? Promise.resolve(), 'generator chain after auth failure');
      await settle(5);

      expect(booked).toHaveLength(1);
      expect(booked[0].args[0]).toBe('claude');
      expect(String(booked[0].args[1])).toContain('Invalid API key');
      expect(booked[0].abortReason).toBeNull();
      expect(booked[0].claimed).toEqual([claimedId]);
      expect(finalizeCalls()).toBe(1);
      expect(sessionManager.getSession(session.sessionDbId)).toBeUndefined();
    } finally {
      recordFailure.mockRestore();
    }
  });

  it('books an unclassified stream failure in observer health and does not retry it', async () => {
    let starts = 0;
    const recordFailure = spyOn(observerHealth, 'recordObserverFailure').mockImplementation(() => {});
    try {
      const { routes, session } = await buildRoutesWithRealBuffer(6107, async () => {
        starts += 1;
        throw new Error('transport exploded');
      });
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
      await settle(5);

      expect(starts).toBe(1);
      expect(recordFailure).toHaveBeenCalledWith('claude', 'transport exploded');
    } finally {
      recordFailure.mockRestore();
    }
  });
});
