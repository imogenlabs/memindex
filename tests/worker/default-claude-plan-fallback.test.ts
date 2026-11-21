import { describe, it, expect, beforeEach, afterEach, afterAll, spyOn } from 'bun:test';
import type { ActiveSession } from '../../src/services/worker-types.js';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { paths } from '../../src/shared/paths.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { logger } from '../../src/utils/logger.js';
import {
  RATE_LIMIT_RECHECK_COOLDOWN_MS,
  clearQuotaCooldown,
  getQuotaCooldown,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
} from '../../src/shared/quota-cooldown.js';
import { resetDependencyStatusesForTesting } from '../../src/shared/dependency-health.js';
import { setClaudeFallbackReadinessForTesting } from '../../src/shared/claude-fallback-readiness.js';
import { CLAUDE_LOGIN_UNREADABLE_CODE, readObserverHealth, renderObserverHealthWarning, renderObserverQuotaCooldownNotice, type ObserverHealthState } from '../../src/shared/observer-health.js';
import {
  getSelectedProvider,
  readQuotaFallbackProvider,
  resetQuotaFallbackStateForTesting,
  routeAroundUnservableProvider,
  selectProviderForGenerator,
} from '../../src/services/worker/provider-dispatch.js';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { processAgentResponse } from '../../src/services/worker/agents/ResponseProcessor.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { WorkerRef } from '../../src/services/worker/agents/types.js';

const { SessionRoutes } = await import('../../src/services/worker/http/routes/SessionRoutes.js');

const PERSONAL_KEY = 'sk-or-test-key';

const ENV_KEYS = [
  'MEMINDEX_PROVIDER',
  'MEMINDEX_GEMINI_API_KEY',
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_QUOTA_FALLBACK_PROVIDER',
  'MEMINDEX_QUOTA_FALLBACK_MODEL',
  'MEMINDEX_TIER_ROUTING_ENABLED',
] as const;

function pinOpenRouterPrimary(overrides: Record<string, string> = {}): void {
  Object.assign(process.env, {
    MEMINDEX_PROVIDER: 'openrouter',
    MEMINDEX_OPENROUTER_BASE_URL: '',
    MEMINDEX_OPENROUTER_API_KEY: PERSONAL_KEY,
    MEMINDEX_TIER_ROUTING_ENABLED: 'false',
  }, overrides);
}

let savedEnv: Record<string, string | undefined>;
let previousClaudeReadiness: (() => boolean) | null;
let spies: Array<ReturnType<typeof spyOn>>;
let infoLines: string[];
let warnLines: string[];

function setUp(): void {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  resetQuotaCooldownsForTesting();
  resetDependencyStatusesForTesting();
  resetQuotaFallbackStateForTesting();
  previousClaudeReadiness = setClaudeFallbackReadinessForTesting(() => true);
  infoLines = [];
  warnLines = [];
  spies = [
    spyOn(logger, 'info').mockImplementation((_c: string, message: string) => { infoLines.push(message); }),
    spyOn(logger, 'warn').mockImplementation((_c: string, message: string) => { warnLines.push(message); }),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
}

function tearDown(): void {
  spies.forEach(spy => spy.mockRestore());
  setClaudeFallbackReadinessForTesting(previousClaudeReadiness);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  resetQuotaCooldownsForTesting();
  resetQuotaFallbackStateForTesting();
}

describe('default Anthropic-plan fallback: dispatch', () => {
  beforeEach(setUp);
  afterEach(tearDown);
  afterAll(() => resetQuotaCooldownsForTesting());

  it('defaults to the Anthropic plan, whether the setting is absent or persisted as "" by an older install', () => {
    pinOpenRouterPrimary();
    expect(readQuotaFallbackProvider()).toBe('claude');
    process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = '';
    expect(readQuotaFallbackProvider()).toBe('claude');
    process.env.MEMINDEX_QUOTA_FALLBACK_PROVIDER = 'off';
    expect(readQuotaFallbackProvider()).toBeNull();
  });

  it('moves openrouter work to Claude while a rate-limit / over-capacity breaker holds', () => {
    pinOpenRouterPrimary({ MEMINDEX_QUOTA_FALLBACK_PROVIDER: '' });
    recordQuotaExhausted('openrouter', 'The observer is briefly over capacity.', 'rate_limit');
    expect(selectProviderForGenerator()).toEqual({ provider: 'claude', fallbackFrom: 'openrouter' });
    expect(getSelectedProvider()).toBe('claude');
    expect(warnLines).toContain('Primary (OpenRouter) cannot serve right now; memory runs on the Anthropic plan (Claude), which spends your Anthropic account, until it recovers. To stop this, set MEMINDEX_QUOTA_FALLBACK_PROVIDER=off');
  });

  it('moves openrouter work to Claude while an outage / unusable-reply breaker holds', () => {
    pinOpenRouterPrimary();
    expect(routeAroundUnservableProvider('openrouter', 'Empty response from OpenRouter', 'unavailable')).toBe('claude');
    expect(getQuotaCooldown('openrouter')?.window).toBe('unavailable');
    expect(selectProviderForGenerator().provider).toBe('claude');
  });

  it('stays on the primary, arming nothing, when no Claude login or key exists', () => {
    pinOpenRouterPrimary();
    setClaudeFallbackReadinessForTesting(() => false);
    expect(routeAroundUnservableProvider('openrouter', 'upstream 503', 'unavailable')).toBeNull();
    expect(getQuotaCooldown('openrouter')).toBeNull();
    recordQuotaExhausted('openrouter', 'The observer is briefly over capacity.', 'rate_limit');
    expect(selectProviderForGenerator()).toEqual({ provider: 'openrouter' });
  });

  it("stays on the primary when the fallback is turned 'off'", () => {
    pinOpenRouterPrimary({ MEMINDEX_QUOTA_FALLBACK_PROVIDER: 'off' });
    expect(routeAroundUnservableProvider('openrouter', 'upstream 503', 'unavailable')).toBeNull();
    recordQuotaExhausted('openrouter', 'The observer is briefly over capacity.', 'rate_limit');
    expect(selectProviderForGenerator()).toEqual({ provider: 'openrouter' });
  });

  it('never falls back when Claude is the selected provider', () => {
    Object.assign(process.env, { MEMINDEX_PROVIDER: 'claude', MEMINDEX_OPENROUTER_API_KEY: '', MEMINDEX_GEMINI_API_KEY: '' });
    expect(routeAroundUnservableProvider('claude', 'Anthropic overloaded', 'unavailable')).toBeNull();
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('re-probes the primary once the window elapses, and returns to it when it recovers', () => {
    pinOpenRouterPrimary();
    recordQuotaExhausted('openrouter', 'over capacity', 'rate_limit', Date.now() - RATE_LIMIT_RECHECK_COOLDOWN_MS - 1);
    expect(selectProviderForGenerator().provider).toBe('openrouter');
    clearQuotaCooldown('openrouter');
    expect(selectProviderForGenerator()).toEqual({ provider: 'openrouter' });
  });

  it('tells the session start that memory is on the Anthropic plan', () => {
    const state = {
      quotaCooldown: {
        active: true,
        provider: 'openrouter',
        armedAt: 0,
        until: Date.now() + 60_000,
        window: 'rate_limit',
        message: 'over capacity',
        servingProvider: 'claude',
      },
    } as unknown as ObserverHealthState;
    expect(renderObserverQuotaCooldownNotice(state)).toContain('memory is running on your Anthropic plan (Claude)');
  });
});

function makeSession(): ActiveSession {
  return {
    sessionDbId: 91,
    contentSessionId: 'content-91',
    memorySessionId: 'memory-91',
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

function hang(): Promise<void> {
  return new Promise<void>(() => {});
}

function nextTick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 5));
}

function pausingOn(error: ClassifiedProviderError, abortReason: string, starts: { n: number }) {
  return async (session: ActiveSession): Promise<void> => {
    starts.n += 1;
    session.abortReason = abortReason;
    session.abortController.abort();
    throw error;
  };
}

function buildRoutes(
  session: ActiveSession,
  agents: { claude: (s: ActiveSession) => Promise<void>; openrouter: (s: ActiveSession) => Promise<void> },
) {
  let active: ActiveSession | undefined = session;
  const sessionManager = {
    getSession: () => active,
    getMessageBuffer: () => ({ getPendingCount: () => 1, peekTypes: () => [] }),
    removeSessionImmediate: () => { active = undefined; },
    getResumableSessionIds: () => (
      active && !active.generatorPromise
        && [null, undefined, 'quota', 'rate_limit', 'overflow', 'provider_switch', 'response_stall'].includes(active.pausedReason)
        ? [active.sessionDbId]
        : []
    ),
  };
  return new SessionRoutes(
    sessionManager as any,
    {} as any,
    { startSession: agents.claude } as any,
    { startSession: async () => {} } as any,
    { startSession: agents.openrouter } as any,
    {} as any,
    {} as any,
    { finalizeSession: async () => {} } as any,
  );
}

describe('default Anthropic-plan fallback: generator lifecycle', () => {
  beforeEach(setUp);
  afterEach(tearDown);
  afterAll(() => resetQuotaCooldownsForTesting());

  async function runPrimaryFailure(error: ClassifiedProviderError, abortReason: string) {
    const session = makeSession();
    const primaryStarts = { n: 0 };
    let claudeStarts = 0;
    const routes = buildRoutes(session, {
      openrouter: pausingOn(error, abortReason, primaryStarts),
      claude: async () => { claudeStarts += 1; await hang(); },
    });
    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;
    await nextTick();
    await nextTick();
    clearTimeout(session.scheduledResumeTimer);
    return { primaryStarts: primaryStarts.n, claudeStarts: () => claudeStarts, session };
  }

  const overCapacity = (): ClassifiedProviderError => new ClassifiedProviderError('The observer is briefly over capacity.', {
    kind: 'rate_limit', code: 'rate_limited', retryAfterMs: 60_000, cause: null,
  });
  const upstreamDown = (): ClassifiedProviderError => new ClassifiedProviderError('upstream 503', {
    kind: 'transient', cause: null,
  });

  it('an over-capacity refusal past its retries moves the work to Claude at once', async () => {
    pinOpenRouterPrimary({ MEMINDEX_QUOTA_FALLBACK_PROVIDER: '' });
    const run = await runPrimaryFailure(overCapacity(), 'rate_limit:rate_limit');
    expect(run.primaryStarts).toBe(1);
    expect(run.claudeStarts()).toBe(1);
    expect(infoLines).toContain('Generator auto-starting (provider-fallback) using Claude SDK');
    expect(getQuotaCooldown('openrouter')?.window).toBe('rate_limit');
  });

  it('an outage (5xx / network) past its retries moves the work to Claude at once', async () => {
    pinOpenRouterPrimary();
    const run = await runPrimaryFailure(upstreamDown(), 'transport:transient');
    expect(run.claudeStarts()).toBe(1);
    expect(getQuotaCooldown('openrouter')?.window).toBe('unavailable');
  });

  it('a signed-out Claude fallback is taken out of rotation, and the work returns to the recovered primary', async () => {
    pinOpenRouterPrimary();
    const session = makeSession();
    let primaryStarts = 0;
    let claudeStarts = 0;
    let primaryDown = true;
    const routes = buildRoutes(session, {
      openrouter: async (s) => {
        primaryStarts += 1;
        if (!primaryDown) { await hang(); return; }
        s.abortReason = 'transport:transient';
        s.abortController.abort();
        throw upstreamDown();
      },
      claude: async (s) => { claudeStarts += 1; s.abortReason = 'auth:observer_text'; },
    });

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;
    await nextTick();
    await session.generatorPromise;
    await nextTick();
    expect(primaryStarts).toBe(1);
    expect(claudeStarts).toBe(1);

    expect(getQuotaCooldown('claude')?.cause).toBe('auth');
    expect(selectProviderForGenerator().provider).toBe('openrouter');
    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await nextTick();
    expect(claudeStarts).toBe(1);
    expect(primaryStarts).toBe(1);

    expect(session.pausedReason).toBe('provider_switch');
    primaryDown = false;
    clearQuotaCooldown('openrouter');
    expect(routes.resumePendingSessions('periodic-resume')).toBe(1);
    await nextTick();
    expect(primaryStarts).toBe(2);
    expect(claudeStarts).toBe(1);
  });

  it('explains the unreadable Claude login kept on each session', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'memindex-login-notice-'));
    const dataSpy = spyOn(paths, 'dataDir').mockReturnValue(scratch);
    try {
      pinOpenRouterPrimary({ MEMINDEX_PROVIDER: 'claude', MEMINDEX_QUOTA_FALLBACK_PROVIDER: 'off' });
      const session = makeSession();
      const reason = 'No Claude Code login (macOS keychain service "Claude Code-credentials", account=finn)';
      const routes = buildRoutes(session, {
        openrouter: async () => {},
        claude: async (s) => {
          s.unusableClaudeLoginReason = reason;
          s.abortReason = 'auth:observer_text';
        },
      });
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
      const health = readObserverHealth()!;
      expect(health.lastErrorCode).toBe(CLAUDE_LOGIN_UNREADABLE_CODE);
      expect(Array.from(health.lastErrorAction ?? '').length).toBeLessThanOrEqual(300);
      const notice = renderObserverHealthWarning(health);
      expect(notice).toContain('MemIndex could not read your Claude Code login');
      expect(notice).toContain('service "Claude Code-credentials", account=finn');
      expect(notice).toContain('claude auth status');
      expect(notice).toContain('CLAUDE_SECURESTORAGE_CONFIG_DIR');
      expect(notice).toContain('`claude setup-token`');
      expect(notice).toContain('~/.memindex/.env as CLAUDE_CODE_OAUTH_TOKEN');
      expect(notice).not.toContain('credentials have been refused');

      const second = makeSession();
      const signedOut = buildRoutes(second, {
        openrouter: async () => {},
        claude: async (s) => { s.abortReason = 'auth:observer_text'; },
      });
      await signedOut.ensureGeneratorRunning(second.sessionDbId, 'observation');
      await second.generatorPromise;
      expect(readObserverHealth()?.lastErrorCode).not.toBe(CLAUDE_LOGIN_UNREADABLE_CODE);
      expect(renderObserverHealthWarning(readObserverHealth()!)).toContain('credentials have been refused');
    } finally {
      dataSpy.mockRestore();
      removeTree(scratch, tmpdir());
    }
  });

  it('with no Claude login, the primary failure waits as before', async () => {
    pinOpenRouterPrimary();
    setClaudeFallbackReadinessForTesting(() => false);
    const run = await runPrimaryFailure(upstreamDown(), 'transport:transient');
    expect(run.claudeStarts()).toBe(0);
    expect(getQuotaCooldown('openrouter')).toBeNull();
  });

  it("with the fallback 'off', the primary failure waits as before", async () => {
    pinOpenRouterPrimary({ MEMINDEX_QUOTA_FALLBACK_PROVIDER: 'off' });
    const run = await runPrimaryFailure(overCapacity(), 'rate_limit:rate_limit');
    expect(run.claudeStarts()).toBe(0);
  });
});

function makeDbManager(): DatabaseManager {
  return {
    getSessionById: () => ({
      content_session_id: 'content-123',
      project: 'proj',
      platform_source: 'claude',
      user_prompt: 'do the thing',
      memory_session_id: null,
    }),
    getSessionStore: () => ({
      getPromptNumberFromUserPrompts: () => 1,
      ensureMemorySessionIdRegistered: () => {},
      storeObservations: () => ({ observationIds: [], summaryId: null, createdAtEpoch: 0 }),
    }),
    getChromaSync: () => undefined,
  } as unknown as DatabaseManager;
}

const makeWorker = (): WorkerRef => ({ broadcastProcessingStatus: () => {} }) as unknown as WorkerRef;

async function claimOne(sm: SessionManager, sessionDbId: number, queue: boolean): Promise<void> {
  if (queue) {
    await sm.queueObservation(sessionDbId, {
      tool_name: 'Read', tool_input: {}, tool_response: {}, prompt_number: 1, toolUseId: `tu-${sessionDbId}`,
    });
  }
  const iterator = sm.getMessageIterator(sessionDbId);
  const claimed = await iterator.next();
  expect(claimed.done).toBe(false);
  await iterator.return?.();
}

describe('default Anthropic-plan fallback: unusable replies', () => {
  beforeEach(setUp);
  afterEach(tearDown);
  afterAll(() => resetQuotaCooldownsForTesting());

  async function answerTwice(sessionDbId: number) {
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(sessionDbId, 'do the thing', 1);
    session.memorySessionId = `mem-${sessionDbId}`;
    session.currentProvider = 'openrouter';
    await claimOne(sm, sessionDbId, true);
    const confirmSpy = spyOn(sm, 'confirmClaimedMessages');
    const answer = () => processAgentResponse('', session, makeDbManager(), sm, makeWorker(), 0, null, 'OpenRouter');
    await answer();
    session.abortController = new AbortController();
    session.abortReason = null;
    await claimOne(sm, sessionDbId, false);
    await answer();
    return { sm, session, confirmSpy };
  }

  it('hands a batch openrouter answered twice without XML to Claude instead of dropping it', async () => {
    pinOpenRouterPrimary();
    const { sm, session, confirmSpy } = await answerTwice(301);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(sm.getMessageBuffer().getPendingCount(301)).toBe(1);
    expect(session.abortReason).toStartWith('output_retry:');
    expect(getQuotaCooldown('openrouter')?.window).toBe('unavailable');
    expect(selectProviderForGenerator().provider).toBe('claude');
  });

  it('still drops it when Claude cannot take the work', async () => {
    pinOpenRouterPrimary();
    setClaudeFallbackReadinessForTesting(() => false);
    const { sm, confirmSpy } = await answerTwice(302);
    expect(confirmSpy).toHaveBeenCalledWith(302);
    expect(sm.getMessageBuffer().getPendingCount(302)).toBe(0);
    expect(getQuotaCooldown('openrouter')).toBeNull();
  });
});
