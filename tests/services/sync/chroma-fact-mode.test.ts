/**
 * Observation facts are indexed as one Chroma document per fact by default.
 * Fact mode lets an install trade search granularity for a much smaller index
 * (#6818): `joined` embeds every fact of one observation together, `off` skips
 * them. Both paths go through ChromaSync.formatObservationDocs, so these tests
 * drive the live sync entrypoint and inspect the documents it writes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const project = 'fact-mode-project';
const observation = {
  type: 'discovery',
  title: 'Fact mode observation',
  subtitle: null,
  facts: ['First fact.', 'Second fact.'],
  narrative: 'Narrative body.',
  concepts: [],
  files_read: [],
  files_modified: [],
};

let dataDir: string;
let priorDataDir: string | undefined;
let priorFactMode: string | undefined;

beforeEach(() => {
  priorDataDir = process.env.MEMINDEX_DATA_DIR;
  priorFactMode = process.env.MEMINDEX_CHROMA_FACT_MODE;
  dataDir = mkdtempSync(join(tmpdir(), 'chroma-fact-mode-'));
  process.env.MEMINDEX_DATA_DIR = dataDir;
  delete process.env.MEMINDEX_CHROMA_FACT_MODE;
  ChromaSyncState.resetCacheForTests();
});

afterEach(() => {
  ChromaSyncState.resetCacheForTests();
  if (priorDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = priorDataDir;
  if (priorFactMode === undefined) delete process.env.MEMINDEX_CHROMA_FACT_MODE;
  else process.env.MEMINDEX_CHROMA_FACT_MODE = priorFactMode;
  removeTree(dataDir, tmpdir());
});

async function syncObservation(): Promise<Array<{ id: string; document: string; metadata: Record<string, unknown> }>> {
  const written: Array<{ id: string; document: string; metadata: Record<string, unknown> }> = [];
  const sync = new ChromaSync(project) as ChromaSync & {
    addDocuments: (documents: typeof written) => Promise<number>;
  };
  sync.addDocuments = async documents => {
    written.push(...documents);
    return documents.length;
  };

  await sync.syncObservation(1, 'mem-1', project, observation, 1, 1_700_000_000_001, 'claude');
  return written;
}

describe('ChromaSync observation fact mode', () => {
  it('embeds all facts of an observation as one document when fact mode is joined (#6818)', async () => {
    process.env.MEMINDEX_CHROMA_FACT_MODE = 'joined';

    const written = await syncObservation();

    expect(written.map(document => document.id)).toEqual(['obs_1_narrative', 'obs_1_facts']);
    expect(written[1].document).toBe('First fact.\nSecond fact.');
    expect(written[1].metadata).toMatchObject({
      sqlite_id: 1,
      doc_type: 'observation',
      field_type: 'fact',
      fact_count: 2,
    });
    expect(written.some(document => document.id.startsWith('obs_1_fact_'))).toBe(false);
  });

  it('skips fact documents when fact mode is off (#6818)', async () => {
    process.env.MEMINDEX_CHROMA_FACT_MODE = 'off';

    const written = await syncObservation();

    expect(written.map(document => document.id)).toEqual(['obs_1_narrative']);
    expect(written.some(document => document.metadata.field_type === 'fact')).toBe(false);
  });

  it('keeps one document per fact when fact mode is absent or separate', async () => {
    const defaultWritten = await syncObservation();
    process.env.MEMINDEX_CHROMA_FACT_MODE = 'separate';
    const separateWritten = await syncObservation();

    for (const written of [defaultWritten, separateWritten]) {
      expect(written.map(document => document.id)).toEqual([
        'obs_1_narrative',
        'obs_1_fact_0',
        'obs_1_fact_1',
      ]);
      expect(written[1].document).toBe('First fact.');
      expect(written[1].metadata).toMatchObject({ field_type: 'fact', fact_index: 0 });
    }
  });
});

/**
 * The mode only shapes documents as they are written, and rows already indexed
 * are not written again. So a mode change has to rebuild the collection once,
 * or an existing store never shrinks (#6818). These tests run the startup
 * sweep against an in-memory Chroma and a real SQLite store.
 */
type StoredDocument = { document: string; metadata: Record<string, unknown> };

const COLLECTION = 'cm__memindex';
const managerStatics = ChromaMcpManager as unknown as { instance: unknown };
const realManagerInstance = managerStatics.instance;

let collections: Map<string, Map<string, StoredDocument>>;
let toolCalls: string[];
let addedIds: string[];
let failDelete: Error | null;
let onBeforeDelete: (() => void) | null;
let priorPauseRatio: string | undefined;

function installFakeChroma(): void {
  managerStatics.instance = {
    acceptsMutations: () => true,
    callTool: async (tool: string, args: Record<string, unknown>) => {
      toolCalls.push(tool);
      const name = args.collection_name as string;
      const collection = collections.get(name);
      switch (tool) {
        case 'chroma_list_collections':
          return [...collections.keys()];
        case 'chroma_create_collection':
          if (!collection) collections.set(name, new Map());
          return {};
        case 'chroma_delete_collection':
          onBeforeDelete?.();
          if (failDelete) throw failDelete;
          collections.delete(name);
          return {};
        case 'chroma_get_documents': {
          if (!collection) throw new Error(`Collection ${name} does not exist`);
          if (Array.isArray(args.ids)) {
            const ids = (args.ids as string[]).filter(id => collection.has(id));
            return {
              ids,
              documents: ids.map(id => collection.get(id)!.document),
              metadatas: ids.map(id => collection.get(id)!.metadata),
            };
          }
          const project = (args.where as { project?: string } | undefined)?.project;
          const matching = [...collection].filter(([, doc]) => project === undefined || doc.metadata.project === project);
          const page = matching.slice(Number(args.offset ?? 0), Number(args.offset ?? 0) + Number(args.limit ?? 1000));
          return { ids: page.map(([id]) => id), metadatas: page.map(([, doc]) => doc.metadata) };
        }
        case 'chroma_add_documents':
        case 'chroma_update_documents': {
          if (!collection) throw new Error(`Collection ${name} does not exist`);
          const ids = args.ids as string[];
          ids.forEach((id, index) => {
            const previous = collection.get(id);
            collection.set(id, {
              document: (args.documents as string[] | undefined)?.[index] ?? previous?.document ?? '',
              metadata: (args.metadatas as Record<string, unknown>[])[index],
            });
          });
          if (tool === 'chroma_add_documents') addedIds.push(...ids);
          return {};
        }
        case 'chroma_get_collection_count':
          return collection?.size ?? 0;
        default:
          throw new Error(`unexpected Chroma tool ${tool}`);
      }
    },
  };
}

function storeWithObservations(count: number): SessionStore {
  const store = new SessionStore(':memory:');
  const sessionId = store.createSDKSession('content-1', project, 'first prompt');
  store.updateMemorySessionId(sessionId, 'mem-1');
  for (let index = 0; index < count; index++) {
    store.storeObservation('mem-1', project, { ...observation, title: `Observation ${index}` });
  }
  return store;
}

function indexedIds(): string[] {
  return [...(collections.get(COLLECTION)?.keys() ?? [])].sort();
}

function deletes(): number {
  return toolCalls.filter(tool => tool === 'chroma_delete_collection').length;
}

describe('ChromaSync fact mode change on an existing index (#6818)', () => {
  beforeEach(() => {
    collections = new Map();
    toolCalls = [];
    addedIds = [];
    failDelete = null;
    onBeforeDelete = null;
    priorPauseRatio = process.env.MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO;
    // The pacing has its own tests; here it would only slow the sweep down.
    process.env.MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO = '0';
    installFakeChroma();
  });

  afterEach(() => {
    if (priorPauseRatio === undefined) delete process.env.MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO;
    else process.env.MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO = priorPauseRatio;
  });

  afterAll(() => {
    managerStatics.instance = realManagerInstance;
  });

  it('rebuilds the collection once when the mode changes, leaving no per-fact documents', async () => {
    const store = storeWithObservations(2);
    try {
      // An install indexed under the default: one document per fact.
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(indexedIds()).toEqual([
        'obs_1_fact_0', 'obs_1_fact_1', 'obs_1_narrative',
        'obs_2_fact_0', 'obs_2_fact_1', 'obs_2_narrative',
      ]);
      expect(deletes()).toBe(0);

      process.env.MEMINDEX_CHROMA_FACT_MODE = 'joined';
      addedIds = [];
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);

      expect(deletes()).toBe(1);
      expect(indexedIds()).toEqual(['obs_1_facts', 'obs_1_narrative', 'obs_2_facts', 'obs_2_narrative']);
      expect(addedIds.some(id => /_fact_\d+$/.test(id))).toBe(false);
      expect(ChromaSyncState.getAppliedFactMode()).toBe('joined');
      expect(ChromaSyncState.isRebuildPending(project)).toBe(false);

      // The next start finds the mode applied and rebuilds nothing.
      addedIds = [];
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(deletes()).toBe(1);
      expect(addedIds).toEqual([]);

      // The recorded mode survives a worker restart.
      ChromaSyncState.resetCacheForTests();
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(deletes()).toBe(1);
    } finally {
      store.close();
    }
  });

  it('rebuilds from saved rows when a mode change finds no collection but old watermarks', async () => {
    const store = storeWithObservations(2);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(ChromaSyncState.get(project).observations).toBe(2);

      // The collection was removed outside the worker; SQLite and its saved
      // indexing progress still exist when the operator changes the mode.
      collections.delete(COLLECTION);
      ChromaSyncState.resetCacheForTests();
      process.env.MEMINDEX_CHROMA_FACT_MODE = 'joined';
      addedIds = [];

      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);

      expect(deletes()).toBe(0);
      expect(indexedIds()).toEqual(['obs_1_facts', 'obs_1_narrative', 'obs_2_facts', 'obs_2_narrative']);
      expect(ChromaSyncState.getAppliedFactMode()).toBe('joined');
      expect(ChromaSyncState.isRebuildPending(project)).toBe(false);

      addedIds = [];
      ChromaSyncState.resetCacheForTests();
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(addedIds).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('writes no fact documents at all after switching to off', async () => {
    const store = storeWithObservations(1);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      process.env.MEMINDEX_CHROMA_FACT_MODE = 'off';
      addedIds = [];

      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);

      expect(deletes()).toBe(1);
      expect(indexedIds()).toEqual(['obs_1_narrative']);
      expect(addedIds).toEqual(['obs_1_narrative']);
    } finally {
      store.close();
    }
  });

  it('never rebuilds an install that stays on the default, and records nothing for it', async () => {
    const store = storeWithObservations(1);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      process.env.MEMINDEX_CHROMA_FACT_MODE = 'separate';
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      ChromaSyncState.resetCacheForTests();
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);

      expect(deletes()).toBe(0);
      expect(toolCalls).not.toContain('chroma_list_collections');
      expect(ChromaSyncState.getAppliedFactMode()).toBeNull();
    } finally {
      store.close();
    }
  });

  it('never rebuilds an unchanged non-default mode', async () => {
    process.env.MEMINDEX_CHROMA_FACT_MODE = 'joined';
    const store = storeWithObservations(1);
    try {
      // A fresh install has no collection to drop; the mode is just recorded.
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(deletes()).toBe(0);
      expect(indexedIds()).toEqual(['obs_1_facts', 'obs_1_narrative']);
      expect(ChromaSyncState.getAppliedFactMode()).toBe('joined');

      ChromaSyncState.resetCacheForTests();
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(deletes()).toBe(0);
    } finally {
      store.close();
    }
  });

  it('keeps the old mode recorded when the delete fails, so the next start tries again', async () => {
    const store = storeWithObservations(1);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      process.env.MEMINDEX_CHROMA_FACT_MODE = 'joined';
      failDelete = new Error('chroma-mcp refused the delete');

      await ChromaSync.backfillAllProjects(store);
      expect(deletes()).toBe(1);
      expect(ChromaSyncState.getAppliedFactMode()).toBeNull();

      failDelete = null;
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(deletes()).toBe(2);
      expect(ChromaSyncState.getAppliedFactMode()).toBe('joined');
      expect(indexedIds()).toEqual(['obs_1_facts', 'obs_1_narrative']);
    } finally {
      store.close();
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'restores appliedFactModeCache when persisting fails so a retry writes to disk',
    () => {
      chmodSync(dataDir, 0o555);
      try {
        expect(() => ChromaSyncState.recordAppliedFactMode('off')).toThrow();
        expect(ChromaSyncState.getAppliedFactMode()).toBeNull();
      } finally {
        chmodSync(dataDir, 0o755);
      }

      ChromaSyncState.recordAppliedFactMode('off');
      ChromaSyncState.resetCacheForTests();
      expect(ChromaSyncState.getAppliedFactMode()).toBe('off');
    },
  );

  it('existing live ChromaSync writers adopt the rebuilt mode after a transition', async () => {
    const store = storeWithObservations(1);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      const written: Array<{ id: string }> = [];
      const liveWriter = new ChromaSync(project) as ChromaSync & {
        addDocuments: (docs: Array<{ id: string }>) => Promise<number>;
      };
      liveWriter.addDocuments = async docs => {
        written.push(...docs);
        return docs.length;
      };

      await liveWriter.syncObservation(2, 'mem-1', project, observation, 2, 1_700_000_000_002, 'claude');
      expect(written.map(d => d.id)).toContain('obs_2_fact_0');

      process.env.MEMINDEX_CHROMA_FACT_MODE = 'off';
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);

      written.length = 0;
      await liveWriter.syncObservation(3, 'mem-1', project, observation, 3, 1_700_000_000_003, 'claude');
      expect(written.map(d => d.id)).toEqual(['obs_3_narrative']);
    } finally {
      store.close();
    }
  });

  it('reports an incomplete backfill when collection deletion fails during a mode transition', async () => {
    const store = storeWithObservations(1);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      process.env.MEMINDEX_CHROMA_FACT_MODE = 'off';
      failDelete = new Error('chroma-mcp refused the delete');

      expect(await ChromaSync.backfillAllProjects(store)).toBe(false);
    } finally {
      store.close();
    }
  });

  it('rebuilds a project whose first live write completes between markAllForRebuild and collection deletion', async () => {
    const store = storeWithObservations(1);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);

      const newProject = 'first-live-write-project';
      const newSessionId = store.createSDKSession('content-2', newProject, 'first prompt');
      store.updateMemorySessionId(newSessionId, 'mem-2');
      const obs2 = store.storeObservation('mem-2', newProject, { ...observation, title: 'Queued live write' });

      process.env.MEMINDEX_CHROMA_FACT_MODE = 'off';
      onBeforeDelete = () => {
        ChromaSyncState.bump(newProject, 'observations', obs2.id);
      };

      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(indexedIds()).toContain(`obs_${obs2.id}_narrative`);
    } finally {
      store.close();
    }
  });

  it('keeps a running default-mode writer stable when settings change before a rebuild transition', async () => {
    const store = storeWithObservations(1);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(ChromaSyncState.getAppliedFactMode()).toBeNull();

      const liveWriter = new ChromaSync('memindex');
      await liveWriter.syncObservation(2, 'mem-1', project, observation, 2, 1_700_000_000_002, 'claude');
      expect(indexedIds()).toContain('obs_2_fact_0');

      // Change configured mode without triggering a rebuild transition.
      process.env.MEMINDEX_CHROMA_FACT_MODE = 'joined';
      await liveWriter.syncObservation(3, 'mem-1', project, observation, 3, 1_700_000_000_003, 'claude');
      expect(indexedIds()).toContain('obs_3_fact_0');
      expect(indexedIds()).not.toContain('obs_3_facts');
    } finally {
      store.close();
    }
  });

  it('fences in-flight live writes across a fact-mode transition to off so stale fact docs cannot land after deletion', async () => {
    process.env.MEMINDEX_CHROMA_FACT_MODE = 'joined';
    const store = storeWithObservations(1);
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
      expect(indexedIds()).toEqual(['obs_1_facts', 'obs_1_narrative']);

      const obs2 = store.storeObservation('mem-1', project, { ...observation, title: 'In-flight live write' });
      const liveWriter = new ChromaSync('memindex');

      let releaseInFlightGet: (() => void) | null = null;
      let inFlightGetStarted: (() => void) | null = null;
      const inFlightGetReady = new Promise<void>(resolve => { inFlightGetStarted = resolve; });
      const fakeInstance = managerStatics.instance as { callTool: (name: string, args: Record<string, unknown>) => Promise<unknown> };
      const origCallTool = fakeInstance.callTool;
      let pausedOnce = false;
      fakeInstance.callTool = async (name: string, args: Record<string, unknown>) => {
        if (name === 'chroma_get_documents' && !pausedOnce && Array.isArray(args.ids) && args.ids.includes(`obs_${obs2.id}_facts`)) {
          pausedOnce = true;
          inFlightGetStarted?.();
          await new Promise<void>(resolve => { releaseInFlightGet = resolve; });
        }
        return origCallTool(name, args);
      };

      try {
        const liveWritePromise = liveWriter.syncObservation(obs2.id, 'mem-1', project, observation, 2, 1_700_000_000_002, 'claude');
        await inFlightGetReady;

        process.env.MEMINDEX_CHROMA_FACT_MODE = 'off';
        const backfillPromise = ChromaSync.backfillAllProjects(store);

        // Give backfill a chance to reach deleteCollection if it isn't fenced.
        await new Promise(resolve => setTimeout(resolve, 25));
        releaseInFlightGet?.();

        await liveWritePromise;
        expect(await backfillPromise).toBe(true);
        expect(indexedIds().filter(id => id.includes('_fact'))).toEqual([]);
        expect(indexedIds()).toContain(`obs_${obs2.id}_narrative`);
      } finally {
        fakeInstance.callTool = origCallTool;
      }
    } finally {
      store.close();
    }
  });
});
