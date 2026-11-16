import { beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

// A separate process keeps the real database, renderer and routes out of other suites' module mocks.
const fixture = String.raw`
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { SessionSearch } from './src/services/sqlite/SessionSearch.ts';
  import { projectReadKeys } from './src/services/sqlite/project-read-keys.ts';
  import { SearchManager } from './src/services/worker/SearchManager.ts';
  import { SearchRoutes } from './src/services/worker/http/routes/SearchRoutes.ts';
  import { TimelineService } from './src/services/worker/TimelineService.ts';
  import { ModeManager } from './src/services/domain/ModeManager.ts';
  import { generateContextWithStats } from './src/services/context/ContextBuilder.ts';
  import { currentContextFreshness } from './src/shared/context-freshness.ts';
  ModeManager.getInstance().loadMode('code');
  const store = new SessionStore(process.env.MEMINDEX_DATA_DIR + '/memindex.db');
  function seed(project, title, order) {
    const memory = 'memory-' + title;
    const session = store.createSDKSession('host-' + title, project, 'recall prompt');
    store.ensureMemorySessionIdRegistered(session, memory);
    const epoch = 1_700_000_000_000 + order * 60_000;
    store.storeObservation(memory, project, {
      type: 'discovery', title, subtitle: null, facts: [], narrative: 'recall evidence',
      concepts: ['how-it-works'], files_read: ['src/app.ts'], files_modified: [],
    }, 1, 0, epoch);
    store.storeSummary(memory, project, {
      request: title, investigated: 'recall evidence', learned: 'l', completed: 'c', next_steps: 'n', notes: null,
    }, 1, 0, epoch);
    store.saveUserPrompt('host-' + title, 1, title + ' recall prompt', session);
  }
  seed('eightly-os', 'PARENT_NOTE', 2);
  seed('eightly-os/x', 'CHILD_X_NOTE', 3);
  seed('eightly-os/y', 'CHILD_Y_NOTE', 1);
  seed('eightly-os-dev', 'UNRELATED_NOTE', 5);
  seed('eightly-os-dev/z', 'UNRELATED_CHILD_NOTE', 4);
  const manager = new SearchManager(new SessionSearch(store.db), store, null, {}, new TimelineService());
  const titles = rows => rows.map(row => row.title ?? row.request ?? row.prompt_text);
  async function search(projects, query) {
    const result = await manager.search({ project: projects.at(-1), projects, query, format: 'json', limit: 20, orderBy: 'date_desc' });
    return { notes: titles(result.observations), summaries: titles(result.sessions), prompts: titles(result.prompts) };
  }
  const parent = await search(['eightly-os']);
  const queried = await search(['eightly-os'], 'recall');
  const child = await search(['eightly-os', 'eightly-os/x']);
  const childQueried = await search(['eightly-os', 'eightly-os/x'], 'recall');
  const mixedCase = await search(['EIGHTLY-OS']);
  const context = await generateContextWithStats({ projects: ['eightly-os'], cwd: '/fixture/eightly-os' });
  process.env.MEMINDEX_CONTEXT_OBSERVATIONS = '1';
  const rankedContext = await generateContextWithStats({ projects: ['eightly-os'], cwd: '/fixture/eightly-os' });
  process.env.MEMINDEX_CONTEXT_OBSERVATIONS = '20';
  const childContext = await generateContextWithStats({ projects: ['eightly-os', 'eightly-os/x'], cwd: '/fixture/x' });
  const handlers = new Map();
  new SearchRoutes(manager).setupRoutes({ use() {}, get(path, handler) { handlers.set(path, handler); }, post() {} });
  async function inject(project) {
    let status = 200;
    return await new Promise(resolve => {
      const res = { headersSent: false, setHeader() {}, status(code) { status = code; return res; },
        send(body) { resolve({ status, body }); }, json(body) { resolve({ status, body }); } };
      handlers.get('/api/context/inject')({ query: { projects: project }, get() {} }, res);
    });
  }
  // The main folder may have no notes of its own: the welcome hint must not hide its children.
  seed('only-children/wt', 'ONLY_CHILD_NOTE', 6);
  const childOnly = await inject('only-children');
  const stamp = currentContextFreshness(['eightly-os']);
  seed('eightly-os-dev/new', 'NEW_UNRELATED_NOTE', 6);
  const unrelatedFreshnessUnchanged = currentContextFreshness(['eightly-os']) === stamp;
  seed('eightly-os/new', 'NEW_CHILD_NOTE', 7);
  const freshnessChanged = currentContextFreshness(['eightly-os']) !== stamp;
  const rangePlans = [];
  const prepare = store.db.prepare.bind(store.db);
  store.db.prepare = sql => {
    if (sql.includes('>=') && sql.includes('project')) rangePlans.push(sql);
    return prepare(sql);
  };
  const keys = projectReadKeys(store.db, ['eightly-os']);
  store.db.prepare = prepare;
  const plans = rangePlans.flatMap(sql => store.db.query('EXPLAIN QUERY PLAN ' + sql).all('eightly-os/', 'eightly-os0', 'eightly-os/', 'eightly-os0', 'eightly-os/', 'eightly-os0').map(row => row.detail));
  // Literal wildcard characters in a project name must not widen the prefix.
  seed('app_%/wt', 'LITERAL_PREFIX_NOTE', 8);
  seed('app-other/wt', 'WILDCARD_NEIGHBOUR_NOTE', 9);
  const literalKeys = projectReadKeys(store.db, ['app_%']);
  const stored = store.db.query('SELECT project, merged_into_project FROM observations WHERE title = ?').get('CHILD_X_NOTE');
  const storedSummary = store.db.query('SELECT project, merged_into_project FROM session_summaries WHERE request = ?').get('CHILD_X_NOTE');
  const storedSession = store.db.query('SELECT project FROM sdk_sessions WHERE content_session_id = ?').get('host-CHILD_X_NOTE');
  store.close();
  console.log(JSON.stringify({ parent, queried, child, childQueried, mixedCase, context: context.text,
    rankedContext: rankedContext.text, rankedCount: rankedContext.stats?.observation_count, childContext: childContext.text,
    childOnly, freshnessChanged, unrelatedFreshnessUnchanged, keys, plans, literalKeys, stored, storedSummary, storedSession }));
`;

let result: any;
beforeAll(() => {
  const root = realpathSync(tmpdir());
  const dir = mkdtempSync(join(root, 'worktree-recall-'));
  try {
    for (const folder of ['home', 'tmp', 'data']) mkdirSync(join(dir, folder));
    const run = Bun.spawnSync([process.execPath, '-e', fixture], {
      cwd: join(import.meta.dir, '../..'),
      env: { ...process.env, HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp'),
        MEMINDEX_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'config'),
        CODEX_HOME: join(dir, 'home', '.codex'), MEMINDEX_RUNTIME: 'worker',
        MEMINDEX_WORKER_AUTOSTART: 'false', MEMINDEX_WORK_STATE_ENABLED: 'false',
        MEMINDEX_WELCOME_HINT_ENABLED: 'true', MEMINDEX_BRANCH_MEMORY_ENABLED: 'false',
        MEMINDEX_CONTEXT_FULL_COUNT: '0', MEMINDEX_CONTEXT_OBSERVATIONS: '20', MEMINDEX_REINFORCE_ALPHA: '0' },
      stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
    });
    if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
    result = JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);
  } finally {
    removeTree(dir, root);
  }
}, 30_000);

describe('main-folder worktree recall', () => {
  it('includes child notes and summaries in startup context using the same recency ranking', () => {
    for (const title of ['CHILD_X_NOTE', 'PARENT_NOTE', 'CHILD_Y_NOTE']) expect(result.context).toContain(title);
    expect(result.rankedContext).toContain('○ CHILD_X_NOTE');
    expect(result.rankedContext).not.toContain('○ PARENT_NOTE');
    expect(result.rankedContext).not.toContain('○ CHILD_Y_NOTE');
    expect(result.rankedCount).toBe(1);
    expect(result.context).not.toContain('UNRELATED');
  });

  it('includes children in folder-scoped search with and without a query', () => {
    expect(result.parent.notes).toEqual(['CHILD_X_NOTE', 'PARENT_NOTE', 'CHILD_Y_NOTE']);
    expect(result.queried.notes).toEqual(['CHILD_X_NOTE', 'PARENT_NOTE', 'CHILD_Y_NOTE']);
    expect(result.mixedCase.notes).toEqual(['CHILD_X_NOTE', 'PARENT_NOTE', 'CHILD_Y_NOTE']);
    expect(result.parent.summaries).toEqual(['CHILD_X_NOTE', 'PARENT_NOTE', 'CHILD_Y_NOTE']);
    expect(result.queried.summaries).toEqual(['CHILD_X_NOTE', 'PARENT_NOTE', 'CHILD_Y_NOTE']);
    expect(result.parent.prompts.slice().sort()).toEqual(['CHILD_X_NOTE recall prompt', 'CHILD_Y_NOTE recall prompt', 'PARENT_NOTE recall prompt']);
  });

  it('keeps worktree context and search scoped to its own key plus parent, without siblings', () => {
    expect(result.child.notes).toEqual(['CHILD_X_NOTE', 'PARENT_NOTE']);
    expect(result.childQueried.notes).toEqual(['CHILD_X_NOTE', 'PARENT_NOTE']);
    expect(result.child.summaries).toEqual(['CHILD_X_NOTE', 'PARENT_NOTE']);
    expect(result.child.prompts.slice().sort()).toEqual(['CHILD_X_NOTE recall prompt', 'PARENT_NOTE recall prompt']);
    expect(result.childContext).toContain('CHILD_X_NOTE');
    expect(result.childContext).toContain('PARENT_NOTE');
    expect(result.childContext).not.toContain('CHILD_Y_NOTE');
    expect(result.childContext).not.toContain('UNRELATED');
  });

  it('renders child-only projects through the worker context endpoint instead of a welcome hint', () => {
    expect(result.childOnly.status).toBe(200);
    expect(result.childOnly.body).toContain('ONLY_CHILD_NOTE');
  });

  it('keeps shared-prefix neighbours out of the read keys and treats wildcard characters literally', () => {
    expect(result.keys.slice().sort()).toEqual(['eightly-os', 'eightly-os/new', 'eightly-os/x', 'eightly-os/y']);
    expect(result.literalKeys).toEqual(['app_%', 'app_%/wt']);
  });

  it('resolves child keys with covering index range seeks', () => {
    expect(result.plans.filter((line: string) => line.includes('SEARCH') && line.includes('COVERING INDEX'))).toHaveLength(3);
    expect(result.plans.some((line: string) => /SCAN (sdk_sessions|observations|session_summaries)/.test(line))).toBe(false);
  });

  it('invalidates parent context when a new worktree writes its first note', () => {
    expect(result.unrelatedFreshnessUnchanged).toBe(true);
    expect(result.freshnessChanged).toBe(true);
  });

  it('preserves the worktree project on disk without merging it into the parent', () => {
    expect(result.stored).toEqual({ project: 'eightly-os/x', merged_into_project: null });
    expect(result.storedSummary).toEqual({ project: 'eightly-os/x', merged_into_project: null });
    expect(result.storedSession).toEqual({ project: 'eightly-os/x' });
  });
});
