import { expect, test, spyOn } from 'bun:test';
import * as settings from '../../../src/shared/hook-settings.js';
import * as runtime from '../../../src/services/hooks/runtime-selector.js';
import * as workers from '../../../src/shared/worker-utils.js';
import * as projects from '../../../src/utils/project-name.js';
import * as status from '../../../src/shared/save-status.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { ServerClientError } from '../../../src/services/hooks/server-client.js';
import { countHeldForServer, serverOutboxFor } from '../../../src/services/hooks/server-outbox.js';
import { observationHandler } from '../../../src/cli/handlers/observation.js';
import { summarizeHandler } from '../../../src/cli/handlers/summarize.js';
import { contextHandler } from '../../../src/cli/handlers/context.js';

for (const event of ['observation', 'summarize']) test(`Gemini ${event} leaves time to hold a slow hosted capture and shares the deadline across requests`, async () => {
  let now = 1000;
  const time = spyOn(Date, 'now').mockImplementation(() => now);
  const calls: Array<{ timeoutMs?: number } | undefined> = [];
  const destination = { serverBaseUrl: 'http://deadline-fixture.invalid/' + event, projectId: 'fixture-' + event };
  const setting = spyOn(settings, 'loadFromFileOnce').mockReturnValue({ ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_SKIP_TOOLS: '' });
  const selected = spyOn(runtime, 'resolveRuntimeContext').mockReturnValue({ runtime: 'server', ...destination, client: {
    startSession: async (_: unknown, options: any) => { calls.push(options); now += 100; return { session: { id: 'started' } }; },
    recordEvent: async (_: unknown, options: any) => { calls.push(options); throw new ServerClientError('timeout', 'fixture timeout'); },
  } } as any);
  const before = countHeldForServer(serverOutboxFor(destination));
  try {
    const input = { platform: 'gemini', sessionId: 'deadline-' + event, cwd: '/synthetic/project', toolName: 'Read', toolInput: {}, toolResponse: 'ok', lastAssistantMessage: 'Finished', hookDeadlineEpochMs: 1250 };
    await (event === 'observation' ? observationHandler : summarizeHandler).execute(input);
    expect(countHeldForServer(serverOutboxFor(destination))).toBe(before + 1);
    expect(calls[0]?.timeoutMs).toBe(250);
    if (event === 'summarize') expect(calls[1]?.timeoutMs).toBe(150);
  } finally { selected.mockRestore(); setting.mockRestore(); time.mockRestore(); }
});

test('Gemini local context shares a deadline between readiness, project catalog and context requests', async () => {
  const deadline = Date.now() + 250;
  const calls: any[][] = [];
  const setting = spyOn(settings, 'loadFromFileOnce').mockReturnValue({ ...SettingsDefaultsManager.getAllDefaults(),
    MEMINDEX_CONTEXT_PROJECTS: 'all', MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE: 'true', MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false',
    MEMINDEX_BRANCH_MEMORY_ENABLED: 'false', MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: 'false', MEMINDEX_ENDLESS_MODE_ENABLED: 'false' });
  const selected = spyOn(runtime, 'resolveRuntimeContext').mockReturnValue({ runtime: 'worker' });
  const project = spyOn(projects, 'getProjectContext').mockReturnValue({ primary: 'fixture', allProjects: ['fixture'], parent: null, isWorktree: false } as any);
  const warning = spyOn(status, 'sessionStartSaveWarning').mockResolvedValue(null);
  const worker = spyOn(workers, 'executeWithWorkerFallback').mockImplementation(async (...args: any[]) => {
    calls.push(args); return args[0] === '/api/projects' ? { projects: ['fixture'] } : 'Saved context';
  });
  try {
    const result = await contextHandler.execute({ platform: 'gemini', sessionId: 'deadline-context', cwd: '/synthetic/project', hookDeadlineEpochMs: deadline } as any);
    expect(result.hookSpecificOutput?.additionalContext).toContain('Saved context');
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call[3]?.deadlineEpochMs).toBe(deadline);
      expect(call[3]?.timeoutMs).toBeLessThanOrEqual(250);
      expect(call[3]?.workerStartupTimeoutMs).toBeLessThanOrEqual(250);
    }
  } finally { worker.mockRestore(); warning.mockRestore(); project.mockRestore(); selected.mockRestore(); setting.mockRestore(); }
});
