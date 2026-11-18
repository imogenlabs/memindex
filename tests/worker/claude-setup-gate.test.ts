import { describe, it, expect, beforeEach, afterEach, afterAll, mock } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';
import { OBSERVER_SESSIONS_DIR, ensureObserverSessionsDir } from '../../src/shared/paths.js';
import {
  CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS,
  getDependencyStatus,
  resetDependencyStatusesForTesting,
} from '../../src/shared/dependency-health.js';
import type { ActiveSession } from '../../src/services/worker-types.js';
import * as realFindClaudeExecutableModule from '../../src/shared/find-claude-executable.js';

const realFindClaudeExecutableSnapshot = { ...realFindClaudeExecutableModule };

const actualFindClaude = { ...(await import('../../src/shared/find-claude-executable.js')) };
const realFindClaudeExecutable = actualFindClaude.findClaudeExecutable;

type FindClaudeExecutable = typeof realFindClaudeExecutable;
let findClaudeExecutableImpl: (...args: Parameters<FindClaudeExecutable>) => string | Promise<string> = realFindClaudeExecutable;

mock.module('../../src/shared/find-claude-executable.js', () => ({
  ...actualFindClaude,
  findClaudeExecutable: (...args: Parameters<FindClaudeExecutable>) => findClaudeExecutableImpl(...args),
}));

afterAll(() => {
  findClaudeExecutableImpl = realFindClaudeExecutable;
  mock.module('../../src/shared/find-claude-executable.js', () => realFindClaudeExecutableSnapshot);
});

const { SessionRoutes } = await import('../../src/services/worker/http/routes/SessionRoutes.js');
const { ClaudeProvider, classifyClaudeError } = await import('../../src/services/worker/ClaudeProvider.js');

function makeSession(): ActiveSession {
  return {
    sessionDbId: 42,
    contentSessionId: 'content-42',
    memorySessionId: null,
    project: 'project',
    platformSource: 'claude',
    userPrompt: 'prompt',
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
  };
}

describe('Claude setup-required generator gate', () => {
  const realDateNow = Date.now;

  beforeEach(() => {
    resetDependencyStatusesForTesting();
    findClaudeExecutableImpl = () => '/mock/claude';
    Date.now = realDateNow;
  });

  afterEach(() => {
    Date.now = realDateNow;
    resetDependencyStatusesForTesting();
  });

  it('skips immediate repeat starts, then rechecks and clears status after cooldown repair', async () => {
    const session = makeSession();
    let activeSession: ActiveSession | undefined = session;
    let starts = 0;
    let findAttempts = 0;
    let finalizerCalls = 0;
    let removeSessionImmediateCalls = 0;
    let clearTransportResumeCalls = 0;
    let repairedRunResolve: (() => void) | null = null;

    const sessionManager = {
      getSession: () => activeSession,
      clearTransportResume: () => { clearTransportResumeCalls += 1; },
      getMessageBuffer: () => ({
        getPendingCount: () => 1,
        peekTypes: () => [],
      }),
      removeSessionImmediate: () => {
        removeSessionImmediateCalls += 1;
        activeSession = undefined;
      },
    };

    const claudeProvider = {
      startSession: async () => {
        starts += 1;
        if (starts === 1) {
          throw new ClassifiedProviderError('Claude executable not found', {
            kind: 'setup_required',
            cause: new Error('Claude executable not found'),
          });
        }
        await new Promise<void>(resolve => {
          repairedRunResolve = resolve;
        });
      },
    };

    const routes = new SessionRoutes(
      sessionManager as any,
      {} as any,
      claudeProvider as any,
      { startSession: async () => {} } as any,
      { startSession: async () => {} } as any,
      {} as any,
      {} as any,
      {
        finalizeSession: async () => {
          finalizerCalls += 1;
        },
      } as any,
    );

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
    await session.generatorPromise;

    expect(starts).toBe(1);
    expect(getDependencyStatus('claude_cli')).toMatchObject({
      kind: 'setup_required',
      remediation: expect.stringContaining('Claude Code CLI'),
    });
    expect(activeSession).toBe(session);
    expect(session.generatorPromise).toBeNull();
    expect(clearTransportResumeCalls).toBe(1);
    expect(finalizerCalls).toBe(0);
    expect(removeSessionImmediateCalls).toBe(0);

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');

    expect(starts).toBe(1);
    expect(findAttempts).toBe(0);
    expect(finalizerCalls).toBe(0);
    expect(removeSessionImmediateCalls).toBe(0);

    findClaudeExecutableImpl = () => {
      findAttempts += 1;
      return '/repaired/claude';
    };
    Date.now = () => realDateNow() + CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS + 1;

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');

    expect(findAttempts).toBe(1);
    expect(starts).toBe(2);
    expect(getDependencyStatus('claude_cli')).toBeNull();
    expect(session.generatorPromise).not.toBeNull();

    repairedRunResolve?.();
    await session.generatorPromise;

    expect(finalizerCalls).toBe(1);
    expect(removeSessionImmediateCalls).toBe(1);
  });

  it('books an unusable observer directory as its own dependency and rechecks the directory, not the CLI', async () => {
    const session = makeSession();
    let starts = 0;
    let findAttempts = 0;
    let repairedRunResolve: (() => void) | null = null;
    findClaudeExecutableImpl = () => {
      findAttempts += 1;
      return '/mock/claude';
    };
    const sessionManager = {
      getSession: () => session,
      clearTransportResume: () => {},
      getMessageBuffer: () => ({ getPendingCount: () => 1, peekTypes: () => [] }),
      removeSessionImmediate: () => {},
    };
    const claudeProvider = {
      startSession: async () => {
        starts += 1;
        try {
          ensureObserverSessionsDir();
        } catch (error) {
          throw classifyClaudeError(error);
        }
        await new Promise<void>(resolve => {
          repairedRunResolve = resolve;
        });
      },
    };
    const routes = new SessionRoutes(
      sessionManager as any,
      {} as any,
      claudeProvider as any,
      { startSession: async () => {} } as any,
      { startSession: async () => {} } as any,
      {} as any,
      {} as any,
      { finalizeSession: async () => {} } as any,
    );

    rmSync(OBSERVER_SESSIONS_DIR, { recursive: true, force: true });
    writeFileSync(OBSERVER_SESSIONS_DIR, 'not a directory');
    try {
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;

      expect(starts).toBe(1);
      expect(session.pausedReason).toBe('setup_required');
      expect(getDependencyStatus('observer_dir')).toMatchObject({
        kind: 'setup_required',
        remediation: expect.stringContaining('data directory'),
      });
      expect(getDependencyStatus('claude_cli')).toBeNull();

      findAttempts = 0;
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      expect(starts).toBe(1);
      expect(findAttempts).toBe(0);
      expect(session.generatorPromise).toBeNull();

      rmSync(OBSERVER_SESSIONS_DIR, { force: true });
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      expect(starts).toBe(2);
      expect(getDependencyStatus('observer_dir')).toBeNull();
      expect(session.generatorPromise).not.toBeNull();

      repairedRunResolve?.();
      await session.generatorPromise;
    } finally {
      rmSync(OBSERVER_SESSIONS_DIR, { recursive: true, force: true });
      mkdirSync(OBSERVER_SESSIONS_DIR, { recursive: true });
    }
  });

  it('records Claude CLI remediation when provider startup cannot find the executable', async () => {
    findClaudeExecutableImpl = () => {
      throw new Error('Claude executable not found');
    };

    const provider = new ClaudeProvider({} as any, {} as any);

    await expect(provider.startSession(makeSession())).rejects.toThrow('Claude executable not found');
    expect(getDependencyStatus('claude_cli')).toMatchObject({
      kind: 'setup_required',
      remediation: expect.stringContaining('Claude Code CLI'),
    });
  });

  describe('an executable discovery finds but the SDK cannot launch (a .cmd shim, EINVAL)', () => {
    let dir: string;
    let shim: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'memindex-shim-'));
      shim = join(dir, 'claude.cmd');
      writeFileSync(shim, '@echo off\r\n');
      findClaudeExecutableImpl = () => shim;
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    function harness() {
      const session = makeSession();
      const state = { starts: 0, shutdowns: 0 };
      const sessionManager = {
        getSession: () => session,
        clearTransportResume: () => {},
        getMessageBuffer: () => ({ getPendingCount: () => 1, peekTypes: () => [] }),
        removeSessionImmediate: () => {},
      };
      const claudeProvider = {
        startSession: async () => {
          state.starts += 1;
          if (state.starts === 1) {
            throw new ClassifiedProviderError(`spawn ${shim} EINVAL`, {
              kind: 'setup_required',
              cause: Object.assign(new Error(`spawn ${shim} EINVAL`), { code: 'EINVAL' }),
              executablePath: shim,
            });
          }
          await new Promise<void>(() => {});
        },
      };
      const routes = new SessionRoutes(
        sessionManager as any, {} as any, claudeProvider as any,
        { startSession: async () => {} } as any, { startSession: async () => {} } as any,
        {} as any, { shutdown: async () => { state.shutdowns += 1; } } as any,
        { finalizeSession: async () => {} } as any,
      );
      return { session, state, routes };
    }

    it('keeps skipping while discovery still resolves the same, unchanged file', async () => {
      const { session, state, routes } = harness();
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
      expect(getDependencyStatus('claude_cli')).toMatchObject({ executablePath: shim });

      Date.now = () => realDateNow() + CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS + 1;
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');

      expect(state.starts).toBe(1);
      expect(getDependencyStatus('claude_cli')).toMatchObject({ executablePath: shim });
    });

    it('lets one start through once the file is repaired in place', async () => {
      const { session, state, routes } = harness();
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;

      writeFileSync(shim, '@echo off\r\nrem reinstalled over the same path\r\n');
      Date.now = () => realDateNow() + CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS + 1;
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');

      expect(state.starts).toBe(2);
      expect(getDependencyStatus('claude_cli')).toBeNull();
    });

    it('does not restart the worker for it: that self-heal is for a CLI swapped out under a running worker', async () => {
      const { session, state, routes } = harness();
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
      expect(state.shutdowns).toBe(0);
    });
  });
});
