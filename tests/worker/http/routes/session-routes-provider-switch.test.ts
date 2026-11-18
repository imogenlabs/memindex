import { describe, it, expect, mock, beforeEach, afterEach, afterAll, spyOn } from 'bun:test';
import { logger } from '../../../../src/utils/logger.js';

import * as realProviderDispatch from '../../../../src/services/worker/provider-dispatch.js';
const realProviderDispatchSnapshot = { ...realProviderDispatch };

const providerSelectionBox: { current: 'claude' | 'gemini' | 'openrouter' | 'codex'; fallbackFrom?: 'claude' | 'gemini' | 'openrouter' | 'codex' } = { current: 'claude' };

mock.module('../../../../src/services/worker/provider-dispatch.js', () => ({
  ...realProviderDispatchSnapshot,
  selectProviderForGenerator: () => ({ provider: providerSelectionBox.current, fallbackFrom: providerSelectionBox.fallbackFrom ?? null }),
  getSelectedProvider: () => providerSelectionBox.current,
}));

import { SessionRoutes } from '../../../../src/services/worker/http/routes/SessionRoutes.js';
import { telemetryBuffer } from '../../../../src/services/telemetry/buffer.js';
import { getProcessRegistry, waitForSlot, isSessionParkedForSlot } from '../../../../src/supervisor/process-registry.js';
import { guardSharedProcessRegistrySingleton } from '../../../supervisor/process-registry-singleton-guard.js';
import { guardSharedQuotaCooldownSingleton } from '../../../shared/quota-cooldown-singleton-guard.js';
import {
  CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS,
  clearDependencyStatus,
  getDependencyStatus,
  recordCodexCliSetupRequired,
} from '../../../../src/shared/dependency-health.js';
import {
  QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
  tryAdmitQuotaProbe,
} from '../../../../src/shared/quota-cooldown.js';
import type { ActiveSession, ConversationMessage } from '../../../../src/services/worker-types.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];

function makeConversationHistory(): ConversationMessage[] {
  return [{ role: 'user', content: 'hello' }];
}

function makeFakeSession(sessionDbId: number): ActiveSession {
  return {
    sessionDbId,
    contentSessionId: `content-${sessionDbId}`,
    memorySessionId: null,
    project: 'test-project',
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
    conversationHistory: makeConversationHistory(),
    currentProvider: null,
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    consecutiveContextOverflows: 0,
    lastGeneratorActivity: Date.now(),
  };
}

function makeFakeMessageBuffer() {
  return {
    getPendingCount: mock(() => 1),
    peekTypes: mock(() => [] as Array<{ message_type: string; tool_name?: string }>),
  };
}

function makeRoutes(session: ActiveSession, agents: {
  sdkAgent: { startSession: ReturnType<typeof mock> };
  geminiAgent: { startSession: ReturnType<typeof mock> };
  openRouterAgent: { startSession: ReturnType<typeof mock> };
  codexAgent?: { startSession: ReturnType<typeof mock> };
}) {
  const messageBuffer = makeFakeMessageBuffer();
  const sessionManager = {
    getSession: mock((id: number) => (id === session.sessionDbId ? session : undefined)),
    getMessageBuffer: mock(() => messageBuffer),
    removeSessionImmediate: mock(() => {}),
  };
  const completionHandler = {
    finalizeSession: mock(() => Promise.resolve()),
  };

  const routes = new SessionRoutes(
    sessionManager as any,
    {} as any,
    agents.sdkAgent as any,
    agents.geminiAgent as any,
    agents.openRouterAgent as any,
    {} as any,
    {} as any,
    completionHandler as any,
    agents.codexAgent as any,
  );

  return { routes, sessionManager, completionHandler, messageBuffer };
}

const registry = getProcessRegistry();
const registeredIds: string[] = [];

function registerFakeOccupant(sessionId: string | number): string {
  const id = `sdk:switch-test-${sessionId}:${Math.random().toString(36).slice(2)}`;
  registry.register(id, {
    pid: process.pid,
    type: 'sdk',
    sessionId,
    startedAt: new Date().toISOString(),
  });
  registeredIds.push(id);
  return id;
}

guardSharedProcessRegistrySingleton('session-routes-provider-switch.test.ts');
guardSharedQuotaCooldownSingleton('session-routes-provider-switch.test.ts');

afterAll(() => {
  mock.module('../../../../src/services/worker/provider-dispatch.js', () => realProviderDispatchSnapshot);
});

describe('SessionRoutes.ensureGeneratorRunning — provider switch (#2756)', () => {
  beforeEach(() => {
    providerSelectionBox.current = 'claude';
    providerSelectionBox.fallbackFrom = undefined;
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    ];
    clearDependencyStatus('claude_cli');
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    clearDependencyStatus('claude_cli');
    clearDependencyStatus('codex_cli');
    while (registeredIds.length > 0) {
      const id = registeredIds.pop();
      if (id) registry.unregister(id);
    }
  });

  it('aborts a PARKED generator and switches immediately when the provider changes', async () => {
    const sessionDbId = 900001;
    const session = makeFakeSession(sessionDbId);

    registerFakeOccupant('occupant-for-900001');

    const sdkAgent = {
      startSession: mock((s: ActiveSession) => waitForSlot(1, s.abortController.signal, s.sessionDbId)),
    };
    const geminiAgent = { startSession: mock(() => Promise.resolve()) };
    const openRouterAgent = { startSession: mock(() => new Promise<void>(() => {})) };

    const { routes, sessionManager, completionHandler } = makeRoutes(session, { sdkAgent, geminiAgent, openRouterAgent });

    await routes.ensureGeneratorRunning(sessionDbId, 'init');

    expect(sdkAgent.startSession).toHaveBeenCalledTimes(1);
    expect(session.currentProvider).toBe('claude');
    expect(session.generatorPromise).not.toBeNull();
    expect(isSessionParkedForSlot(sessionDbId)).toBe(true);

    const originalAbortController = session.abortController;
    const originalClaimedMessageIds = session.claimedMessageIds;

    const telemetrySpy = spyOn(telemetryBuffer, 'record');

    providerSelectionBox.current = 'openrouter';
    await routes.ensureGeneratorRunning(sessionDbId, 'ingest');

    const abortedTelemetryCall = telemetrySpy.mock.calls.find(
      ([event, id]) => event === 'session_compressed' && id === sessionDbId
    );
    expect(abortedTelemetryCall).toBeDefined();
    expect((abortedTelemetryCall?.[2] as Record<string, unknown> | undefined)?.abort_reason).toBe('provider_switch');
    telemetrySpy.mockRestore();

    expect(originalAbortController.signal.aborted).toBe(true);
    expect(isSessionParkedForSlot(sessionDbId)).toBe(false);
    expect(openRouterAgent.startSession).toHaveBeenCalledTimes(1);
    expect(session.currentProvider).toBe('openrouter');
    expect(session.generatorPromise).not.toBeNull();
    expect(session.abortController).not.toBe(originalAbortController);
    expect(session.abortController.signal.aborted).toBe(false);

    expect(session.claimedMessageIds).toBe(originalClaimedMessageIds);
    expect(session.abortReason ?? null).toBeNull();

    expect(completionHandler.finalizeSession).not.toHaveBeenCalled();
    expect(sessionManager.removeSessionImmediate).not.toHaveBeenCalled();
  });

  for (const parkedSwitch of [false, true]) {
    it(`honors Codex setup cooldown and admits one recovery probe on ${parkedSwitch ? 'parked switch' : 'fresh start'}`, async () => {
      const session = makeFakeSession(parkedSwitch ? 900007 : 900006);
      const sdkAgent = {
        startSession: mock((s: ActiveSession) => waitForSlot(1, s.abortController.signal, s.sessionDbId)),
      };
      const geminiAgent = { startSession: mock(() => Promise.resolve()) };
      const openRouterAgent = { startSession: mock(() => Promise.resolve()) };
      const codexAgent = { startSession: mock(() => new Promise<void>(() => {})) };
      const { routes, sessionManager, completionHandler } = makeRoutes(session, {
        sdkAgent, geminiAgent, openRouterAgent, codexAgent,
      });
      if (parkedSwitch) {
        registerFakeOccupant('codex-switch-occupant');
        await routes.ensureGeneratorRunning(session.sessionDbId, 'init');
        expect(isSessionParkedForSlot(session.sessionDbId)).toBe(true);
      }
      const history = session.conversationHistory;
      const status = recordCodexCliSetupRequired('login required');
      providerSelectionBox.current = 'codex';
      await routes.ensureGeneratorRunning(session.sessionDbId, 'ingest');
      expect(codexAgent.startSession).not.toHaveBeenCalled();
      expect(session.generatorPromise).toBeNull();
      expect(session.conversationHistory).toBe(history);
      expect(completionHandler.finalizeSession).not.toHaveBeenCalled();
      expect(sessionManager.removeSessionImmediate).not.toHaveBeenCalled();
      expect(geminiAgent.startSession).not.toHaveBeenCalled();
      expect(openRouterAgent.startSession).not.toHaveBeenCalled();

      status.recordedAtMs = Date.now() - CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS - 1;
      await Promise.all([
        routes.ensureGeneratorRunning(session.sessionDbId, 'retry-a'),
        routes.ensureGeneratorRunning(session.sessionDbId, 'retry-b'),
      ]);
      expect(codexAgent.startSession).toHaveBeenCalledTimes(1);
      expect(session.currentProvider).toBe('codex');
      expect(getDependencyStatus('codex_cli')).toBeNull();
    });
  }

  it('does not touch a generator that already acquired its slot (mid-response)', async () => {
    const sessionDbId = 900002;
    const session = makeFakeSession(sessionDbId);

    const sdkAgent = { startSession: mock(() => new Promise<void>(() => {})) };
    const geminiAgent = { startSession: mock(() => Promise.resolve()) };
    const openRouterAgent = { startSession: mock(() => Promise.resolve()) };

    const { routes } = makeRoutes(session, { sdkAgent, geminiAgent, openRouterAgent });

    await routes.ensureGeneratorRunning(sessionDbId, 'init');
    expect(sdkAgent.startSession).toHaveBeenCalledTimes(1);
    expect(isSessionParkedForSlot(sessionDbId)).toBe(false);

    const originalAbortController = session.abortController;
    const originalGeneratorPromise = session.generatorPromise;

    providerSelectionBox.current = 'openrouter';
    await routes.ensureGeneratorRunning(sessionDbId, 'ingest');

    expect(originalAbortController.signal.aborted).toBe(false);
    expect(session.abortController).toBe(originalAbortController);
    expect(session.generatorPromise).toBe(originalGeneratorPromise);
    expect(session.currentProvider).toBe('claude');
    expect(openRouterAgent.startSession).not.toHaveBeenCalled();
    expect(session.providerSwitchPending).toBe(true);
    providerSelectionBox.current = 'claude';
    await routes.ensureGeneratorRunning(sessionDbId, 'ingest');
    expect(session.providerSwitchPending).toBe(false);
  });

  it('asks a running stand-in to switch back once its primary is selected again (#4846)', async () => {
    const sessionDbId = 900004;
    const session = makeFakeSession(sessionDbId);

    // A Claude stand-in for openrouter, mid-session: its generator never ends.
    const sdkAgent = { startSession: mock(() => new Promise<void>(() => {})) };
    const geminiAgent = { startSession: mock(() => Promise.resolve()) };
    const openRouterAgent = { startSession: mock(() => Promise.resolve()) };
    const { routes } = makeRoutes(session, { sdkAgent, geminiAgent, openRouterAgent });

    await routes.ensureGeneratorRunning(sessionDbId, 'init');
    session.fallbackFrom = 'openrouter';
    const originalAbortController = session.abortController;

    providerSelectionBox.current = 'openrouter';
    await routes.ensureGeneratorRunning(sessionDbId, 'ingest');

    // Not aborted mid-reply: the switch waits for the next message boundary.
    expect(session.providerSwitchPending).toBe(true);
    expect(originalAbortController.signal.aborted).toBe(false);
    expect(session.currentProvider).toBe('claude');
    expect(openRouterAgent.startSession).not.toHaveBeenCalled();

    // The primary failed again elsewhere; dispatch selects the stand-in again.
    providerSelectionBox.current = 'claude';
    await routes.ensureGeneratorRunning(sessionDbId, 'ingest');
    expect(session.providerSwitchPending).toBe(false);
  });

  it('does not switch a running generator away from the provider dispatch routes around (its own probe)', async () => {
    const sessionDbId = 900008;
    const session = makeFakeSession(sessionDbId);
    const sdkAgent = { startSession: mock(() => new Promise<void>(() => {})) };
    const geminiAgent = { startSession: mock(() => Promise.resolve()) };
    const openRouterAgent = { startSession: mock(() => Promise.resolve()) };
    const { routes } = makeRoutes(session, { sdkAgent, geminiAgent, openRouterAgent });

    await routes.ensureGeneratorRunning(sessionDbId, 'init');
    expect(session.currentProvider).toBe('claude');

    // The primary's probe is in flight on this generator, so dispatch sends
    // other work to the fallback meanwhile.
    providerSelectionBox.current = 'openrouter';
    providerSelectionBox.fallbackFrom = 'claude';
    await routes.ensureGeneratorRunning(sessionDbId, 'ingest');

    expect(session.providerSwitchPending).toBe(false);
    expect(session.currentProvider).toBe('claude');
    expect(openRouterAgent.startSession).not.toHaveBeenCalled();
  });

  it('leaves an openrouter session\'s provider-change path unaffected (never parked, by construction)', async () => {
    const sessionDbId = 900003;
    const session = makeFakeSession(sessionDbId);

    const sdkAgent = { startSession: mock(() => Promise.resolve()) };
    const geminiAgent = { startSession: mock(() => Promise.resolve()) };
    const openRouterAgent = { startSession: mock(() => new Promise<void>(() => {})) };

    const { routes } = makeRoutes(session, { sdkAgent, geminiAgent, openRouterAgent });

    providerSelectionBox.current = 'openrouter';
    await routes.ensureGeneratorRunning(sessionDbId, 'init');
    expect(openRouterAgent.startSession).toHaveBeenCalledTimes(1);
    expect(isSessionParkedForSlot(sessionDbId)).toBe(false);

    const originalAbortController = session.abortController;

    providerSelectionBox.current = 'claude';
    await routes.ensureGeneratorRunning(sessionDbId, 'ingest');

    expect(isSessionParkedForSlot(sessionDbId)).toBe(false);
    expect(originalAbortController.signal.aborted).toBe(false);
    expect(session.abortController).toBe(originalAbortController);
    expect(session.currentProvider).toBe('openrouter');
    expect(sdkAgent.startSession).not.toHaveBeenCalled();
  });

  describe('ensureGeneratorRunning — concurrent-call serialization (#2756 round 3)', () => {
    it('two concurrent fresh-start calls on the same never-started session only start ONE generator', async () => {
      const sessionDbId = 900004;
      const session = makeFakeSession(sessionDbId);

      const sdkAgent = { startSession: mock(() => new Promise<void>(() => {})) };
      const geminiAgent = { startSession: mock(() => Promise.resolve()) };
      const openRouterAgent = { startSession: mock(() => Promise.resolve()) };

      const { routes } = makeRoutes(session, { sdkAgent, geminiAgent, openRouterAgent });

      const p1 = routes.ensureGeneratorRunning(sessionDbId, 'init-a');
      const p2 = routes.ensureGeneratorRunning(sessionDbId, 'init-b');
      await Promise.all([p1, p2]);

      expect(sdkAgent.startSession).toHaveBeenCalledTimes(1);
      expect(session.currentProvider).toBe('claude');
    });

    it('a concurrent call landing while a provider-switch-while-parked call is mid-flight does not double-start the new provider', async () => {
      const sessionDbId = 900005;
      const session = makeFakeSession(sessionDbId);

      registerFakeOccupant('occupant-for-900005');

      const sdkAgent = {
        startSession: mock((s: ActiveSession) => waitForSlot(1, s.abortController.signal, s.sessionDbId)),
      };
      const geminiAgent = { startSession: mock(() => Promise.resolve()) };
      const openRouterAgent = { startSession: mock(() => new Promise<void>(() => {})) };

      const { routes } = makeRoutes(session, { sdkAgent, geminiAgent, openRouterAgent });

      await routes.ensureGeneratorRunning(sessionDbId, 'init');
      expect(isSessionParkedForSlot(sessionDbId)).toBe(true);

      let tierRoutingReached = false;
      let releaseTierRouting!: () => void;
      const tierRoutingGate = new Promise<void>(resolve => { releaseTierRouting = resolve; });
      (routes as any).applyTierRouting = async () => {
        tierRoutingReached = true;
        await tierRoutingGate;
      };

      providerSelectionBox.current = 'openrouter';
      const p1 = routes.ensureGeneratorRunning(sessionDbId, 'ingest-a');

      for (let i = 0; i < 1000 && !tierRoutingReached; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      expect(tierRoutingReached).toBe(true);
      expect(session.generatorPromise).toBeNull();
      expect(session.currentProvider).toBeNull();

      const p2 = routes.ensureGeneratorRunning(sessionDbId, 'ingest-b');

      await new Promise(resolve => setTimeout(resolve, 0));
      expect(openRouterAgent.startSession).not.toHaveBeenCalled();

      releaseTierRouting();
      await Promise.all([p1, p2]);

      expect(openRouterAgent.startSession).toHaveBeenCalledTimes(1);
      expect(session.currentProvider).toBe('openrouter');
    });
  });
});

describe('SessionRoutes — the parked-slot race at a quota window edge (quota fallback)', () => {
  beforeEach(() => {
    providerSelectionBox.current = 'claude';
    providerSelectionBox.fallbackFrom = undefined;
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    ];
    clearDependencyStatus('claude_cli');
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    clearDependencyStatus('claude_cli');
    while (registeredIds.length > 0) {
      const id = registeredIds.pop();
      if (id) registry.unregister(id);
    }
    resetQuotaCooldownsForTesting();
  });

  it('a parked session that loses the primary probe starts nothing and keeps its work', async () => {
    const sessionDbId = 900101;
    const session = makeFakeSession(sessionDbId);
    registerFakeOccupant('occupant-for-900101');

    const sdkAgent = { startSession: mock((s: ActiveSession) => waitForSlot(1, s.abortController.signal, s.sessionDbId)) };
    const geminiAgent = { startSession: mock(() => new Promise<void>(() => {})) };
    const openRouterAgent = { startSession: mock(() => Promise.resolve()) };
    const { routes, sessionManager, completionHandler } = makeRoutes(session, { sdkAgent, geminiAgent, openRouterAgent });

    await routes.ensureGeneratorRunning(sessionDbId, 'init');
    expect(isSessionParkedForSlot(sessionDbId)).toBe(true);

    recordQuotaExhausted('gemini', 'Daily limit reached', undefined, Date.now() - QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS - 1);
    expect(tryAdmitQuotaProbe('gemini').admitted).toBe(true);
    providerSelectionBox.current = 'gemini';
    await routes.ensureGeneratorRunning(sessionDbId, 'ingest');

    expect(isSessionParkedForSlot(sessionDbId)).toBe(false);
    expect(geminiAgent.startSession).not.toHaveBeenCalled();
    expect(completionHandler.finalizeSession).not.toHaveBeenCalled();
    expect(sessionManager.removeSessionImmediate).not.toHaveBeenCalled();
    expect(session.conversationHistory).toHaveLength(1);
  });
});
