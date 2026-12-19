import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import * as settings from '../../../src/shared/hook-settings.js';
import * as runtime from '../../../src/services/hooks/runtime-selector.js';
import * as workers from '../../../src/shared/worker-utils.js';
import * as projects from '../../../src/utils/project-name.js';
import * as status from '../../../src/shared/save-status.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { UNWAITED_HOOK_WORKER_BUDGET_MS } from '../../../src/shared/host-hook-limits.js';
import { contextHandler } from '../../../src/cli/handlers/context.js';
import {
  sessionInitHandler,
  setSessionInitDependenciesForTesting,
} from '../../../src/cli/handlers/session-init.js';

const PROMPT = 'Please refactor the parser module so it handles nested blocks.';

async function sessionInitOptions(platform: string): Promise<any> {
  const calls: any[] = [];
  setSessionInitDependenciesForTesting({
    loadFromFileOnce: () => ({
      MEMINDEX_EXCLUDED_PROJECTS: '',
      MEMINDEX_RUNTIME: 'worker',
      MEMINDEX_SEMANTIC_INJECT: 'false',
    }) as any,
    resolveRuntimeContext: () => ({ runtime: 'worker' }) as any,
    shouldTrackProject: () => true,
    getSessionInitRequestTimeoutMs: () => 12_000,
    executeWithWorkerFallback: (async (path: string, _method: string, _body: unknown, options: unknown) => {
      calls.push({ path, options });
      return { sessionDbId: 1, promptNumber: 1 };
    }) as any,
    isWorkerFallback: () => false,
  });
  try {
    await sessionInitHandler.execute({
      sessionId: `budget-${platform}`,
      cwd: '/synthetic/project',
      platform,
      prompt: PROMPT,
    } as any);
  } finally {
    setSessionInitDependenciesForTesting();
  }
  return calls.find(call => call.path === '/api/sessions/init')?.options;
}

describe('Antigravity hooks do not wait on a booting worker', () => {
  afterEach(() => setSessionInitDependenciesForTesting());

  it('session-init gets a short worker budget and reports an outage', async () => {
    const options = await sessionInitOptions('antigravity-cli');
    expect(options.reportOutage).toBe(true);
    expect(options.workerStartupTimeoutMs).toBeLessThanOrEqual(UNWAITED_HOOK_WORKER_BUDGET_MS);
    expect(options.timeoutMs).toBeLessThanOrEqual(UNWAITED_HOOK_WORKER_BUDGET_MS);
    expect(options.deadlineEpochMs - Date.now()).toBeLessThanOrEqual(UNWAITED_HOOK_WORKER_BUDGET_MS);
  });

  it('session-init keeps the full wait for a host that waits for its hooks', async () => {
    const options = await sessionInitOptions('claude-code');
    expect(options.workerStartupTimeoutMs).toBeUndefined();
    expect(options.reportOutage).toBeUndefined();
    expect(options.timeoutMs).toBeGreaterThan(UNWAITED_HOOK_WORKER_BUDGET_MS);
  });

  it('context (session start) shares one short deadline across the catalog and context calls', async () => {
    const calls: any[][] = [];
    const setting = spyOn(settings, 'loadFromFileOnce').mockReturnValue({ ...SettingsDefaultsManager.getAllDefaults(),
      MEMINDEX_CONTEXT_PROJECTS: 'all', MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE: 'true', MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false',
      MEMINDEX_BRANCH_MEMORY_ENABLED: 'false', MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: 'false', MEMINDEX_ENDLESS_MODE_ENABLED: 'false' });
    const selected = spyOn(runtime, 'resolveRuntimeContext').mockReturnValue({ runtime: 'worker' });
    const project = spyOn(projects, 'getProjectContext').mockReturnValue({ primary: 'fixture', allProjects: ['fixture'], parent: null, isWorktree: false } as any);
    const warning = spyOn(status, 'sessionStartSaveWarning').mockResolvedValue(null);
    const worker = spyOn(workers, 'executeWithWorkerFallback').mockImplementation((async (...args: any[]) => {
      calls.push(args); return args[0] === '/api/projects' ? { projects: ['fixture'] } : 'Saved context';
    }) as any);
    try {
      const before = Date.now();
      await contextHandler.execute({ platform: 'antigravity-cli', sessionId: 'budget-context', cwd: '/synthetic/project' } as any);
      const after = Date.now();
      expect(calls.length).toBeGreaterThanOrEqual(2);
      const deadline = calls[0][3].deadlineEpochMs;
      // The deadline is set once, during the run: budget after its start, never more.
      expect(deadline).toBeGreaterThanOrEqual(before + UNWAITED_HOOK_WORKER_BUDGET_MS);
      expect(deadline).toBeLessThanOrEqual(after + UNWAITED_HOOK_WORKER_BUDGET_MS);
      for (const call of calls) {
        expect(call[3].deadlineEpochMs).toBe(deadline);
        expect(call[3].workerStartupTimeoutMs).toBeLessThanOrEqual(UNWAITED_HOOK_WORKER_BUDGET_MS);
        expect(call[3].timeoutMs).toBeLessThanOrEqual(UNWAITED_HOOK_WORKER_BUDGET_MS);
      }
      expect(calls.find(call => call[0] !== '/api/projects')![3].reportOutage).toBe(true);
    } finally { worker.mockRestore(); warning.mockRestore(); project.mockRestore(); selected.mockRestore(); setting.mockRestore(); }
  });
});
