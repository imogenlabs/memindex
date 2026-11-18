import { removeTree } from '../../src/shared/safe-remove.js';
import { expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Separate process: paths, context generation and cache events all use the
// fixture's owned SQLite file, without process-wide module mocks.
const fixture = String.raw`
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { ContextCacheService } from './src/services/worker/ContextCacheService.ts';
  import { generateContextWithStats } from './src/services/context/ContextBuilder.ts';
  import { contextCacheKeys, readContextCache } from './src/shared/context-cache.ts';
  import { onContextInvalidation } from './src/shared/context-invalidation.ts';
  import { DB_PATH } from './src/shared/paths.ts';
  import { ModeManager } from './src/services/domain/ModeManager.ts';
  ModeManager.getInstance().loadMode('code');
  const scenario = process.env.FIXTURE_SCENARIO;
  const human = scenario === 'human';
  const project = scenario === 'adopted' ? 'legacy-project' : 'usage-project';
  const requested = scenario === 'adopted' ? 'parent-project' : project;
  const store = new SessionStore(DB_PATH, { syncOpsEnabled: false });
  const seed = (key, tokens) => {
    const id = store.createSDKSession('content-' + key, key, 'Owned task', undefined, 'claude');
    store.updateMemorySessionId(id, 'memory-' + key);
    return store.storeObservations('memory-' + key, key, [{
      type: 'discovery', title: 'Owned ' + key, subtitle: null,
      facts: ['The parsed result is stored.'], narrative: 'The parsed result is stored.',
      concepts: ['how-it-works'], files_read: [], files_modified: [],
    }], { request: 'Complete ' + key, investigated: '', learned: '', completed: 'Stored',
      next_steps: '', notes: null }, 1, tokens);
  };
  const row = seed(project, 40);
  const other = seed('unrelated-project', 73);
  if (scenario === 'adopted') store.db.run(
    'UPDATE observations SET merged_into_project = ? WHERE id = ?',
    [requested, row.observationIds[0]]);
  const keys = contextCacheKeys([requested], 'claude', human, process.cwd());
  const unrelatedKeys = contextCacheKeys(['unrelated-project'], 'claude', human, process.cwd());
  const renders = [];
  const events = [];
  const render = async key => {
    const result = await generateContextWithStats({
      projects: key.projects, platformSource: 'claude', cwd: process.cwd(),
      includeHealthWarning: false, includePriorMessage: false,
    }, key.colors);
    return { body: result.text, cacheable: true, readKeys: store.getProjectReadKeys(key.projects) };
  };
  const service = new ContextCacheService({
    debounceMs: 60000, expandProjectReadKeys: projects => store.getProjectReadKeys(projects),
    renderVariant: async key => { renders.push(key.projects.join(',')); return render(key); },
  });
  const unsubscribe = onContextInvalidation(event => {
    events.push({ reason: event.reason, scope: event.scope, kind: event.kind,
      inTransaction: store.db.inTransaction,
      tokens: store.db.query('SELECT discovery_tokens FROM observations WHERE id = ?').get(row.observationIds[0]).discovery_tokens });
  });
  service.start();
  await service.recordLiveRender(keys, await render(keys), Date.now());
  await service.recordLiveRender(unrelatedKeys, await render(unrelatedKeys), Date.now());
  const before = readContextCache(keys, Date.now()).body;
  const otherBefore = readContextCache(unrelatedKeys, Date.now()).body;
  let error = null;
  try {
    if (scenario === 'unchanged') {
      store.updateDiscoveryTokens([...row.observationIds, 999999], row.summaryId, 40);
      store.updateDiscoveryTokens([], row.summaryId, 10);
      store.updateDiscoveryTokens([], row.summaryId, 100);
      store.updateDiscoveryTokens([], null, 4096);
    } else if (scenario === 'rollback') {
      store.db.exec("CREATE TEMP TRIGGER reject_usage BEFORE UPDATE OF discovery_tokens ON session_summaries BEGIN SELECT RAISE(ABORT, 'owned usage rejection'); END");
      try { store.updateDiscoveryTokens(row.observationIds, row.summaryId, 4096); }
      catch (failure) { error = failure.message; }
    } else {
      store.updateDiscoveryTokens([...row.observationIds, ...row.observationIds], null, 4096);
    }
    await service.flushPendingRenders();
    const after = readContextCache(keys, Date.now()).body;
    const directRender = await render(keys);
    const direct = directRender.body;
    const value = store.db.query('SELECT discovery_tokens FROM observations WHERE id = ?').get(row.observationIds[0]).discovery_tokens;
    const result = {
      before, after, direct, value, renders, events, error, readKeys: directRender.readKeys,
      otherUnchanged: readContextCache(unrelatedKeys, Date.now()).body === otherBefore,
      summaryTokens: store.db.query('SELECT discovery_tokens FROM session_summaries WHERE id = ?').get(row.summaryId).discovery_tokens,
      finalTokenLabel: (4096).toLocaleString(),
    };
    console.log(JSON.stringify(result));
  } finally { unsubscribe(); service.stop(); store.close(); }
`;

function run(scenario: string) {
  const directory = mkdtempSync(join(tmpdir(), 'owned-discovery-cache-'));
  try {
    const result = Bun.spawnSync([process.execPath, '-e', fixture], {
      cwd: join(import.meta.dir, '../..'),
      env: {
        ...process.env, FIXTURE_SCENARIO: scenario,
        MEMINDEX_DATA_DIR: join(directory, 'data'), CLAUDE_CONFIG_DIR: join(directory, 'config'),
        MEMINDEX_RUNTIME: 'worker', MEMINDEX_TELEMETRY_ENABLED: 'false',
        MEMINDEX_DEDUP_ENABLED: 'false', MEMINDEX_BRANCH_MEMORY_ENABLED: 'false',
        MEMINDEX_CONTEXT_OBSERVATIONS: '20', MEMINDEX_CONTEXT_FULL_COUNT: '20',
        MEMINDEX_CONTEXT_SESSION_COUNT: '0', MEMINDEX_CONTEXT_SHOW_READ_TOKENS: 'false',
        MEMINDEX_CONTEXT_SHOW_WORK_TOKENS: 'true', MEMINDEX_CONTEXT_OBSERVATION_TYPES: 'discovery',
        MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS: 'how-it-works', MEMINDEX_CONTEXT_FULL_FIELD: 'narrative',
        MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY: 'false', MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE: 'false',
        MEMINDEX_CONTEXT_MAIN_AGENT_ONLY: 'true',
        MEMINDEX_MODES_DIR: join(import.meta.dir, '../../plugin/modes'),
      },
      stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
    });
    if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(new TextDecoder().decode(result.stdout).trim().split('\n').at(-1)!);
  } finally { removeTree(directory, tmpdir()); }
}

for (const scenario of ['agent', 'human', 'adopted']) {
  it('refreshes completed discovery usage in the ' + scenario + ' context cache', () => {
    const result = run(scenario);
    expect(result.value).toBe(4096);
    expect(result.direct).toContain(result.finalTokenLabel);
    expect(result.before).not.toContain(result.finalTokenLabel);
    expect(result.after).toBe(result.direct);
    expect(result.renders).toEqual([scenario === 'adopted' ? 'parent-project' : 'usage-project']);
    expect(result.otherUnchanged).toBe(true);
    expect(result.events).toEqual([{
      reason: 'updateDiscoveryTokens',
      scope: { projects: scenario === 'adopted' ? ['legacy-project', 'parent-project'] : ['usage-project'] },
      kind: 'additive', inTransaction: false, tokens: 4096,
    }]);
    if (scenario === 'adopted') {
      // Only the selected observation was adopted, not its source summary.
      expect(result.readKeys).toContain('parent-project');
      expect(result.readKeys).not.toContain('legacy-project');
    }
  });
}

it('leaves unchanged observations and summary-only corrections out of the render queue', () => {
  const result = run('unchanged');
  expect(result.value).toBe(40);
  expect(result.summaryTokens).toBe(100);
  expect(result.after).toBe(result.before);
  expect(result.renders).toEqual([]);
  expect(result.events).toEqual([]);
  expect(result.otherUnchanged).toBe(true);
});

it('does not announce or render a usage update that its transaction rolled back', () => {
  const result = run('rollback');
  expect(result.error).toContain('owned usage rejection');
  expect(result.value).toBe(40);
  expect(result.summaryTokens).toBe(40);
  expect(result.after).toBe(result.before);
  expect(result.renders).toEqual([]);
  expect(result.events).toEqual([]);
  expect(result.otherUnchanged).toBe(true);
});
