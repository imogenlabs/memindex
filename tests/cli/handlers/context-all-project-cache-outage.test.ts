import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

// A separate process keeps the hook mocks and stored catalog out of other suites.
const fixture = String.raw`
  import { mock } from 'bun:test';
  import { mkdirSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { SettingsDefaultsManager } from './src/shared/SettingsDefaultsManager.ts';
  import * as workerUtils from './src/shared/worker-utils.ts';
  import * as saveStatus from './src/shared/save-status.ts';
  import { contextCacheDir, contextCacheKeys, writeContextCache } from './src/shared/context-cache.ts';

  const mode = process.env.CATALOG_CACHE_MODE;
  const checkout = ['cache-parent', 'cache-repo'];
  const all = ['cache-other', ...checkout];
  const calls = [];
  let catalogAvailable = mode === 'online-offline';
  const settings = {
    ...SettingsDefaultsManager.getAllDefaults(),
    MEMINDEX_CONTEXT_PROJECTS: 'all',
    MEMINDEX_EXCLUDED_PROJECTS: mode === 'excluded' ? 'secret-*' : '',
    MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false',
    MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE: String(mode === 'last-message'),
    MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: 'false',
    MEMINDEX_ENDLESS_MODE_ENABLED: 'false',
    MEMINDEX_BRANCH_MEMORY_ENABLED: 'false',
    MEMINDEX_PROVIDER: 'codex',
    MEMINDEX_QUOTA_FALLBACK_PROVIDER: 'off',
    MEMINDEX_RUNTIME: 'worker',
    MEMINDEX_HOSTING_OFFER: 'false',
  };
  mock.module('./src/shared/hook-settings.ts', () => ({ loadFromFileOnce: () => settings }));
  mock.module('./src/utils/project-name.ts', () => ({
    getProjectContext: () => ({ primary: checkout[1], parent: checkout[0], isWorktree: true, allProjects: checkout }),
  }));
  mock.module('./src/shared/save-status.ts', () => ({ ...saveStatus, sessionStartSaveWarning: async () => null }));
  mock.module('./src/shared/worker-utils.ts', () => ({
    ...workerUtils,
    executeWithWorkerFallback: async (url) => {
      calls.push(url);
      if (url.startsWith('/api/projects')) {
        if (!catalogAvailable) throw new Error('owned catalog outage');
        return { projects: ['cache-other'] };
      }
      return { continue: true, reason: 'worker_unreachable', [Symbol.for('memindex/worker-fallback')]: true };
    },
    consumeWorkerOutageNotice: async () => null,
  }));
  mkdirSync(contextCacheDir(), { recursive: true });
  if (mode !== 'online-offline') {
    writeFileSync(join(contextCacheDir(), 'project-catalog.json'), JSON.stringify(all));
  }
  writeContextCache(contextCacheKeys(all, 'claude', false), 'ALL PROJECT MEMORY', Date.now());
  const cwd = join(process.env.MEMINDEX_DATA_DIR, 'repository');
  mkdirSync(cwd, { recursive: true });
  const { contextHandler } = await import('./src/cli/handlers/context.ts');
  const execute = (sessionId) => contextHandler.execute({ sessionId, cwd, platform: 'claude-code', ...(mode === 'compact' ? { sessionSource: 'compact' } : {}) });
  const online = mode === 'online-offline' ? await execute('online') : null;
  catalogAvailable = false;
  calls.length = 0;
  const result = await execute('offline');
  console.log(JSON.stringify({ online, result, calls }));
`;

function run(mode: string): { online: any; result: any; calls: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'memindex-all-project-cache-'));
  try {
    for (const name of ['data', 'home', 'tmp']) mkdirSync(join(root, name));
    const child = Bun.spawnSync([process.execPath, '-e', fixture], {
      cwd: join(import.meta.dir, '../../..'),
      env: {
        ...process.env,
        HOME: join(root, 'home'),
        TMPDIR: join(root, 'tmp'),
        MEMINDEX_DATA_DIR: join(root, 'data'),
        CLAUDE_CONFIG_DIR: join(root, 'config'),
        MEMINDEX_INTERNAL: '0',
        MEMINDEX_WORKER_AUTOSTART: 'false',
        CATALOG_CACHE_MODE: mode,
      },
      stdout: 'pipe', stderr: 'pipe', timeout: 15_000,
    });
    expect(child.exitCode, new TextDecoder().decode(child.stderr)).toBe(0);
    return JSON.parse(new TextDecoder().decode(child.stdout).trim().split('\n').at(-1)!);
  } finally {
    removeTree(root, tmpdir());
  }
}

describe('all-project cached context during catalog outages', () => {
  it('serves a stored all-project variant without asking the unavailable worker', () => {
    const { result, calls } = run('seeded');
    expect(result.hookSpecificOutput.additionalContext).toBe('ALL PROJECT MEMORY');
    expect(calls).toEqual([]);
  });

  it('remembers the online catalog so the same block remains readable offline', () => {
    const { online, result, calls } = run('online-offline');
    expect(online.hookSpecificOutput.additionalContext).toBe('ALL PROJECT MEMORY');
    expect(result.hookSpecificOutput.additionalContext).toBe('ALL PROJECT MEMORY');
    expect(calls).toEqual([]);
  });

  it('never trusts the stored all-project catalog when exclusions are configured', () => {
    const { result, calls } = run('excluded');
    expect(result.hookSpecificOutput.additionalContext).not.toContain('ALL PROJECT MEMORY');
    expect(calls.some(url => url.startsWith('/api/projects'))).toBe(true);
  });

  for (const mode of ['last-message', 'compact']) {
    it(`keeps the live request first for ${mode} context`, () => {
      const { calls } = run(mode);
      expect(calls.some(url => url.startsWith('/api/context/inject'))).toBe(true);
    });
  }
});
