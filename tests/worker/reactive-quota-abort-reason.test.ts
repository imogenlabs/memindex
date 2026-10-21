import { describe, expect, it, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { telemetryBuffer } from '../../src/services/telemetry/buffer.js';
import {
  OBSERVER_HEALTH_FILENAME,
  OBSERVER_QUOTA_FAILURE_STALE_AFTER_MS,
  OBSERVER_UNHEALTHY_FAILURE_THRESHOLD,
  isObserverUnhealthy,
  readObserverHealth,
  renderObserverHealthWarning,
} from '../../src/shared/observer-health.js';
import { paths } from '../../src/shared/paths.js';
import { OpenAICompatibleProvider, type ProviderQueryResult } from '../../src/services/worker/OpenAICompatibleProvider.js';
import { ClassifiedProviderError, DEADLINE_EXCEEDED_CODE } from '../../src/services/worker/provider-errors.js';
import { withRetry } from '../../src/services/worker/retry.js';
import { handleGeneratorExit } from '../../src/services/worker/session/GeneratorExitHandler.js';
import type { ActiveSession } from '../../src/services/worker-types.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { SessionManager } from '../../src/services/worker/SessionManager.js';
import type { SessionCompletionHandler } from '../../src/services/worker/session/SessionCompletionHandler.js';

const mockMode = {
  name: 'code',
  prompts: { init: 'init prompt', observation: 'obs prompt', summary: 'summary prompt' },
  observation_types: [{ id: 'discovery' }],
  observation_concepts: [],
};

function makeSession(overrides: Partial<ActiveSession> = {}): ActiveSession {
  return {
    sessionDbId: 382,
    contentSessionId: 'test-session',
    memorySessionId: 'mem-session-123',
    project: 'home-infra',
    platformSource: 'claude',
    userPrompt: 'test prompt',
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber: 1,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: null,
    claimedMessageIds: [],
    conversationHistory: [],
    currentProvider: null,
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    lastGeneratorActivity: Date.now(),
    ...overrides,
  } as ActiveSession;
}

class ThrowingProvider extends OpenAICompatibleProvider<{ apiKey: string; model: string }> {
  protected readonly providerName = 'Gemini';
  protected readonly syntheticIdPrefix = 'gemini';
  protected readonly forwardEmptyMessageResponse = false;

  constructor(private readonly toThrow: unknown) {
    super({} as DatabaseManager, {
      getMessageIterator: async function* () {
        yield { type: 'observation', tool_name: 'Read', tool_input: {}, tool_response: {}, prompt_number: 1 };
      },
    } as unknown as SessionManager);
  }

  protected getConfig() {
    return { apiKey: 'test-api-key', model: 'gemini-3.1-flash-lite' };
  }

  protected missingApiKeyError(): Error {
    return new Error('missing key');
  }

  protected async query(): Promise<ProviderQueryResult> {
    throw this.toThrow;
  }

  protected estimateTokens(): number {
    return 0;
  }

  protected buildLastUsage(): ActiveSession['lastUsage'] {
    return null;
  }
}

async function runAndCatch(error: unknown, session: ActiveSession): Promise<void> {
  const provider = new ThrowingProvider(error);
  await provider.startSession(session).catch(() => {
  });
}

function expiredDeadlineError(): Promise<unknown> {
  return withRetry(
    signal => new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('The operation was aborted.')), { once: true });
    }),
    { label: 'Gemini gemini-3.1-flash-lite', perAttemptTimeoutMs: 20, maxRetries: 0 },
  ).catch((error: unknown) => error);
}

let modeSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  modeSpy = spyOn(ModeManager, 'getInstance').mockReturnValue({
    getActiveMode: () => mockMode,
  } as unknown as ModeManager);
});

afterEach(() => {
  modeSpy.mockRestore();
});

describe('reactive provider errors set a preserving abortReason (#3700)', () => {
  it('marks a real 429 as a quota pause', async () => {
    const session = makeSession();

    await runAndCatch(
      new ClassifiedProviderError('Gemini quota exhausted (status 429)', {
        kind: 'quota_exhausted',
        cause: null,
      }),
      session,
    );

    expect(session.abortReason).toBe('quota:quota_exhausted');
  });

  it('marks a rate_limit as a rate-limit pause, not a quota one', async () => {
    const session = makeSession();

    await runAndCatch(
      new ClassifiedProviderError('rate limited', { kind: 'rate_limit', cause: null }),
      session,
    );

    expect(session.abortReason).toBe('rate_limit:rate_limit');
  });

  it('marks an invalid credential as an auth pause', async () => {
    const session = makeSession();

    await runAndCatch(
      new ClassifiedProviderError('invalid api key', { kind: 'auth_invalid', cause: null }),
      session,
    );

    expect(session.abortReason).toBe('auth:auth_invalid');
  });

  it('marks a transient failure as a transport pause', async () => {
    const session = makeSession();

    await runAndCatch(
      new ClassifiedProviderError('OpenRouter network error: socket hang up', {
        kind: 'transient',
        cause: null,
      }),
      session,
    );

    expect(session.abortReason).toBe('transport:transient');
    expect(session.abortController.signal.aborted).toBe(true);
  });

  it('marks an expired per-attempt deadline as its own transport pause', async () => {
    const session = makeSession();

    await runAndCatch(await expiredDeadlineError(), session);

    expect(session.abortReason).toBe(`transport:${DEADLINE_EXCEEDED_CODE}`);
    expect(session.abortController.signal.aborted).toBe(true);
  });

  it('leaves genuinely unrecoverable errors without a preserving reason', async () => {
    const session = makeSession();

    await runAndCatch(
      new ClassifiedProviderError('bad request', { kind: 'unrecoverable', cause: null }),
      session,
    );

    expect(session.abortReason ?? null).toBeNull();
  });

  it('leaves unclassified errors alone', async () => {
    const session = makeSession();

    await runAndCatch(new Error('something else entirely'), session);

    expect(session.abortReason ?? null).toBeNull();
  });

  it('aborts the controller so the pause is not also booked as a failure', async () => {
    const session = makeSession();

    await runAndCatch(
      new ClassifiedProviderError('Gemini quota exhausted (status 429)', {
        kind: 'quota_exhausted',
        cause: null,
      }),
      session,
    );

    expect(session.abortController.signal.aborted).toBe(true);
  });

  it('leaves the controller alone for a genuinely fatal error', async () => {
    const session = makeSession();

    await runAndCatch(
      new ClassifiedProviderError('bad request', { kind: 'unrecoverable', cause: null }),
      session,
    );

    expect(session.abortController.signal.aborted).toBe(false);
  });

  it('still rethrows so the caller sees the failure', async () => {
    const provider = new ThrowingProvider(
      new ClassifiedProviderError('Gemini quota exhausted (status 429)', {
        kind: 'quota_exhausted',
        cause: null,
      }),
    );

    await expect(provider.startSession(makeSession())).rejects.toThrow(/quota exhausted/);
  });
});

describe('the reason actually reaches handleGeneratorExit (#3700)', () => {
  function buildDeps() {
    const finalizeSession = mock(() => Promise.resolve());
    const removeSessionImmediate = mock(() => {});
    return {
      deps: {
        sessionManager: {
          getMessageBuffer: () => ({ getPendingCount: () => 4 }),
          removeSessionImmediate,
        } as unknown as SessionManager,
        completionHandler: { finalizeSession } as unknown as SessionCompletionHandler,
      },
      finalizeSession,
      removeSessionImmediate,
    };
  }

  it('preserves buffered work for a reactive quota exit', async () => {
    const session = makeSession();
    await runAndCatch(
      new ClassifiedProviderError('Gemini quota exhausted (status 429)', {
        kind: 'quota_exhausted',
        cause: null,
      }),
      session,
    );

    const { deps, finalizeSession, removeSessionImmediate } = buildDeps();
    await handleGeneratorExit(session, session.abortReason, deps);

    expect(finalizeSession).not.toHaveBeenCalled();
    expect(removeSessionImmediate).not.toHaveBeenCalled();
  });

  it('preserves buffered work for a per-attempt deadline exit', async () => {
    const session = makeSession();
    await runAndCatch(await expiredDeadlineError(), session);

    const { deps, finalizeSession, removeSessionImmediate } = buildDeps();
    await handleGeneratorExit(session, session.abortReason, deps);

    expect(finalizeSession).not.toHaveBeenCalled();
    expect(removeSessionImmediate).not.toHaveBeenCalled();
  });

  it('finalizes when the reason is null, which is what the bug produced', async () => {
    const { deps, finalizeSession } = buildDeps();
    await handleGeneratorExit(makeSession(), null, deps);

    expect(finalizeSession).toHaveBeenCalledWith(382);
  });
});

describe('a deadline pause stays visible in telemetry and observer health', () => {
  const healthPath = join(paths.dataDir(), OBSERVER_HEALTH_FILENAME);
  let ledgerBefore: string | null;

  beforeEach(() => {
    ledgerBefore = existsSync(healthPath) ? readFileSync(healthPath, 'utf-8') : null;
  });

  afterEach(() => {
    if (ledgerBefore === null) rmSync(healthPath, { force: true });
    else writeFileSync(healthPath, ledgerBefore);
  });

  function readLedger(): string | null {
    return existsSync(healthPath) ? readFileSync(healthPath, 'utf-8') : null;
  }

  async function runPause(
    error: unknown,
    registered: (session: ActiveSession) => ActiveSession | undefined = session => session,
  ) {
    const session = makeSession();
    const finalizeSession = mock(() => Promise.resolve());
    const routes = new SessionRoutes(
      {
        getSession: () => registered(session),
        getMessageBuffer: () => ({ getPendingCount: () => 1 }),
        removeSessionImmediate: mock(() => {}),
      } as unknown as SessionManager,
      {} as never,
      {} as never,
      new ThrowingProvider(error) as never,
      {} as never,
      {} as never,
      {} as never,
      { finalizeSession } as unknown as SessionCompletionHandler,
    );
    const telemetrySpy = spyOn(telemetryBuffer, 'record').mockImplementation(() => {});
    try {
      await (routes as unknown as {
        startGeneratorWithProvider(s: ActiveSession, p: string, src: string, q: null): Promise<void>;
      }).startGeneratorWithProvider(session, 'gemini', 'observation', null);
      await session.generatorPromise;
      const turns = telemetrySpy.mock.calls
        .filter(([event, id]) => event === 'session_compressed' && id === session.sessionDbId)
        .map(([, , props]) => props as Record<string, unknown>);
      return { turns, finalizeSession };
    } finally {
      telemetrySpy.mockRestore();
    }
  }

  it('books a distinct abort reason and a health failure, exactly once, and keeps the session', async () => {
    const priorFailures = readObserverHealth(healthPath)?.consecutiveFailures ?? 0;

    const { turns, finalizeSession } = await runPause(await expiredDeadlineError());

    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      outcome: 'aborted',
      abort_reason: DEADLINE_EXCEEDED_CODE,
      provider: 'gemini',
    });

    const health = readObserverHealth(healthPath)!;
    expect(health.consecutiveFailures).toBe(priorFailures + 1);
    expect(health.lastErrorProvider).toBe('gemini');
    expect(health.lastErrorKind).toBe('transient');
    expect(health.lastErrorCode).toBe(DEADLINE_EXCEEDED_CODE);
    expect(health.lastErrorMessage).toContain('per-attempt deadline');
    expect(health.lastErrorAction).toContain('MEMINDEX_LLM_TIMEOUT_MS');

    expect(finalizeSession).not.toHaveBeenCalled();
  });

  it('raises the session-start warning after three expiries in a row, then ages it out', async () => {
    rmSync(healthPath, { force: true });

    for (let i = 0; i < OBSERVER_UNHEALTHY_FAILURE_THRESHOLD; i++) {
      await runPause(await expiredDeadlineError());
    }

    const health = readObserverHealth(healthPath);
    expect(isObserverUnhealthy(health)).toBe(true);
    const lastErrorAt = health!.lastErrorAt!;
    const fresh = renderObserverHealthWarning(health!, lastErrorAt + 60_000);
    expect(fresh).toContain("can't save memories right now");
    expect(fresh).toContain('What to do: Raise MEMINDEX_LLM_TIMEOUT_MS');
    const aged = renderObserverHealthWarning(health!, lastErrorAt + OBSERVER_QUOTA_FAILURE_STALE_AFTER_MS);
    expect(aged).toContain('last failed with requests running past their deadline');
    expect(aged).not.toContain("can't save memories right now");
  });

  it('keeps any other transient pause out of the ledger', async () => {
    const ledgerBeforeRun = readLedger();

    const { turns } = await runPause(
      new ClassifiedProviderError('OpenRouter network error: socket hang up', { kind: 'transient', cause: null }),
    );

    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ outcome: 'aborted', abort_reason: 'none' });
    expect(readLedger()).toBe(ledgerBeforeRun);
  });

  it.each([
    ['deleted', () => undefined],
    ['replaced by a new session under the same id', () => makeSession()],
  ])('keeps the telemetry but not the health failure for a session since %s', async (_label, registered) => {
    const ledgerBeforeRun = readLedger();

    const { turns } = await runPause(await expiredDeadlineError(), registered);

    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ outcome: 'aborted', abort_reason: DEADLINE_EXCEEDED_CODE });
    expect(readLedger()).toBe(ledgerBeforeRun);
  });
});
