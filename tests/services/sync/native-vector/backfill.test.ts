import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir, '../../../..');

const fixture = String.raw`
  import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  import { ChromaSync } from './src/services/sync/ChromaSync.ts';
  import { ChromaSyncState } from './src/services/sync/ChromaSyncState.ts';
  import { ChromaMcpManager } from './src/services/sync/ChromaMcpManager.ts';
  import { setExtractorForTesting } from './src/services/sync/native-vector/embedder.ts';
  import { fakeExtractor } from './tests/services/sync/native-vector/fake-extractor.ts';

  const store = new SessionStore(':memory:');
  const session = store.createSDKSession('host', 'p', 'prompt');
  store.updateMemorySessionId(session, 'observer');
  const topics = ['database lock', 'viewer theme', 'csv export', 'oauth login', 'tree sitter parsing'];
  const ids = [];
  let firstObservation;
  for (let i = 0; i < 230; i++) {
    const topic = topics[i % topics.length];
    const observation = {
      type: 'discovery', title: topic + ' ' + i, subtitle: null,
      narrative: 'Investigated ' + topic + ' problem number ' + i,
      facts: ['fact about ' + topic, 'second fact about ' + topic + ' ' + i],
      concepts: [], files_read: [], files_modified: [],
    };
    firstObservation ??= observation;
    ids.push(store.storeObservation('observer', 'p', observation, 1).id);
  }

  const chunkQueries = [];
  const realPrepare = store.db.prepare.bind(store.db);
  store.db.prepare = (sql) => {
    const statement = realPrepare(sql);
    if (!/FROM observations o[\s\S]*LIMIT \?/.test(sql)) return statement;
    const all = statement.all.bind(statement);
    statement.all = (...args) => { const rows = all(...args); chunkQueries.push(rows.length); return rows; };
    return statement;
  };

  const manager = ChromaMcpManager.getInstance();
  const sync = new ChromaSync('memindex');
  const countDocs = () => manager.callTool('chroma_get_collection_count', { collection_name: sync.getCollectionName() });

  setExtractorForTesting(null);
  await sync.syncObservation(ids[0], 'observer', 'p', firstObservation, 1, Date.now());
  const pendingAfterLiveWrite = ChromaSyncState.getPending('p', 'observations');
  const noModel = await sync.ensureBackfilled('p', store);
  const docsWithoutModel = await countDocs();
  const watermarkWithoutModel = ChromaSyncState.get('p').observations;
  const pendingWithoutModel = ChromaSyncState.getPending('p', 'observations');

  let budget = 150;
  const flaky = fakeExtractor();
  const flakyCall = Object.assign(async (texts, options) => {
    budget -= texts.length;
    if (budget < 0) throw new Error('worker killed');
    return flaky(texts, options);
  }, { tokenizer: flaky.tokenizer });
  setExtractorForTesting(flakyCall);
  const first = await sync.ensureBackfilled('p', store);
  const afterFirst = await countDocs();
  const watermarkAfterFirst = ChromaSyncState.get('p').observations;

  const healthy = fakeExtractor();
  setExtractorForTesting(healthy);
  const second = await sync.ensureBackfilled('p', store);
  const afterSecond = await countDocs();
  const pendingAfterRecovery = ChromaSyncState.getPending('p', 'observations');

  const beforeReady = await sync.queryChroma('tree sitter parsing', 5);
  const swept = await ChromaSync.backfillAllProjects(store);
  const queryCalls = [];
  const realCall = manager.callTool.bind(manager);
  manager.callTool = (tool, args) => { if (tool === 'chroma_query_documents') queryCalls.push(args); return realCall(tool, args); };
  const hit = await sync.queryChroma('tree sitter parsing', 5);
  const filtered = await sync.queryChroma('tree sitter parsing', 5, { doc_type: 'observation' });
  const none = await sync.queryChroma('tree sitter parsing', 5, { project: 'no-such-project' });
  const wanted = hit.metadatas.map((meta) => meta.title);
  console.log(JSON.stringify({
    noModel, docsWithoutModel, watermarkWithoutModel, first, second, afterFirst, afterSecond, watermarkAfterFirst,
    pendingAfterLiveWrite, pendingWithoutModel, pendingAfterRecovery, firstId: ids[0],
    finalWatermark: ChromaSyncState.get('p').observations, lastId: ids[ids.length - 1],
    chunkQueries: chunkQueries.length, largestChunk: Math.max(...chunkQueries),
    largestModelBatch: Math.max(...healthy.batchSizes, ...flaky.batchSizes),
    beforeReady: beforeReady.ids.length, swept,
    wanted, filteredCount: filtered.ids.length, noneCount: none.ids.length,
    queryCalls: queryCalls.map((c) => ({ n: c.n_results, where: c.where ?? null })),
  }));
  store.close();
`;

describe('moving existing notes into the built-in search', () => {
  it('re-embeds in small steps, resumes after a failure, and leaves Chroma data alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'native-backfill-'));
    const dataDir = join(dir, 'data');
    mkdirSync(join(dataDir, 'chroma'), { recursive: true });
    const oldIndex = join(dataDir, 'chroma', 'chroma.sqlite3');
    const oldState = join(dataDir, 'chroma-sync-state.json');
    writeFileSync(oldIndex, 'old chroma data');
    writeFileSync(oldState, JSON.stringify({ p: { observations: 5, summaries: 0, prompts: 0 } }));
    try {
      const run = Bun.spawnSync([process.execPath, '-e', fixture], {
        cwd: root,
        env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: join(dir, 'config') },
        stdout: 'pipe', stderr: 'pipe',
      });
      if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
      const result = JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);

      expect(result.noModel).toBe('write_failures');
      expect(result.docsWithoutModel).toBe(0);
      expect(result.watermarkWithoutModel).toBe(0);
      expect(result.pendingAfterLiveWrite).toEqual([result.firstId]);
      expect(result.pendingWithoutModel.length).toBeGreaterThan(0);
      expect(result.first).not.toBe('completed');
      expect(result.afterFirst).toBeGreaterThan(0);
      expect(result.afterFirst).toBeLessThan(690);
      expect(result.second).toBe('completed');
      expect(result.afterSecond).toBe(690);
      expect(result.pendingAfterRecovery).toEqual([]);
      expect(result.finalWatermark).toBe(result.lastId);
      expect(result.watermarkAfterFirst).toBeLessThan(result.lastId);
      expect(result.chunkQueries).toBeGreaterThanOrEqual(3);
      expect(result.largestChunk).toBeLessThanOrEqual(100);
      expect(result.largestModelBatch).toBeLessThanOrEqual(8);
      expect(result.beforeReady).toBe(0);
      expect(result.swept).toBe(true);
      expect(result.filteredCount).toBe(5);
      expect(result.noneCount).toBe(0);
      expect(result.queryCalls).toEqual([
        { n: 5, where: null },
        { n: 100, where: { doc_type: 'observation' } },
        { n: 100, where: { project: 'no-such-project' } },
      ]);
      expect(result.wanted.every((title: string) => title.startsWith('tree sitter parsing'))).toBe(true);

      expect(existsSync(join(dataDir, 'vectors.db'))).toBe(true);
      expect(existsSync(join(dataDir, 'vector-sync-state.json'))).toBe(true);
      expect(readFileSync(oldIndex, 'utf8')).toBe('old chroma data');
      expect(readFileSync(oldState, 'utf8')).toBe(JSON.stringify({ p: { observations: 5, summaries: 0, prompts: 0 } }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
