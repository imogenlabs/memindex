import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { ContextCacheService } from '../../../../src/services/worker/ContextCacheService.js';
import { emitWorktreeAdoptionInvalidation } from '../../../../src/services/infrastructure/WorktreeAdoption.js';

import { describe, it, expect, mock, beforeEach, afterEach, afterAll, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import type { Request, Response } from 'express';
import { logger } from '../../../../src/utils/logger.js';
import * as realContextGenerator from '../../../../src/services/context-generator.js';
import * as realPaths from '../../../../src/shared/paths.js';

const realContextGeneratorSnapshot = { ...realContextGenerator };
const realPathsSnapshot = { ...realPaths };

const generateContextStub = mock(async () => ({ text: 'CONTEXT_FROM_GENERATOR', stats: null }));
mock.module('../../../../src/services/context-generator.js', () => ({
  generateContext: mock(async () => 'CONTEXT_FROM_GENERATOR'),
  generateContextWithStats: generateContextStub,
}));
mock.module('../../../../src/shared/paths.js', () => ({
  ...realPathsSnapshot,
  paths: realPaths.paths,
}));

import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import {
  OBSERVER_HEALTH_FILENAME,
  OBSERVER_UNHEALTHY_FAILURE_THRESHOLD,
} from '../../../../src/shared/observer-health.js';
import { resolveConfigDirProfileKey } from '../../../../src/shared/EnvManager.js';
import { getProjectContext } from '../../../../src/utils/project-name.js';
import { buildWorkStateContextSection } from '../../../../src/services/context/sections/WorkStateRenderer.js';

const observerHealthPath = join(realPaths.paths.dataDir(), OBSERVER_HEALTH_FILENAME);

let loggerSpies: ReturnType<typeof spyOn>[] = [];

const EMPTY_WORK_STATE_SECTION = buildWorkStateContextSection([], 0);
const workStateEntriesStub = mock((): any[] => []);

interface MockRes {
  setHeader: ReturnType<typeof mock>;
  send: ReturnType<typeof mock>;
  status: ReturnType<typeof mock>;
  json: ReturnType<typeof mock>;
  headersSent: boolean;
}

function createMockRes(): MockRes {
  const res: MockRes = {
    setHeader: mock(() => {}),
    send: mock(() => {}),
    status: mock(() => res as any),
    json: mock(() => {}),
    headersSent: false,
  };
  return res;
}

function captureContextInjectHandler(routes: SearchRoutes): (req: Request, res: Response) => void {
  let captured: ((req: Request, res: Response) => void) | undefined;
  const mockApp: any = {
    get: mock((path: string, handler: (req: Request, res: Response) => void) => {
      if (path === '/api/context/inject') {
        captured = handler;
      }
    }),
    post: mock(() => {}),
    delete: mock(() => {}),
    use: mock(() => {}),
  };
  routes.setupRoutes(mockApp);
  if (!captured) throw new Error('Failed to capture /api/context/inject handler');
  return captured;
}

describe('SearchRoutes Welcome Hint', () => {
  let presenceQueryStub: ReturnType<typeof mock>;
  let prepareStub: ReturnType<typeof mock>;
  let mockSessionStore: any;
  let mockSearchManager: any;

  const withContextMemory = (present: boolean) => {
    presenceQueryStub = mock(() => (present ? { 1: 1 } : null));
    prepareStub = mock(() => ({ all: () => [], get: presenceQueryStub, finalize: () => {} }));
    mockSessionStore = {
      ...mockSessionStore,
      db: {
        transaction: (run: () => unknown) => run,
        prepare: prepareStub,
      },
    };
    mockSearchManager = { getSessionStore: () => mockSessionStore };
  };

  beforeEach(() => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    ];

    mockSessionStore = {
      getWorkStateEntries: workStateEntriesStub,
      getProjectReadKeys: (projects: string[]) => projects,
    };
    withContextMemory(false);

    generateContextStub.mockClear();
    workStateEntriesStub.mockClear();
    workStateEntriesStub.mockImplementation(() => []);
    delete process.env.MEMINDEX_WELCOME_HINT_ENABLED;
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    delete process.env.MEMINDEX_WELCOME_HINT_ENABLED;
    delete process.env.MEMINDEX_WORK_STATE_ENABLED;
    delete process.env.MEMINDEX_WORKER_PORT;
    if (existsSync(observerHealthPath)) rmSync(observerHealthPath, { force: true });
  });

  afterAll(() => {
    mock.module('../../../../src/services/context-generator.js', () => realContextGeneratorSnapshot);
    mock.module('../../../../src/shared/paths.js', () => realPathsSnapshot);
  });

  it('returns the welcome hint when project has zero observations', async () => {
    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(res.send).toHaveBeenCalledTimes(1);
    const body = (res.send as any).mock.calls[0][0] as string;
    expect(body).toContain('# memindex status');
    expect(body).toContain('/how-it-works');
    expect(body).toContain('http://localhost:');
    expect(body).toContain('Memory injection starts on your second session in a project.');
    expect(body).toContain('disappears once the first observation or session summary lands');
    expect(body).not.toContain('Welcome');
    expect(body).not.toMatch(/trial|\{pro_trial_line\}/i);
    expect(generateContextStub).not.toHaveBeenCalled();
  });

  it('appends the observer-health warning to the welcome hint when the observer is failing', async () => {
    mkdirSync(realPaths.paths.dataDir(), { recursive: true });
    writeFileSync(observerHealthPath, JSON.stringify({
      consecutiveFailures: OBSERVER_UNHEALTHY_FAILURE_THRESHOLD,
      failingSinceAt: 1_754_700_000_000,
      lastErrorAt: 1_754_700_100_000,
      lastErrorMessage: "You've used your $30 monthly allowance.",
      lastErrorProvider: 'openrouter',
      lastSuccessAt: null,
      lastErrorCode: 'allowance_exhausted',
      lastErrorAction: 'It resets on the 1st. Upgrade or add credits to keep going now.',
      lastErrorUrl: 'https://openrouter.ai/settings/credits',
    }));

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(res.send).toHaveBeenCalledTimes(1);
    const body = (res.send as any).mock.calls[0][0] as string;
    expect(body).toContain("memindex can't save memories right now");
    expect(body).toContain('What to do: It resets on the 1st. Upgrade or add credits to keep going now.');
    expect(body).toContain('# memindex status');
    expect(body).toContain('disappears once the first observation or session summary lands');
    expect(body.indexOf('# memindex status')).toBeLessThan(body.indexOf('What to do:'));
    expect(generateContextStub).not.toHaveBeenCalled();
  });

  it('appends the quota-cooldown pause notice to the welcome hint when the breaker is armed', async () => {
    mkdirSync(realPaths.paths.dataDir(), { recursive: true });
    writeFileSync(observerHealthPath, JSON.stringify({
      consecutiveFailures: 0,
      failingSinceAt: null,
      lastErrorAt: null,
      lastErrorMessage: null,
      lastErrorProvider: null,
      lastSuccessAt: Date.now(),
      quotaCooldown: {
        active: true,
        provider: 'claude',
        profile: resolveConfigDirProfileKey(),
        armedAt: Date.now() - 60_000,
        until: Date.now() + 20 * 60_000,
        window: 'five_hour',
        message: 'Weekly limit reached',
      },
    }));

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(res.send).toHaveBeenCalledTimes(1);
    const body = (res.send as any).mock.calls[0][0] as string;
    expect(body).toContain('paused while a provider quota cooldown is active');
    expect(body).toContain('This is not a failure');
    expect(body).toContain('# memindex status');
    expect(body).not.toContain("can't save memories");
    expect(body.indexOf('# memindex status')).toBeLessThan(body.indexOf('quota cooldown'));
    expect(generateContextStub).not.toHaveBeenCalled();
  });

  it('skips the welcome hint when at least one observation exists', async () => {
    withContextMemory(true);

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/active-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(generateContextStub).toHaveBeenCalledTimes(1);
    expect(res.send).toHaveBeenCalledWith(`${EMPTY_WORK_STATE_SECTION}\n\nCONTEXT_FROM_GENERATOR`);
  });

  it('skips the welcome hint when MEMINDEX_WELCOME_HINT_ENABLED=false', async () => {
    process.env.MEMINDEX_WELCOME_HINT_ENABLED = 'false';

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(generateContextStub).toHaveBeenCalledTimes(1);
    expect(res.send).toHaveBeenCalledWith(`${EMPTY_WORK_STATE_SECTION}\n\nCONTEXT_FROM_GENERATOR`);
  });

  it('trims hand-typed spacing in a comma-separated project list', async () => {
    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/parent, /path/worktree' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(res.send).toHaveBeenCalledTimes(1);
    expect(presenceQueryStub).toHaveBeenCalledWith(
      '/path/parent',
      '/path/worktree',
      null,
    );
  });

  it('keeps exact keys when the project list repeats the query key', async () => {
    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: ['/path/parent', ' /path/worktree'] } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(res.send).toHaveBeenCalledTimes(1);
    expect(presenceQueryStub).toHaveBeenCalledWith(
      '/path/parent',
      ' /path/worktree',
      null,
    );
  });

  it('threads normalized platformSource into the presence check and context generation', async () => {
    withContextMemory(true);

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = {
      query: { projects: '/path/parent,/path/worktree', platform_source: 'Cursor' },
      body: { platformSource: 'codex' },
      get: (name: string) => name.toLowerCase() === 'x-platform-source' ? 'claude' : undefined,
    } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(presenceQueryStub).toHaveBeenCalledWith(
      '/path/parent',
      '/path/worktree',
      'cursor',
    );
    expect(generateContextStub).toHaveBeenCalledWith(
      expect.objectContaining({
        projects: ['/path/parent', '/path/worktree'],
        platformSource: 'cursor',
      }),
      false,
      expect.objectContaining({ execution: 'inline' }),
    );
  });

  it('does not leak positive memory state across route instances', async () => {
    withContextMemory(true);

    const activeRoutes = new SearchRoutes(mockSearchManager);
    const activeHandler = captureContextInjectHandler(activeRoutes);
    const activeRes = createMockRes();
    const activeReq = { query: { projects: '/path/to/project' } } as unknown as Request;

    activeHandler(activeReq, activeRes as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));
    expect(generateContextStub).toHaveBeenCalledTimes(1);

    generateContextStub.mockClear();
    withContextMemory(false);

    const emptyRoutes = new SearchRoutes(mockSearchManager);
    const emptyHandler = captureContextInjectHandler(emptyRoutes);
    const emptyRes = createMockRes();
    const emptyReq = { query: { projects: '/path/to/project' } } as unknown as Request;

    emptyHandler(emptyReq, emptyRes as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    const body = (emptyRes.send as any).mock.calls[0][0] as string;
    expect(body).toContain('# memindex status');
    expect(generateContextStub).not.toHaveBeenCalled();
  });

  for (const count of [1, 2]) {
  it(`rechecks whether memory remains after deleting one of ${count} observations in the same worker`, async () => {
    const db = new Database(':memory:');
    const store = new SessionStore(db);
    db.prepare(`INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch)
      VALUES ('hint-delete-content', 'hint-delete-session', 'hint-delete-project', '2026-10-12T00:00:00Z', 1)`).run();
    db.prepare(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES ('hint-delete-session', 'hint-delete-project', 'discovery', 'one memory', '2026-10-12T00:00:00Z', 1)`).run();
    if (count === 2) db.prepare(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES ('hint-delete-session', 'hint-delete-project', 'discovery', 'other memory', '2026-10-12T00:00:01Z', 2)`).run();
    const previousDataDir = process.env.MEMINDEX_DATA_DIR;
    const fixtureDir = mkdtempSync(join(tmpdir(), 'welcome-delete-context-'));
    process.env.MEMINDEX_DATA_DIR = fixtureDir;
    const cache = new ContextCacheService({
      debounceMs: 60_000,
      expandProjectReadKeys: projects => projects,
      renderVariant: async () => ({ body: '', cacheable: false }),
    });
    cache.start();
    try {
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => store } as any, cache));
      const request = { query: { projects: 'hint-delete-project' } } as unknown as Request;
      const first = createMockRes();
      handler(request, first as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));
      expect(generateContextStub).toHaveBeenCalledTimes(1);
      expect((first.send as any).mock.calls[0][0]).toContain('CONTEXT_FROM_GENERATOR');

      let remove: ((req: Request, res: Response) => void) | undefined;
      const dataRoutes = new DataRoutes({} as any,
        { getSessionStore: () => store, getCloudSync: () => null, getChromaSync: () => null } as any,
        {} as any, { broadcast: () => {} } as any, {} as any, Date.now());
      dataRoutes.setupRoutes({ get: () => {}, post: () => {}, delete: (path: string, fn: typeof remove) => {
        if (path === '/api/observation/:id') remove = fn;
      }} as any);
      const deleted = createMockRes();
      remove!({ params: { id: '1' } } as unknown as Request, deleted as unknown as Response);
      expect(deleted.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
      expect((db.prepare('SELECT COUNT(*) AS count FROM observations').get() as {count: number}).count).toBe(count - 1);
      expect(cache.removalGenerationNow()).toBe(1);
      generateContextStub.mockClear();
      const empty = createMockRes();
      handler(request, empty as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));
      if (count === 1) {
        expect((empty.send as any).mock.calls[0][0]).toContain('This project has no memory yet.');
        expect(generateContextStub).not.toHaveBeenCalled();
      } else {
        expect((empty.send as any).mock.calls[0][0]).toContain('CONTEXT_FROM_GENERATOR');
        expect(generateContextStub).toHaveBeenCalledTimes(1);
      }
    } finally {
      cache.stop();
      db.close();
      if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
      else process.env.MEMINDEX_DATA_DIR = previousDataDir;
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
  }

  it('keeps the welcome hint when only a global summary exists, while honoring project summaries', async () => {
    const db = new Database(':memory:');
    const store = new SessionStore(db);
    try {
      db.prepare(`INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch)
        VALUES ('global-sum-content', 'global-sum-session', 'global', '2026-10-12T00:00:00Z', 1)`).run();
      db.prepare(`INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
        VALUES ('global-sum-session', 'global', 'Global summary only', '2026-10-12T00:00:00Z', 1)`).run();

      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => store } as any));
      const emptyRes = createMockRes();
      handler({ query: { projects: 'empty-project' } } as unknown as Request, emptyRes as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect((emptyRes.send as any).mock.calls[0][0]).toContain('# memindex status');
      expect(generateContextStub).not.toHaveBeenCalled();

      // Project-scoped summary-only presence is still preserved.
      db.prepare(`INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch)
        VALUES ('proj-sum-content', 'proj-sum-session', 'summary-only-project', '2026-10-12T00:00:01Z', 2)`).run();
      db.prepare(`INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
        VALUES ('proj-sum-session', 'summary-only-project', 'Project summary only', '2026-10-12T00:00:01Z', 2)`).run();

      const projRes = createMockRes();
      handler({ query: { projects: 'summary-only-project' } } as unknown as Request, projRes as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect((projRes.send as any).mock.calls[0][0]).toContain('CONTEXT_FROM_GENERATOR');
      expect(generateContextStub).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  it('invalidates cached summary-only presence when worktree adoption rekeys memory', async () => {
    const db = new Database(':memory:');
    const store = new SessionStore(db);
    db.prepare(`INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch)
      VALUES ('rekey-content', 'rekey-session', 'main', '2026-10-12T00:00:00Z', 1)`).run();
    db.prepare(`INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
      VALUES ('rekey-session', 'main', 'Legacy main summary', '2026-10-12T00:00:00Z', 1)`).run();

    const previousDataDir = process.env.MEMINDEX_DATA_DIR;
    const fixtureDir = mkdtempSync(join(tmpdir(), 'welcome-rekey-context-'));
    process.env.MEMINDEX_DATA_DIR = fixtureDir;
    const cache = new ContextCacheService({
      debounceMs: 60_000,
      expandProjectReadKeys: projects => projects,
      renderVariant: async () => ({ body: '', cacheable: false }),
    });
    cache.start();
    try {
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => store } as any, cache));
      const request = { query: { projects: 'main' } } as unknown as Request;

      // Prime the positive cache for legacy 'main' via the summary-only branch.
      const first = createMockRes();
      handler(request, first as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));
      expect(generateContextStub).toHaveBeenCalledTimes(1);
      expect((first.send as any).mock.calls[0][0]).toContain('CONTEXT_FROM_GENERATOR');

      // Simulate a rekey-only background worktree adoption moving the summary to 'repo/main'.
      db.prepare(`UPDATE sdk_sessions SET project = 'repo/main' WHERE project = 'main'`).run();
      db.prepare(`UPDATE session_summaries SET project = 'repo/main' WHERE project = 'main'`).run();
      expect(emitWorktreeAdoptionInvalidation({
        adoptedObservations: 0,
        adoptedSummaries: 0,
        rekeyedSessions: 1,
        rekeyedObservations: 0,
        rekeyedSummaries: 1,
        chromaUpdates: 0,
      })).toBe(true);
      expect(cache.removalGenerationNow()).toBe(1);

      generateContextStub.mockClear();
      const afterRekey = createMockRes();
      handler(request, afterRekey as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));
      expect((afterRekey.send as any).mock.calls[0][0]).toContain('This project has no memory yet.');
      expect(generateContextStub).not.toHaveBeenCalled();
    } finally {
      cache.stop();
      db.close();
      if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
      else process.env.MEMINDEX_DATA_DIR = previousDataDir;
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  it('uses the request-local worker port env override in the welcome hint URL', async () => {
    process.env.MEMINDEX_WORKER_PORT = '43210';

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    const body = (res.send as any).mock.calls[0][0] as string;
    expect(body).toContain('http://localhost:43210');
  });

  describe('work state', () => {
    const releaseEntries = () => [
      { id: 1, project: '/path/parent', list_name: 'release', fields: { version: '13.25.3', status: 'active' }, created_at_epoch: Date.now() },
      { id: 2, project: '/path/worktree', list_name: 'release', fields: { task: 'publish', status: 'todo' }, created_at_epoch: Date.now() },
    ];

    it('leads the context with what is still open and takes its length off the memory budget', async () => {
      withContextMemory(true);
      workStateEntriesStub.mockImplementation(() => releaseEntries().map(entry => ({
        ...entry, scope_project: '/path/worktree',
      })));
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => mockSessionStore } as any));
      const res = createMockRes();

      handler({ query: { projects: '/path/parent,/path/worktree' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(workStateEntriesStub).toHaveBeenCalledWith(['/path/parent', '/path/worktree']);
      const body = (res.send as any).mock.calls[0][0] as string;
      expect(body).toStartWith('# Work state: your to-do lists and working state');
      expect(body).toContain('\n\nStill open:\n- release: version=13.25.3, status=active, updated 1 minute ago\n  - [todo] publish, updated 1 minute ago');
      expect(body).toEndWith('\n\nCONTEXT_FROM_GENERATOR');
      const renderedEntries = (workStateEntriesStub.mock.results[0] as { value: any[] }).value;
      const placeholderSectionLength = buildWorkStateContextSection(renderedEntries, 'placeholders').length;
      const filledSectionLength = body.length - '\n\nCONTEXT_FROM_GENERATOR'.length;
      expect(placeholderSectionLength).toBeGreaterThanOrEqual(filledSectionLength);
      expect(generateContextStub).toHaveBeenCalledWith(expect.objectContaining({ reserveChars: placeholderSectionLength + 2 }), false, expect.objectContaining({ execution: 'inline' }));
    });

    it('leads the welcome hint with what is still open', async () => {
      workStateEntriesStub.mockImplementation(releaseEntries);
      const handler = captureContextInjectHandler(new SearchRoutes(mockSearchManager));
      const res = createMockRes();

      handler({ query: { projects: '/path/to/empty-project' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      const body = (res.send as any).mock.calls[0][0] as string;
      expect(body).toStartWith('# Work state: your to-do lists and working state');
      expect(body).toContain('  - [todo] publish');
      expect(body.indexOf('Still open:')).toBeLessThan(body.indexOf('# memindex status'));
    });

    it('leaves the work state out when MEMINDEX_WORK_STATE_ENABLED=false', async () => {
      process.env.MEMINDEX_WORK_STATE_ENABLED = 'false';
      withContextMemory(true);
      workStateEntriesStub.mockImplementation(releaseEntries);
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => mockSessionStore } as any));
      const res = createMockRes();

      handler({ query: { projects: '/path/to/active-project' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(workStateEntriesStub).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith('CONTEXT_FROM_GENERATOR');
      expect(generateContextStub).toHaveBeenCalledWith(expect.objectContaining({ reserveChars: 0 }), false, expect.objectContaining({ execution: 'inline' }));
    });

    it('leaves the work state out of the welcome hint when MEMINDEX_WORK_STATE_ENABLED=false', async () => {
      process.env.MEMINDEX_WORK_STATE_ENABLED = 'false';
      workStateEntriesStub.mockImplementation(releaseEntries);
      const handler = captureContextInjectHandler(new SearchRoutes(mockSearchManager));
      const res = createMockRes();

      handler({ query: { projects: '/path/to/empty-project' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      const body = (res.send as any).mock.calls[0][0] as string;
      expect(body).toStartWith('# memindex status');
      expect(body).not.toContain('work_state_write');
    });

    it('leaves the work state out of the colored terminal preview, which is for the human', async () => {
      withContextMemory(true);
      workStateEntriesStub.mockImplementation(releaseEntries);
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => mockSessionStore } as any));
      const res = createMockRes();

      handler({ query: { projects: '/path/to/active-project', colors: 'true' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(workStateEntriesStub).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith('CONTEXT_FROM_GENERATOR');
      expect(generateContextStub).toHaveBeenCalledWith(expect.objectContaining({ reserveChars: 0 }), true, expect.objectContaining({ execution: 'inline' }));
    });
  });

  describe('from a host cwd (#3556)', () => {
    let checkout: string;

    const searchManagerWithObservations = () => ({
      getSessionStore: () => ({
        db: {
          transaction: (run: () => unknown) => run,
          prepare: mock(() => ({ all: () => [], get: mock(() => ({ 1: 1 })), finalize: () => {} })),
        },
        getWorkStateEntries: workStateEntriesStub,
        getProjectReadKeys: (projects: string[]) => projects,
      }),
    });

    beforeEach(() => {
      checkout = mkdtempSync(join(tmpdir(), 'omp-inject-checkout-'));
    });

    afterEach(() => {
      delete process.env.MEMINDEX_EXCLUDED_PROJECTS;
      rmSync(checkout, { recursive: true, force: true });
    });

    it('reads the project keys of that checkout', async () => {
      const handler = captureContextInjectHandler(new SearchRoutes(searchManagerWithObservations() as any));
      const res = createMockRes();

      handler({ query: { cwd: checkout } } as unknown as Request, res as unknown as Response);
      for (let waited = 0; (generateContextStub as any).mock.calls.length === 0 && waited < 3000; waited += 10) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }

      expect(res.status).not.toHaveBeenCalledWith(400);
      expect(generateContextStub).toHaveBeenCalledTimes(1);
      const [injectRequest] = (generateContextStub as any).mock.calls[0];
      expect(injectRequest.projects).toEqual(getProjectContext(checkout).allProjects);
    });

    it('injects nothing for a checkout the user excluded', async () => {
      process.env.MEMINDEX_EXCLUDED_PROJECTS = basename(checkout);
      const handler = captureContextInjectHandler(new SearchRoutes(searchManagerWithObservations() as any));
      const res = createMockRes();

      handler({ query: { cwd: checkout } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(res.send).toHaveBeenCalledWith('');
      expect(generateContextStub).not.toHaveBeenCalled();
    });

    it('injects nothing for an excluded checkout even when the host names another project', async () => {
      process.env.MEMINDEX_EXCLUDED_PROJECTS = basename(checkout);
      const handler = captureContextInjectHandler(new SearchRoutes(searchManagerWithObservations() as any));
      const res = createMockRes();

      handler({ query: { cwd: checkout, projects: 'project-override' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(res.send).toHaveBeenCalledWith('');
      expect(generateContextStub).not.toHaveBeenCalled();
    });
  });
});
