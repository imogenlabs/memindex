import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';

import * as realHookSettings from '../../../src/shared/hook-settings.js';
import * as realOauthToken from '../../../src/shared/oauth-token.js';
import * as realProjectName from '../../../src/utils/project-name.js';
import * as realWorkerUtils from '../../../src/shared/worker-utils.js';
import * as realSaveStatus from '../../../src/shared/save-status.js';
import * as realHealthNotice from '../../../src/shared/health-notice.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { contextCacheKeys, writeContextCache, removeContextCache } from '../../../src/shared/context-cache.js';

const realHookSettingsSnapshot = { ...realHookSettings };
const realOauthTokenSnapshot = { ...realOauthToken };
const realProjectNameSnapshot = { ...realProjectName };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };
const realSaveStatusSnapshot = { ...realSaveStatus };
const realHealthNoticeSnapshot = { ...realHealthNotice };
const CODEX_RENDERED_CONTEXT = [
  '# Work state: your to-do lists and working state',
  '- [todo] finish the thing',
  '',
  '# [memindex] recent context · dev · repo-project · 2026-12-19 4:47pm EST',
  'Legend: 🎯session ●bugfix ◆feature',
  'Stats: 20 obs (5,629t read) | 345,015t work | 98% estimated savings',
  '',
  '### Dec 15, 2026',
  '202482 8:30p ○ Codex hooks are installed and enforce SDLC and sprint gates',
  '202483 " ○ MemIndex Codex hooks are enabled ⎇ feat/x',
  '### Dec 16, 2026',
  'S19421 Review the specified commit range. (Dec 16 at 1:29 PM)',
  '**Investigated**: All 15 files.',
  '',
  'Access 345k tokens of past work via get_observations([IDs]) or mem-search skill.',
].join('\n');
let saveWarning: string | null = null;
let workerContext = 'context from worker';

const calls: unknown[][] = [];
let includeAllSources = false;
let contextProjects = 'current';
let excludedProjects = '';
let projectCatalog: unknown = ['other-project', 'repo-project', 'third-project'];
let showTerminalOutput = false;
let hostingOffer = 'true';
let workerUnreachable = false;
let provider = 'claude';
let quotaFallbackProvider = '';
let staleReason: string | null = null;
let healthNotice = '';
let memoryInstructions: string | undefined = 'false';
const outageNoticeRequests: Array<string | undefined> = [];

mock.module('../../../src/shared/hook-settings.js', () => ({
  loadFromFileOnce: () => ({
    ...SettingsDefaultsManager.getAllDefaults(),
    MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: String(showTerminalOutput),
    MEMINDEX_HOSTING_OFFER: hostingOffer,
    MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: String(includeAllSources),
    MEMINDEX_CONTEXT_PROJECTS: contextProjects,
    MEMINDEX_EXCLUDED_PROJECTS: excludedProjects,
    MEMINDEX_PROVIDER: provider,
    MEMINDEX_QUOTA_FALLBACK_PROVIDER: quotaFallbackProvider,
    MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: memoryInstructions,
    MEMINDEX_ENDLESS_MODE_ENABLED: 'false',
  }),
}));

mock.module('../../../src/shared/health-notice.js', () => ({ currentHealthNotice: () => healthNotice }));
mock.module('../../../src/shared/save-status.js', () => ({
  ...realSaveStatusSnapshot,
  sessionStartSaveWarning: async () => saveWarning,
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
    if (args[0] === '/api/projects') {
      if (projectCatalog === 'reject') throw new Error('catalog unavailable');
      return { projects: projectCatalog };
    }
    return workerContext;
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
  mock.module('../../../src/shared/save-status.js', () => realSaveStatusSnapshot);
  mock.module('../../../src/shared/health-notice.js', () => realHealthNoticeSnapshot);
});

beforeEach(() => {
  workerContext = 'context from worker';
  contextProjects = 'current';
  excludedProjects = '';
  projectCatalog = ['other-project', 'repo-project', 'third-project'];
  saveWarning = null;
  provider = 'claude';
  quotaFallbackProvider = '';
  staleReason = null;
  memoryInstructions = 'false';
  hostingOffer = 'true';
});

describe('contextHandler SessionStart path', () => {
  it('fits the final context including OAuth hints and memory instructions under the delivery cap', async () => {
    workerContext = 'BODY ' + '😀'.repeat(5_000);
    staleReason = 'expired credentials';
    memoryInstructions = undefined;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({ sessionId: 'bounded-final-context', cwd: '/tmp/repo', platform: 'claude-code' });
    const text = result.hookSpecificOutput!.additionalContext!;
    expect(text.length).toBeLessThanOrEqual(10_000);
    expect(text).toContain('BODY ');
    expect(text).toContain('OAuth token is stale');
    expect(text).toContain('save_memory tool is available');
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it('expands opted-in SessionStart context with sorted non-excluded projects and keeps checkout keys last', async () => {
    contextProjects = 'all';
    excludedProjects = 'secret-*';
    projectCatalog = ['zeta', 'secret-client', 'alpha', 'repo-project', 'alpha'];
    calls.length = 0;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    await contextHandler.execute({ sessionId: 'all-projects', cwd: '/tmp/repo', platform: 'codex' });
    const url = String(calls.find(call => String(call[0]).startsWith('/api/context/inject'))?.[0]);
    expect(new URL(url, 'http://fixture').searchParams.get('projects')).toBe('alpha,zeta,parent-project,repo-project');
  });

  it('keeps checkout scope when path exclusions cannot be checked against catalog names', async () => {
    contextProjects = 'all';
    projectCatalog = ['client', 'other-project'];
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    for (const pattern of ['/work/private/**', 'C:\\work\\private\\**', 'secret-*, ~/private/**']) {
      excludedProjects = pattern;
      calls.length = 0;
      await contextHandler.execute({ sessionId: 'path-excluded-projects', cwd: '/tmp/repo', platform: 'codex' });
      const url = String(calls.find(call => String(call[0]).startsWith('/api/context/inject'))?.[0]);
      expect(new URL(url, 'http://fixture').searchParams.get('projects')).toBe('parent-project,repo-project');
    }
  });

  it('falls back to checkout context when the opted-in project catalog rejects', async () => {
    contextProjects = 'all';
    projectCatalog = 'reject';
    calls.length = 0;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    await contextHandler.execute({ sessionId: 'catalog-failure', cwd: '/tmp/repo', platform: 'codex' });
    expect(calls[0]?.[0]).toBe('/api/projects');
    expect(calls[0]?.[3]).toMatchObject({ timeoutMs: 2_000 });
    expect(String(calls[1]?.[0])).toContain('projects=parent-project%2Crepo-project');
  });

  it('uses checkout scope for a malformed catalog or a server runtime', async () => {
    const { contextHandler, resolveSessionStartProjects } = await import('../../../src/cli/handlers/context.js');
    contextProjects = 'all';
    projectCatalog = { invalid: 'catalog' };
    calls.length = 0;
    await contextHandler.execute({ sessionId: 'malformed-catalog', cwd: '/tmp/repo', platform: 'codex' });
    expect(String(calls[1]?.[0])).toContain('projects=parent-project%2Crepo-project');
    calls.length = 0;
    expect(await resolveSessionStartProjects({ MEMINDEX_CONTEXT_PROJECTS: 'all' }, ['checkout'], 'server')).toEqual(['checkout']);
    expect(calls).toEqual([]);
  });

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
        const source = sessionSource === 'startup' ? '' : `&source=${sessionSource}`;
        expect(calls.map(call => call[0])).toEqual([
          `/api/context/inject?projects=parent-project%2Crepo-project&platformSource=claude&cwd=%2Ftmp%2Frepo${source}`,
          `/api/context/inject?projects=parent-project%2Crepo-project&platformSource=claude&cwd=%2Ftmp%2Frepo${source}&colors=true`,
        ]);
      } finally {
        showTerminalOutput = false;
      }
    });
  }

  it('shows a short memory list on screen at a Codex session start, through the Codex adapter', async () => {
    calls.length = 0;
    showTerminalOutput = true;
    workerContext = CODEX_RENDERED_CONTEXT;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const { codexAdapter } = await import('../../../src/cli/adapters/codex.js');
      const input = codexAdapter.normalizeInput({
        session_id: 'codex-on-screen', hook_event_name: 'SessionStart', source: 'startup', cwd: '/tmp/repo',
      });
      const output = codexAdapter.formatOutput(await contextHandler.execute({ ...input, platform: 'codex' })) as {
        systemMessage?: string; hookSpecificOutput?: { additionalContext?: string };
      };
      // The model still gets the whole rendered context.
      expect(output.hookSpecificOutput?.additionalContext).toContain('Legend:');
      expect(output.hookSpecificOutput?.additionalContext).toContain('Stats:');
      // The screen gets the project, the newest notes and the hosting offer, nothing else.
      const screen = output.systemMessage ?? '';
      expect(screen.split('\n')[0]).toBe('MemIndex · repo-project (dev) · newest notes');
      expect(screen).toContain('Dec 16 1:29p');
      expect(screen).toContain('Codex hooks are installed');
      expect(screen).toContain('memindex.ai/pricing');
      for (const hidden of ['View Observations Live', 'worker-secret', 'Legend:', 'Stats:', 'Work state', '**Investigated**', 'Over SSH?']) {
        expect(screen).not.toContain(hidden);
      }
      expect(screen.split('\n').length).toBeLessThanOrEqual(14);
    } finally {
      showTerminalOutput = false;
    }
  });

  it('shows a cloud sync or cooldown warning on the Codex screen above the short list', async () => {
    showTerminalOutput = true;
    workerContext = CODEX_RENDERED_CONTEXT;
    healthNotice = '[memindex] Cloud sync is paused: the sync key was rejected.';
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({ platform: 'codex', sessionId: 'codex-health', cwd: '/tmp/repo', hookEventName: 'SessionStart' } as never);
      const screen = result.systemMessage ?? '';
      expect(screen.startsWith('[memindex] Cloud sync is paused')).toBe(true);
      expect(screen).toContain('MemIndex · repo-project (dev) · newest notes');
    } finally {
      showTerminalOutput = false;
      healthNotice = '';
    }
  });

  it('keeps the hosting offer on a Codex screen even when the list cannot be read', async () => {
    showTerminalOutput = true;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({ platform: 'codex', sessionId: 'codex-unreadable', cwd: '/tmp/repo', hookEventName: 'SessionStart' } as never);
      expect(result.hookSpecificOutput?.additionalContext).toContain('context from worker');
      expect(result.systemMessage ?? '').not.toContain('context from worker');
      expect(result.systemMessage ?? '').toContain('memindex.ai/pricing');
    } finally {
      showTerminalOutput = false;
    }
  });

  it('keeps the Codex memory list off screen when the setting is off', async () => {
    showTerminalOutput = false;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const { codexAdapter } = await import('../../../src/cli/adapters/codex.js');
    const input = codexAdapter.normalizeInput({
      session_id: 'codex-off-screen', hook_event_name: 'SessionStart', source: 'startup', cwd: '/tmp/repo',
    });
    const result = await contextHandler.execute({ ...input, platform: 'codex' });
    expect(result.hookSpecificOutput?.additionalContext).toContain('context from worker');
    expect(result.systemMessage ?? '').not.toContain('context from worker');
  });

  it('keeps a Codex subagent start off screen while it still gets the memory', async () => {
    showTerminalOutput = true;
    try {
      const { getEventHandler } = await import('../../../src/cli/handlers/index.js');
      const { codexAdapter } = await import('../../../src/cli/adapters/codex.js');
      const result = await getEventHandler('subagent-context').execute({
        ...codexAdapter.normalizeInput({
          session_id: 'parent-on-screen', agent_id: 'child-on-screen',
          hook_event_name: 'SubagentStart', cwd: '/tmp/repo',
        }),
        platform: 'codex',
      });
      expect(result.hookSpecificOutput?.additionalContext).toBe('context from worker');
      expect(result.systemMessage ?? '').not.toContain('context from worker');
    } finally {
      showTerminalOutput = false;
    }
  });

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

  it('shows the MemIndex hosting offer at session start', async () => {
    showTerminalOutput = true;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const { HOSTING_OFFER_LINE } = await import('../../../src/npx-cli/install/hosting-offer.js');
      const result = await contextHandler.execute({ sessionId: 's-offer', cwd: '/tmp/repo', platform: 'claude-code' });
      expect((result.systemMessage ?? '').replace(/\x1b\[[0-9;]*m/g, '')).toContain(HOSTING_OFFER_LINE);
      expect(HOSTING_OFFER_LINE).toContain('$30 a month');
      expect(HOSTING_OFFER_LINE).toContain('https://memindex.ai/pricing');
      expect(result.hookSpecificOutput?.additionalContext ?? '').not.toContain(HOSTING_OFFER_LINE);
    } finally {
      showTerminalOutput = false;
    }
  });

  it('puts the offer right under the live-view link, marked and in colour, for Claude Code', async () => {
    showTerminalOutput = true;
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const { sessionStartOfferLine } = await import('../../../src/npx-cli/install/hosting-offer.js');
      const result = await contextHandler.execute({ sessionId: 's-offer-placed', cwd: '/tmp/repo', platform: 'claude-code' });
      const lines = (result.systemMessage ?? '').split('\n');
      const viewIndex = lines.findIndex(line => line.startsWith('View Observations Live @ '));
      expect(viewIndex).toBeGreaterThan(-1);
      expect(lines[viewIndex + 1]).toBe(sessionStartOfferLine('true', true));
      expect(lines[viewIndex + 1]).toContain('\x1b[1m');
    } finally {
      showTerminalOutput = false;
    }
  });

  it('shows no offer at session start when it is switched off', async () => {
    showTerminalOutput = true;
    hostingOffer = 'false';
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({ sessionId: 's-offer-off', cwd: '/tmp/repo', platform: 'claude-code' });
      expect(result.systemMessage ?? '').not.toContain('memindex.ai/pricing');
      expect(result.systemMessage ?? '').not.toContain('\u2728');
    } finally {
      showTerminalOutput = false;
    }
  });

  it('shows no hosting offer when the offer setting is off', async () => {
    showTerminalOutput = true;
    hostingOffer = 'false';
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({ sessionId: 's-offer-off', cwd: '/tmp/repo', platform: 'claude-code' });
      expect(result.systemMessage ?? '').not.toContain('memindex.ai/pricing');
    } finally {
      showTerminalOutput = false;
    }
  });

  it('shows no hosting offer when terminal output is off', async () => {
    showTerminalOutput = false;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({ sessionId: 's-offer-quiet', cwd: '/tmp/repo', platform: 'claude-code' });
    expect(result.systemMessage ?? '').not.toContain('memindex.ai/pricing');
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

  it('shows the worker-outage notice to the user and the agent when SessionStart falls back', async () => {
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

      // The agent reads the notice too: when it says to restart, the agent restarts.
      expect(result.hookSpecificOutput?.additionalContext).toBe('memindex worker unreachable for 3 consecutive hooks');
      expect(result.systemMessage).toBe('memindex worker unreachable for 3 consecutive hooks');
      expect(outageNoticeRequests).toEqual(['session-outage']);
    } finally {
      workerUnreachable = false;
    }
  });

  it('opens the panel with a plain warning when saves are failing', async () => {
    calls.length = 0;
    showTerminalOutput = true;
    saveWarning = 'MemIndex is NOT saving your memory right now: run npx memindex doctor';
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({ sessionId: 'session-failing', cwd: '/tmp/repo', platform: 'claude-code' });
      expect(result.systemMessage?.startsWith(saveWarning)).toBe(true);
    } finally {
      showTerminalOutput = false;
    }
  });

  it('shows the warning even when the worker is unreachable and there is no outage notice', async () => {
    calls.length = 0;
    workerUnreachable = true;
    saveWarning = 'MemIndex is NOT saving your memory right now: the memory worker is not running. Run: npx memindex start';
    try {
      const { contextHandler } = await import('../../../src/cli/handlers/context.js');
      const result = await contextHandler.execute({ sessionId: 'session-down', cwd: '/tmp/repo', platform: 'claude-code' });
      expect(result.systemMessage).toContain(saveWarning);
    } finally {
      workerUnreachable = false;
    }
  });

  it('adds nothing when memory is saving', async () => {
    calls.length = 0;
    const { contextHandler } = await import('../../../src/cli/handlers/context.js');
    const result = await contextHandler.execute({ sessionId: 'session-fine', cwd: '/tmp/repo', platform: 'claude-code' });
    expect(result.systemMessage ?? '').not.toContain('NOT saving');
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
