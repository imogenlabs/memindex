import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { existsSync, rmSync } from 'fs';
import { join } from 'path';

import * as realHookSettings from '../../../src/shared/hook-settings.js';
import * as realOauthToken from '../../../src/shared/oauth-token.js';
import * as realProjectName from '../../../src/utils/project-name.js';
import * as realWorkerUtils from '../../../src/shared/worker-utils.js';
import { paths } from '../../../src/shared/paths.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { RETIRED_HOSTED_NOTICE } from '../../../src/shared/retired-hosted-memory.js';
import { RETIRED_HOSTED_NOTICE_MARKER } from '../../../src/shared/retired-hosted-notice.js';
import { contextCacheKeys, writeContextCache, removeContextCache } from '../../../src/shared/context-cache.js';

/**
 * Snapshot the real namespaces EAGERLY, before the mock.module calls below.
 * `import * as x` yields a live namespace object that bun re-points when the
 * module is mocked, so spreading it later (inside afterAll) would copy the
 * stubs back in and leak them into every test file that runs after this one.
 */
const realHookSettingsSnapshot = { ...realHookSettings };
const realOauthTokenSnapshot = { ...realOauthToken };
const realProjectNameSnapshot = { ...realProjectName };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

const calls: unknown[][] = [];
let includeAllSources = false;
let showTerminalOutput = false;
let workerUnreachable = false;
let provider = 'claude';
let quotaFallbackProvider = '';
let openRouterApiKey = '';
let openRouterBaseUrl = '';
let staleReason: string | null = null;
let memoryInstructions: string | undefined = 'false';
const outageNoticeRequests: Array<string | undefined> = [];

mock.module('../../../src/shared/hook-settings.js', () => ({
  loadFromFileOnce: () => ({
    ...SettingsDefaultsManager.getAllDefaults(),
    MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: String(showTerminalOutput),
    MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: String(includeAllSources),
    MEMINDEX_PROVIDER: provider,
    MEMINDEX_QUOTA_FALLBACK_PROVIDER: quotaFallbackProvider,
    MEMINDEX_OPENROUTER_API_KEY: openRouterApiKey,
    MEMINDEX_OPENROUTER_BASE_URL: openRouterBaseUrl,
    MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: memoryInstructions,
    // Endless Mode has its own tests (tests/endless/); these pin the timeline path.
    MEMINDEX_ENDLESS_MODE_ENABLED: 'false',
  }),
}));

mock.module('../../../src/shared/oauth-token.js', () => ({ readStaleMarker: () => staleReason }));

mock.module('../../../src/utils/project-name.js', () => ({
  getProjectContext: () => ({
    primary: 'repo-project',
    parent: 'parent-project',
    isWorktree: true,
    allProjects: ['parent-project', 'repo-project'],
  }),
}));

mock.module('../../../src/shared/worker-utils.js', () => ({
  executeWithWorkerFallback: async (...args: unknown[]) => {
    calls.push(args);
    return 'context from worker';
  },
  getWorkerPort: () => 38777,
  isWorkerFallback: () => workerUnreachable,
  consumeWorkerOutageNotice: async (sessionId: string | undefined) => {
    outageNoticeRequests.push(sessionId);
    return 'memindex worker unreachable for 3 consecutive hooks';
  },
}));

afterAll(() => {
  mock.module('../../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../../src/shared/oauth-token.js', () => realOauthTokenSnapshot);
  mock.module('../../../src/utils/project-name.js', () => realProjectNameSnapshot);
  mock.module('../../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
});

beforeEach(() => {
  provider = 'claude';
  quotaFallbackProvider = '';
  openRouterApiKey = '';
  openRouterBaseUrl = '';
  // tests/preload.ts points the data dir at a temp dir, never ~/.memindex.
  rmSync(join(paths.dataDir(), RETIRED_HOSTED_NOTICE_MARKER), { force: true });
  staleReason = null;
  memoryInstructions = 'false';
});

describe('contextHandler SessionStart path', () => {
  it('renders the worker timeline for a fresh Codex subagent through the registered handler', async () => {
    const { getEventHandler } = await import('../../../src/cli/handlers/index.js');
    const { codexAdapter } = await import('../../../src/cli/adapters/codex.js');
    const result = await getEventHandler('subagent-context').execute({
      ...codexAdapter.normalizeInput({
        session_id: 'parent-session', agent_id: 'child-thread',
        hook_event_name: 'SubagentStart', cwd: '/tmp/repo',
      }),
      platform: 'codex',
    });
    expect(codexAdapter.formatOutput(result)).toMatchObject({
      hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: 'context from worker' },
    });
  });

  it('reads fresh context after compaction instead of a pre-compaction cached summary', async () => {
    const keys = contextCacheKeys(['parent-project', 'repo-project'], 'claude', false, '/tmp/repo');
    writeContextCache(keys, 'summary from before compaction', Date.now());
    calls.length = 0;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({
        sessionId: 'session-compact-fresh-summary', cwd: '/tmp/repo',
        platform: 'claude-code', sessionSource: 'compact',
      });
      expect(result.hookSpecificOutput?.additionalContext).toBe('context from worker');
      expect(calls).toHaveLength(1);
    } finally {
      removeContextCache(keys);
    }
  });

  it('steers note-taking to available plugin tools by default and still injects instructions during a worker outage', async () => {
    memoryInstructions = undefined;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const input = { sessionId: 'memory-instructions', cwd: '/tmp/repo', platform: 'codex' };
    const result = await contextHandler.execute(input);
    expect(result.hookSpecificOutput?.additionalContext).toContain('context from worker');
    expect(result.hookSpecificOutput?.additionalContext).toContain('save_memory tool is available');
    expect(result.hookSpecificOutput?.additionalContext).toContain('concise purpose-specific text');
    expect(result.hookSpecificOutput?.additionalContext).toContain('internal metadata out of model context');
    expect(result.hookSpecificOutput?.additionalContext).toContain('observation_add for the selected server project');
    expect(result.hookSpecificOutput?.additionalContext).toContain('save_memory is local-worker only');
    expect(result.hookSpecificOutput?.additionalContext).toContain('hosted read-only connector');
    workerUnreachable = true;
    try {
      const fallback = await contextHandler.execute(input);
      expect(fallback.hookSpecificOutput?.additionalContext).toContain('save_memory tool is available');
    } finally { workerUnreachable = false; }
  });
  it('skips the model and terminal timeline on Claude resume before contacting the worker', async () => {
    calls.length = 0;
    outageNoticeRequests.length = 0;
    showTerminalOutput = true;
    workerUnreachable = true;
    staleReason = 'expired keychain entry';
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({
        sessionId: 'session-resume-claude',
        cwd: '/tmp/repo',
        platform: 'claude-code',
        sessionSource: 'resume',
      });

      expect(result).toEqual({
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '' },
        exitCode: 0,
      });
      expect(calls).toEqual([]);
      expect(outageNoticeRequests).toEqual([]);
    } finally {
      showTerminalOutput = false;
      workerUnreachable = false;
    }
  });

  for (const sessionSource of ['startup', 'clear', 'compact'] as const) {
    it(`keeps model and terminal context on Claude ${sessionSource}`, async () => {
      calls.length = 0;
      showTerminalOutput = true;
      try {
        const { contextHandler } = await import('../../../src/cli/handlers/context.js');
        const result = await contextHandler.execute({
          sessionId: `session-${sessionSource}-claude`,
          cwd: '/tmp/repo',
          platform: 'claude-code',
          sessionSource,
        });

        expect(result.hookSpecificOutput?.additionalContext).toBe('context from worker');
        expect(result.systemMessage).toContain('context from worker');
        expect(calls.map(call => call[0])).toEqual([
          '/api/context/inject?projects=parent-project%2Crepo-project&platformSource=claude&cwd=%2Ftmp%2Frepo',
          '/api/context/inject?projects=parent-project%2Crepo-project&platformSource=claude&cwd=%2Ftmp%2Frepo&colors=true',
        ]);
      } finally {
        showTerminalOutput = false;
      }
    });
  }

  it('keeps context injection for Codex resume', async () => {
    calls.length = 0;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({
      sessionId: 'session-resume-codex',
      cwd: '/tmp/repo',
      platform: 'codex',
      sessionSource: 'resume',
    });

    expect(result.hookSpecificOutput?.additionalContext).toBe('context from worker');
    expect(calls).toHaveLength(1);
  });

  for (const memoryProvider of ['codex', 'openai-compatible', 'openrouter', 'gemini']) {
    it(`does not request Claude login when memory uses ${memoryProvider} with the fallback turned off`, async () => {
      provider = memoryProvider;
      quotaFallbackProvider = 'off';
      staleReason = 'expired keychain entry';
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({
        sessionId: `session-stale-${memoryProvider}`,
        cwd: '/tmp/repo',
        platform: 'codex',
      });
      expect(result.hookSpecificOutput?.additionalContext).toBe('context from worker');
    });
  }

  for (const memoryProvider of ['claude', '']) {
    it(`keeps the Claude login hint for ${memoryProvider || 'default'} memory`, async () => {
      provider = memoryProvider;
      staleReason = 'expired keychain entry';
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({
        sessionId: 'session-stale-claude',
        cwd: '/tmp/repo',
        platform: 'codex',
      });
      expect(result.hookSpecificOutput?.additionalContext).toContain('Claude Code OAuth token is stale');
      expect(result.hookSpecificOutput?.additionalContext).toContain('claude auth login');
    });
  }

  it('keeps the Claude login hint for the default (empty) fallback, the Anthropic plan', async () => {
    provider = 'gemini';
    quotaFallbackProvider = '';
    staleReason = 'expired keychain entry';
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({
      sessionId: 'session-stale-default-fallback',
      cwd: '/tmp/repo',
      platform: 'codex',
    });
    expect(result.hookSpecificOutput?.additionalContext).toContain('Claude Code OAuth token is stale');
  });

  it('keeps the Claude login hint for a configured Claude quota fallback', async () => {
    provider = 'codex';
    quotaFallbackProvider = ' claude ';
    staleReason = 'expired keychain entry';
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({
      sessionId: 'session-stale-claude-fallback',
      cwd: '/tmp/repo',
      platform: 'codex',
    });
    expect(result.hookSpecificOutput?.additionalContext).toContain('claude auth login');
  });

  it('tells a user once that their settings point at the retired hosted service', async () => {
    provider = 'openrouter';
    openRouterBaseUrl = 'https://cmem.ai/api/inference/v1';
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const input = { sessionId: 'session-retired-hosted', cwd: '/tmp/repo', platform: 'codex' };

    const first = await contextHandler.execute(input);
    expect(first.hookSpecificOutput?.additionalContext).toContain(RETIRED_HOSTED_NOTICE);
    expect(first.systemMessage).toContain(RETIRED_HOSTED_NOTICE);
    expect(existsSync(join(paths.dataDir(), RETIRED_HOSTED_NOTICE_MARKER))).toBe(true);

    const second = await contextHandler.execute(input);
    expect(second.hookSpecificOutput?.additionalContext).not.toContain(RETIRED_HOSTED_NOTICE);
    expect(second.systemMessage ?? '').not.toContain(RETIRED_HOSTED_NOTICE);
  });

  it('counts a retired-service key in the OpenRouter slot as a legacy setup too', async () => {
    provider = 'openrouter';
    openRouterApiKey = 'cm_pro_0123456789abcdef';
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({ sessionId: 's-key', cwd: '/tmp/repo', platform: 'codex' });
    expect(result.hookSpecificOutput?.additionalContext).toContain(RETIRED_HOSTED_NOTICE);
  });

  it('says nothing to someone who moved to another provider and left the old values behind', async () => {
    provider = 'gemini';
    quotaFallbackProvider = '';
    openRouterBaseUrl = 'https://cmem.ai/api/inference/v1';
    openRouterApiKey = 'cm_pro_0123456789abcdef';
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({ sessionId: 's-moved-on', cwd: '/tmp/repo', platform: 'codex' });
    expect(result.hookSpecificOutput?.additionalContext ?? '').not.toContain(RETIRED_HOSTED_NOTICE);
    expect(result.systemMessage ?? '').not.toContain(RETIRED_HOSTED_NOTICE);
    expect(existsSync(join(paths.dataDir(), RETIRED_HOSTED_NOTICE_MARKER))).toBe(false);
  });

  it('never shows the retired-service notice for a clean setup, and forgets it once clean', async () => {
    const { markRetiredHostedNoticeShown } = await import('../../../src/shared/retired-hosted-notice.js');
    markRetiredHostedNoticeShown();
    provider = 'openrouter';
    openRouterBaseUrl = 'https://openrouter.ai/api/v1';
    openRouterApiKey = 'sk-or-v1-own-key';
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({ sessionId: 's-clean', cwd: '/tmp/repo', platform: 'codex' });
    expect(result.hookSpecificOutput?.additionalContext).not.toContain(RETIRED_HOSTED_NOTICE);
    expect(result.systemMessage ?? '').not.toContain(RETIRED_HOSTED_NOTICE);
    expect(existsSync(join(paths.dataDir(), RETIRED_HOSTED_NOTICE_MARKER))).toBe(false);
  });

  it('never advertises a trial or a hosted plan at session start', async () => {
    showTerminalOutput = true;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({ sessionId: 's-promo', cwd: '/tmp/repo', platform: 'claude-code' });
      const shown = `${result.systemMessage ?? ''}\n${result.hookSpecificOutput?.additionalContext ?? ''}`;
      expect(shown).not.toMatch(/trial|cmem\.ai|day[s]? left/i);
    } finally {
      showTerminalOutput = false;
    }
  });

  it('injects Codex context with one bounded worker startup and request', async () => {
    calls.length = 0;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');

    const result = await contextHandler.execute({
      sessionId: 'session-context',
      cwd: '/tmp/repo',
      platform: 'codex',
    });

    expect(result.hookSpecificOutput?.additionalContext).toBe('context from worker');
    expect(calls).toEqual([[
      '/api/context/inject?projects=parent-project%2Crepo-project&platformSource=codex&cwd=%2Ftmp%2Frepo',
      'GET',
      undefined,
      { workerStartupTimeoutMs: 15_000, timeoutMs: 2_000 },
    ]]);
  });

  it('keeps the existing worker lifecycle behavior for Claude', async () => {
    calls.length = 0;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');

    await contextHandler.execute({
      sessionId: 'session-context-claude',
      cwd: '/tmp/repo',
      platform: 'claude-code',
    });

    expect(calls).toEqual([[
      '/api/context/inject?projects=parent-project%2Crepo-project&platformSource=claude&cwd=%2Ftmp%2Frepo',
      'GET',
      undefined,
      undefined,
    ]]);
  });

  it('includes every source in both Claude startup renders when opted in', async () => {
    calls.length = 0;
    includeAllSources = true;
    showTerminalOutput = true;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({
        sessionId: 'session-all-sources',
        cwd: '/tmp/repo',
        platform: 'claude-code',
      });

      expect(result.hookSpecificOutput?.additionalContext).toBe('context from worker');
      expect(result.systemMessage).toContain('context from worker');
      expect(calls.map(call => call[0])).toEqual([
        '/api/context/inject?projects=parent-project%2Crepo-project&cwd=%2Ftmp%2Frepo',
        '/api/context/inject?projects=parent-project%2Crepo-project&cwd=%2Ftmp%2Frepo&colors=true',
      ]);
    } finally {
      includeAllSources = false;
      showTerminalOutput = false;
    }
  });

  it('shows the worker-outage notice as systemMessage when SessionStart falls back', async () => {
    calls.length = 0;
    outageNoticeRequests.length = 0;
    workerUnreachable = true;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({
        sessionId: 'session-outage',
        cwd: '/tmp/repo',
        platform: 'claude-code',
      });

      expect(result.hookSpecificOutput?.additionalContext).toBe('');
      expect(result.systemMessage).toBe('memindex worker unreachable for 3 consecutive hooks');
      expect(outageNoticeRequests).toEqual(['session-outage']);
    } finally {
      workerUnreachable = false;
    }
  });

  it('includes every source in Codex startup context when opted in', async () => {
    calls.length = 0;
    includeAllSources = true;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      await contextHandler.execute({
        sessionId: 'session-all-sources-codex',
        cwd: '/tmp/repo',
        platform: 'codex',
      });

      expect(calls.map(call => call[0])).toEqual([
        '/api/context/inject?projects=parent-project%2Crepo-project&cwd=%2Ftmp%2Frepo',
      ]);
    } finally {
      includeAllSources = false;
    }
  });
});
