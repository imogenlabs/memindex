import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { paths } from '../../../../src/shared/paths.js';

import { logger } from '../../../../src/utils/logger.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import { SessionRoutes } from '../../../../src/services/worker/http/routes/SessionRoutes.js';
import { OpenRouterProvider } from '../../../../src/services/worker/OpenRouterProvider.js';
import { ClassifiedProviderError } from '../../../../src/services/worker/provider-errors.js';
import {
  getQuotaCooldown,
  isQuotaCooldownActive,
  QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS,
  RATE_LIMIT_RECHECK_COOLDOWN_MS,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
} from '../../../../src/shared/quota-cooldown.js';
import { OBSERVER_HEALTH_FILENAME, readObserverHealth } from '../../../../src/shared/observer-health.js';
import { observerHealthWarning } from '../../../../src/services/context/ContextBuilder.js';
import { clearDependencyStatus } from '../../../../src/shared/dependency-health.js';
import { __resetContextWindowCacheForTests } from '../../../../src/services/worker/context-window.js';
import { telemetryBuffer } from '../../../../src/services/telemetry/buffer.js';
import { guardSharedQuotaCooldownSingleton } from '../../../shared/quota-cooldown-singleton-guard.js';
import { guardSharedProcessRegistrySingleton } from '../../../supervisor/process-registry-singleton-guard.js';
import type { ActiveSession } from '../../../../src/services/worker-types.js';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/';
const MODEL_CATALOGUE_URL = 'https://openrouter.ai/api/v1/models';
const PERSONAL_KEY = 'sk-or-v1-personal-test-key';

function openRouterError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { message, code: status } }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const ENV_KEYS = [
  'MEMINDEX_PROVIDER',
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_OPENROUTER_MODEL',
  'MEMINDEX_GEMINI_API_KEY',
  'OPENROUTER_BASE_URL',
  'MEMINDEX_LLM_TIMEOUT_MS',
  'MEMINDEX_OBSERVE_BARE_PROMPTS',
] as const;

const mockMode = {
  name: 'code',
  prompts: JSON.parse(readFileSync(new URL('../../../../plugin/modes/code.json', import.meta.url), 'utf8')).prompts,
  observation_types: [{ id: 'discovery' }],
  observation_concepts: [],
};

const settingsPath = paths.settings();
const healthPath = join(paths.dataDir(), OBSERVER_HEALTH_FILENAME);

function seedSettings(overrides: Record<string, string> = {}): void {
  writeFileSync(settingsPath, JSON.stringify({
    MEMINDEX_PROVIDER: 'openrouter',
    MEMINDEX_OPENROUTER_BASE_URL: '',
    MEMINDEX_OPENROUTER_MODEL: 'some/model',
    MEMINDEX_OPENROUTER_API_KEY: PERSONAL_KEY,
    ...overrides,
  }, null, 2), 'utf-8');
}

function makeSession(sessionDbId: number): ActiveSession {
  return {
    sessionDbId,
    contentSessionId: `content-${sessionDbId}`,
    memorySessionId: `openrouter-content-${sessionDbId}-1`,
    project: 'classified-failures-test',
    platformSource: 'claude-code',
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
    consecutiveContextOverflows: 0,
    lastGeneratorActivity: Date.now(),
  } as ActiveSession;
}

interface Harness {
  routes: SessionRoutes;
  sessions: Map<number, ActiveSession>;
  claudeAgent: { startSession: ReturnType<typeof mock> };
  completionHandler: { finalizeSession: ReturnType<typeof mock> };
}

let harness: Harness | null = null;
let claudeRuns: Array<() => void> = [];
let queuedObservations: Array<Record<string, unknown>> = [];

function makeHarness(
  sessionIds: number[],
  openRouterAgentOverride?: { startSession: ReturnType<typeof mock> },
): Harness {
  const sessions = new Map(sessionIds.map(id => [id, makeSession(id)] as const));
  const messageBuffer = {
    getPendingCount: mock(() => 1),
    peekTypes: mock(() => [] as Array<{ message_type: string; tool_name?: string }>),
  };
  const sessionManager = {
    getSession: mock((id: number) => sessions.get(id)),
    getMessageBuffer: mock(() => messageBuffer),
    removeSessionImmediate: mock(() => {}),
    getMessageIterator: async function* (sessionDbId: number) {
      const claimingSession = sessions.get(sessionDbId);
      for (const message of queuedObservations) {
        if (claimingSession) claimingSession.claimedMessageIds = [message.id as number];
        yield message;
      }
    },
  };
  const completionHandler = { finalizeSession: mock(() => Promise.resolve()) };
  const claudeAgent = {
    startSession: mock(() => new Promise<void>(resolve => { claudeRuns.push(resolve); })),
  };
  const geminiAgent = { startSession: mock(() => Promise.resolve()) };
  const openRouterAgent = openRouterAgentOverride
    ?? new OpenRouterProvider({} as any, sessionManager as any);

  const routes = new SessionRoutes(
    sessionManager as any,
    {} as any,
    claudeAgent as any,
    geminiAgent as any,
    openRouterAgent as any,
    {} as any,
    {} as any,
    completionHandler as any,
  );
  harness = { routes, sessions, claudeAgent, completionHandler };
  return harness;
}

function session(id: number): ActiveSession {
  const found = harness?.sessions.get(id);
  if (!found) throw new Error(`no session ${id}`);
  return found;
}

async function settle(sessionDbId: number): Promise<void> {
  const pending = session(sessionDbId).generatorPromise;
  if (pending) await pending;
  await new Promise(resolve => setTimeout(resolve, 0));
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 400 && !condition(); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  if (!condition()) throw new Error(`timed out waiting for ${what}`);
}

let requests: Array<{ url: string; authorization: string | null; body: string }> = [];
let respond: (url: string) => Promise<Response> = async () => {
  throw new Error('unexpected request');
};
let releaseHeldResponses: () => void = () => {};
const realFetch = globalThis.fetch;


function openRouterRequests(): Array<{ url: string; authorization: string | null; body: string }> {
  return requests.filter(request => request.url.startsWith(OPENROUTER_BASE_URL));
}

let loggerSpies: ReturnType<typeof spyOn>[] = [];
let modeSpy: ReturnType<typeof spyOn> | null = null;
let savedEnv: Record<string, string | undefined> = {};
let savedSettings: string | null = null;
let savedHealth: string | null = null;

function restoreFile(filePath: string, content: string | null): void {
  if (content === null) rmSync(filePath, { force: true });
  else writeFileSync(filePath, content, 'utf-8');
}

guardSharedQuotaCooldownSingleton('session-routes-classified-failures.test.ts');
guardSharedProcessRegistrySingleton('session-routes-classified-failures.test.ts');

describe('SessionRoutes — classified observer failures', () => {
  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.MEMINDEX_OBSERVE_BARE_PROMPTS = 'true';
    savedSettings = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : null;
    savedHealth = existsSync(healthPath) ? readFileSync(healthPath, 'utf-8') : null;
    rmSync(healthPath, { force: true });
    clearDependencyStatus('claude_cli');

    requests = [];
    claudeRuns = [];
    queuedObservations = [];
    respond = async () => { throw new Error('unexpected request'); };
    releaseHeldResponses = () => {};
    __resetContextWindowCacheForTests();
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === MODEL_CATALOGUE_URL) {
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      requests.push({
        url,
        authorization: new Headers(init?.headers).get('authorization'),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return respond(url);
    }) as unknown as typeof fetch;

    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    ];
    modeSpy = spyOn(ModeManager, 'getInstance').mockReturnValue({
      getActiveMode: () => mockMode,
    } as unknown as ModeManager);
  });

  afterEach(async () => {
    respond = async () => openRouterError(400, 'bad request');
    releaseHeldResponses();
    for (let round = 0; round < 10; round++) {
      claudeRuns.splice(0).forEach(finish => finish());
      const running = [...(harness?.sessions.values() ?? [])]
        .map(s => s.generatorPromise)
        .filter((pending): pending is Promise<void> => pending !== null);
      await Promise.allSettled(running);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    harness = null;

    globalThis.fetch = realFetch;
    loggerSpies.forEach(spy => spy.mockRestore());
    modeSpy?.mockRestore();
    resetQuotaCooldownsForTesting();
    __resetContextWindowCacheForTests();
    clearDependencyStatus('claude_cli');
    restoreFile(settingsPath, savedSettings);
    restoreFile(healthPath, savedHealth);
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  describe('a personal key\'s failures', () => {
    it('a personal openrouter.ai key running dry is booked once with the provider\'s words', async () => {
      const id = 920003;
      seedSettings();
      respond = async () => new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 });
      const { routes } = makeHarness([id]);

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      expect(openRouterRequests()).toHaveLength(1);
      expect(getQuotaCooldown('openrouter')?.message).toContain('Insufficient credits');
      const health = readObserverHealth();
      expect(health?.consecutiveFailures).toBe(1);
      expect(health?.lastErrorKind).toBe('quota_exhausted');
      expect(health?.lastErrorMessage).toContain('Insufficient credits');
    });

    it('books nothing for an externally aborted generator', async () => {
      const id = 920004;
      seedSettings();
      const abortedAgent = {
        startSession: mock((s: ActiveSession) => {
          s.abortController.abort();
          return Promise.reject(new Error('aborted'));
        }),
      };
      const { routes } = makeHarness([id], abortedAgent);

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      expect(abortedAgent.startSession).toHaveBeenCalledTimes(1);
      expect(readObserverHealth()?.consecutiveFailures ?? 0).toBe(0);
    });
  });

  describe('other classified failures are booked once, with the provider\'s words', () => {
    it('a refused credential is booked with its detail, shown at the next SessionStart, and cooled down', async () => {
      const id = 923001;
      seedSettings({ MEMINDEX_OPENROUTER_API_KEY: 'sk-or-v1-revoked-test-key' });
      respond = async () => new Response(JSON.stringify({ error: { message: 'User not found.', code: 401 } }), { status: 401 });
      const telemetrySpy = spyOn(telemetryBuffer, 'record');
      try {
        const { routes } = makeHarness([id]);

        await routes.ensureGeneratorRunning(id, 'observation');
        await settle(id);

        const health = readObserverHealth();
        expect(health?.lastErrorKind).toBe('auth_invalid');
        expect(health?.lastErrorMessage).toContain('User not found.');

        const notice = observerHealthWarning();
        expect(notice).toContain('User not found.');
        expect(notice).toContain('~/.memindex/settings.json');
        expect(notice).not.toContain('npx memindex restart');

        expect(getQuotaCooldown('openrouter')).not.toBeNull();
        expect(readObserverHealth()?.quotaCooldown ?? null).toBeNull();
        await routes.ensureGeneratorRunning(id, 'observation');
        await settle(id);
        expect(openRouterRequests()).toHaveLength(1);

        const aborted = telemetrySpy.mock.calls.find(([event, sessionId, props]) =>
          event === 'session_compressed' && sessionId === id && (props as { outcome?: string })?.outcome === 'aborted');
        expect((aborted?.[2] as { abort_reason?: string } | undefined)?.abort_reason).toBe('auth');
      } finally {
        telemetrySpy.mockRestore();
      }
    });

    it('a moderation 403 on one flagged input is booked for that input only: no cooldown, no "credentials refused"', async () => {
      const id = 923007;
      seedSettings({
        MEMINDEX_OPENROUTER_MODEL: 'openai/gpt-4o-mini',
      });
      respond = async () => new Response(JSON.stringify({ error: {
        code: 403,
        message: 'openai/gpt-4o-mini requires moderation on OpenAI. Your input was flagged for "harassment".',
        metadata: { reasons: ['harassment'], flagged_input: 'the observed tool output' },
      } }), { status: 403 });
      const { routes } = makeHarness([id]);

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      expect(readObserverHealth()?.lastErrorKind).toBe('unrecoverable');
      expect(observerHealthWarning()).not.toContain('refused');
      expect(getQuotaCooldown('openrouter')).toBeNull();
    });

    it('three transient pauses (a network fault, then a 5xx, twice) raise no banner', async () => {
      const id = 923003;
      seedSettings();
      const { routes, completionHandler } = makeHarness([id]);

      respond = async () => { throw new TypeError('fetch failed'); };
      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);
      respond = async () => openRouterError(503, 'The observer model is temporarily unavailable.');
      for (let pause = 0; pause < 2; pause++) {
        await routes.ensureGeneratorRunning(id, 'observation');
        await settle(id);
      }

      expect(openRouterRequests()).toHaveLength(2 + 1 + 1);
      expect(completionHandler.finalizeSession).not.toHaveBeenCalled();
      expect(readObserverHealth()?.consecutiveFailures ?? 0).toBe(0);
      expect(observerHealthWarning()).not.toContain("can't save memories");
      expect(getQuotaCooldown('openrouter')).toBeNull();
    });

    it('a transient error that ended the run without a pause is still booked (Claude overloaded)', async () => {
      const id = 923006;
      seedSettings({ MEMINDEX_PROVIDER: 'claude' });
      const { routes, claudeAgent } = makeHarness([id]);
      claudeAgent.startSession.mockImplementationOnce(() => Promise.reject(
        new ClassifiedProviderError('Anthropic overloaded', { kind: 'transient', cause: null }),
      ));

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      const health = readObserverHealth();
      expect(health?.consecutiveFailures).toBe(1);
      expect(health?.lastErrorKind).toBe('transient');
    });

    it('OpenRouter\'s daily free-model limit is a spent allowance: the quota breaker, never resumed', async () => {
      const id = 923004;
      seedSettings({
        MEMINDEX_OPENROUTER_MODEL: 'some/model:free',
      });
      respond = async () => new Response(JSON.stringify({
        error: { message: 'Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day', code: 429 },
      }), { status: 429 });
      const { routes } = makeHarness([id]);

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      expect(openRouterRequests()).toHaveLength(1);
      const cooldown = getQuotaCooldown('openrouter');
      expect(cooldown?.window).toBeUndefined();
      expect(isQuotaCooldownActive('openrouter', cooldown!.armedAtMs + RATE_LIMIT_RECHECK_COOLDOWN_MS + 1)).toBe(true);
      expect(readObserverHealth()?.lastErrorKind).toBe('quota_exhausted');

      await new Promise(resolve => setTimeout(resolve, 50));
      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);
      expect(openRouterRequests()).toHaveLength(1);
    });

    it('OpenRouter\'s per-minute free-model limit holds only the short throttle window', async () => {
      const id = 923007;
      seedSettings({
        MEMINDEX_OPENROUTER_MODEL: 'some/model:free',
      });
      respond = async () => new Response(JSON.stringify({
        error: { message: 'Rate limit exceeded: free-models-per-min.', code: 429 },
      }), { status: 429 });
      const { routes } = makeHarness([id]);

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      expect(openRouterRequests()).toHaveLength(3);
      const cooldown = getQuotaCooldown('openrouter');
      expect(cooldown?.window).toBe('rate_limit');
      expect(readObserverHealth()?.lastErrorKind).toBe('rate_limit');
      expect(isQuotaCooldownActive('openrouter', cooldown!.armedAtMs + RATE_LIMIT_RECHECK_COOLDOWN_MS + 1)).toBe(false);
    });

    it('caps consecutive Retry-After resumes, then arms the breaker', async () => {
      const id = 923005;
      seedSettings();
      respond = async () => openRouterError(429, 'Too many requests.', { 'retry-after': '0' });
      const { routes } = makeHarness([id]);

      await routes.ensureGeneratorRunning(id, 'observation');
      await waitFor(() => getQuotaCooldown('openrouter') !== null, 'the breaker after the last allowed resume');

      expect(openRouterRequests()).toHaveLength(12);
      expect(getQuotaCooldown('openrouter')?.window).toBe('rate_limit');
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(openRouterRequests()).toHaveLength(12);
    });

    it('a rate limit that outlives the retries is never a spent allowance, and resumes after Retry-After', async () => {
      const id = 923002;
      seedSettings();
      let answered = 0;
      const held = new Promise<void>(resolve => { releaseHeldResponses = resolve; });
      respond = async () => {
        answered++;
        if (answered <= 3) return openRouterError(429, 'Too many requests.', { 'retry-after': '0' });
        await held;
        return openRouterError(400, 'bad request');
      };
      const telemetrySpy = spyOn(telemetryBuffer, 'record');
      try {
        const { routes } = makeHarness([id]);

        await routes.ensureGeneratorRunning(id, 'observation');
        await settle(id);

        expect(openRouterRequests().length).toBeGreaterThanOrEqual(3);
        expect(getQuotaCooldown('openrouter')).toBeNull();
        const health = readObserverHealth();
        expect(health?.lastErrorKind).toBe('rate_limit');

        const aborted = telemetrySpy.mock.calls.find(([event, sessionId, props]) =>
          event === 'session_compressed' && sessionId === id && (props as { outcome?: string })?.outcome === 'aborted');
        expect((aborted?.[2] as { abort_reason?: string } | undefined)?.abort_reason).toBe('rate_limit');

        await waitFor(() => openRouterRequests().length === 4, 'the resumed request');
      } finally {
        telemetrySpy.mockRestore();
      }
    });
  });

  describe('a signed-out Claude observer (#4150)', () => {
    function answerSignedOut(s: ActiveSession): Promise<void> {
      s.abortReason = 'auth:observer_text';
      s.abortController.abort();
      return Promise.resolve();
    }

    it('is booked as a refused credential with the /login remedy, shown at the next SessionStart', async () => {
      const id = 924001;
      seedSettings({ MEMINDEX_PROVIDER: 'claude' });
      const { routes, claudeAgent, completionHandler } = makeHarness([id]);
      claudeAgent.startSession.mockImplementationOnce(answerSignedOut);

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      const health = readObserverHealth();
      expect(health?.consecutiveFailures).toBe(1);
      expect(health?.lastErrorProvider).toBe('claude');
      expect(health?.lastErrorKind).toBe('auth_invalid');
      expect(health?.lastErrorAction).toContain('/login');
      expect(completionHandler.finalizeSession).not.toHaveBeenCalled();

      const notice = observerHealthWarning();
      expect(notice).toContain('What to do: Run /login in Claude Code');
      expect(notice).not.toContain('npx memindex restart');
    });

    it('an org that disabled subscription access is booked with the API-key / admin remedy, not /login (#4677)', async () => {
      const id = 924004;
      seedSettings({ MEMINDEX_PROVIDER: 'claude' });
      const { routes, claudeAgent, completionHandler } = makeHarness([id]);
      claudeAgent.startSession.mockImplementationOnce((s: ActiveSession) => {
        s.abortReason = 'auth:observer_org_policy';
        s.abortController.abort();
        return Promise.resolve();
      });

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      const health = readObserverHealth();
      expect(health?.consecutiveFailures).toBe(1);
      expect(health?.lastErrorKind).toBe('auth_invalid');
      expect(health?.lastErrorMessage).toContain('organization has disabled Claude subscription access');
      expect(health?.lastErrorAction).toContain('ANTHROPIC_API_KEY');
      expect(health?.lastErrorAction).not.toContain('/login');
      expect(completionHandler.finalizeSession).not.toHaveBeenCalled();
    });

    it('a classified refusal that also paused on the prose is booked once, by the catch', async () => {
      const id = 924002;
      seedSettings({ MEMINDEX_PROVIDER: 'claude' });
      const { routes, claudeAgent } = makeHarness([id]);
      claudeAgent.startSession.mockImplementationOnce((s: ActiveSession) => {
        s.abortReason = 'auth:observer_text';
        s.abortController.abort();
        return Promise.reject(new ClassifiedProviderError('The provider refused the credential', {
          kind: 'auth_invalid',
          cause: null,
          action: 'Run /login',
        }));
      });

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      const health = readObserverHealth();
      expect(health?.consecutiveFailures).toBe(1);
      expect(health?.lastErrorMessage).toBe('The provider refused the credential');
    });
  });

  describe('claims never outlive a run that did not start', () => {
    it('releases the quota-probe claim when the start throws after admission', async () => {
      const id = 924001;
      seedSettings();
      recordQuotaExhausted('openrouter', 'test breaker', undefined, Date.now() - QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS - 1_000);
      const { routes } = makeHarness([id]);
      (routes as any).applyTierRouting = async () => { throw new Error('tier routing failed'); };

      await expect(routes.ensureGeneratorRunning(id, 'observation')).rejects.toThrow('tier routing failed');

      expect(getQuotaCooldown('openrouter')?.probeClaimId).toBeNull();
    });
  });

  describe('the default: the user prompt rides on the first observation (MEMINDEX_OBSERVE_BARE_PROMPTS unset)', () => {
    const FIRST_OBSERVATION = {
      id: 4336,
      type: 'observation',
      tool_name: 'Read',
      tool_input: { file_path: 'src/router.ts' },
      tool_response: 'export const router = {};',
      prompt_number: 1,
    };

    beforeEach(() => {
      delete process.env.MEMINDEX_OBSERVE_BARE_PROMPTS;
      queuedObservations = [FIRST_OBSERVATION];
    });

    function expectPromptAndObservationInOneRequest(sent: Array<{ body: string }>): void {
      expect(sent).toHaveLength(1);
      expect(sent[0].body).toContain('<user_request>test prompt</user_request>');
      expect(sent[0].body).toContain('<what_happened>Read</what_happened>');
    }

    it('a refused credential is still booked once, with its detail, and cooled down', async () => {
      const id = 926201;
      seedSettings({ MEMINDEX_OPENROUTER_API_KEY: 'sk-or-v1-revoked-test-key' });
      respond = async () => new Response(JSON.stringify({ error: { message: 'User not found.', code: 401 } }), { status: 401 });
      const { routes } = makeHarness([id]);

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);

      expectPromptAndObservationInOneRequest(openRouterRequests());
      const health = readObserverHealth();
      expect(health?.lastErrorKind).toBe('auth_invalid');
      expect(health?.lastErrorMessage).toContain('User not found.');
      expect(getQuotaCooldown('openrouter')).not.toBeNull();

      await routes.ensureGeneratorRunning(id, 'observation');
      await settle(id);
      expect(openRouterRequests()).toHaveLength(1);
    });
  });
});
