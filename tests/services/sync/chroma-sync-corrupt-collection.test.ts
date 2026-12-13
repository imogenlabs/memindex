import { describe, it, expect, beforeEach, afterEach, afterAll, mock } from 'bun:test';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { ChromaCorruptCollectionError, ChromaDeleteOutcomeUnknownError, ChromaUnavailableError, logChromaWriteFailure } from '../../../src/services/worker/search/errors.js';
import { logger } from '../../../src/utils/logger.js';

const CORRUPT_SEGMENT_ERROR = new Error(
  'chroma-mcp tool "chroma_add_documents" returned error: Error executing tool chroma_add_documents: ' +
  "Failed to add documents to collection 'cm__memindex': Error executing plan: " +
  'Error sending backfill request to compactor: Failed to apply logs to the hnsw segment writer'
);

const EMBEDDING_RUNTIME_ERROR = new Error(
  'chroma-mcp tool "chroma_add_documents" returned error: Error executing tool chroma_add_documents: ' +
  '[ONNXRuntimeError] : 7 : INVALID_PROTOBUF : Load model from all-MiniLM-L6-v2 failed'
);

const statics = ChromaSync as unknown as {
  backfillStore: unknown;
  backfillInProgress: boolean;
  collectionGeneration: number;
  sweepAllProjects(store: unknown, generation: number): Promise<boolean>;
  corruptSegmentBatches: Map<string, Set<string>>;
  droppedCollections: Set<string>;
  failedDropAttempts: Map<string, number>;
  lastCollectionDrop: unknown;
  backfillAllProjects(store: unknown): Promise<boolean>;
};

const managerStatics = ChromaMcpManager as unknown as { instance: unknown };
const realInstance = managerStatics.instance;
const realBackfillAllProjects = statics.backfillAllProjects;
const realSweepAllProjects = statics.sweepAllProjects;

type ToolCall = { tool: string; args: Record<string, unknown> };
let toolCalls: ToolCall[] = [];

function installCallTool(impl: (tool: string, args: Record<string, unknown>) => Promise<unknown>): void {
  managerStatics.instance = {
    acceptsMutations: () => true,
    callTool: async (tool: string, args: Record<string, unknown>) => {
      toolCalls.push({ tool, args });
      return impl(tool, args);
    },
  };
}

function calls(tool: string): number {
  return toolCalls.filter(call => call.tool === tool).length;
}

function makeDoc(id: string) {
  return { id, document: `doc ${id}`, metadata: { sqlite_id: 1, doc_type: 'observation', project: 'p' } };
}

let backfillSweeps = 0;

beforeEach(() => {
  process.env.MEMINDEX_DATA_DIR = mkdtempSync(join(tmpdir(), 'memindex-corrupt-'));
  ChromaSyncState.resetCacheForTests();
  toolCalls = [];
  backfillSweeps = 0;
  statics.backfillStore = null;
  statics.backfillInProgress = false;
  statics.corruptSegmentBatches.clear();
  statics.droppedCollections.clear();
  statics.failedDropAttempts.clear();
  statics.lastCollectionDrop = null;
  statics.backfillAllProjects = async () => {
    backfillSweeps += 1;
    return true;
  };
});

afterAll(() => {
  managerStatics.instance = realInstance;
  statics.backfillAllProjects = realBackfillAllProjects;
  statics.sweepAllProjects = realSweepAllProjects;
});

describe('ChromaSync corrupt-collection handling (#3202)', () => {
  it('drops the collection only after the HNSW signature repeats on two distinct batches', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_get_collection_count') return 1234;
      return {};
    });
    ChromaSyncState.replace('alpha', { observations: 40, summaries: 3, prompts: 7 });
    ChromaSyncState.replace('beta', { observations: 9, summaries: 0, prompts: 0 });
    const sync = new ChromaSync('memindex');

    expect(await sync.addDocuments([makeDoc('d1')])).toBe(0);
    expect(calls('chroma_delete_collection')).toBe(0);

    await expect(sync.addDocuments([makeDoc('d2')])).rejects.toBeInstanceOf(ChromaCorruptCollectionError);

    expect(calls('chroma_delete_collection')).toBe(1);
    const countIndex = toolCalls.findIndex(call => call.tool === 'chroma_get_collection_count');
    const deleteIndex = toolCalls.findIndex(call => call.tool === 'chroma_delete_collection');
    expect(countIndex).toBeGreaterThan(-1);
    expect(countIndex).toBeLessThan(deleteIndex);
    expect(ChromaSync.getLastCollectionDrop()).toMatchObject({ collection: 'cm__memindex', documentCount: 1234 });
    expect(ChromaSyncState.isRebuildPending('alpha')).toBe(true);
    expect(ChromaSyncState.isRebuildPending('beta')).toBe(true);
  });

  it('does not count the same batch failing twice as confirmation', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      return {};
    });
    const sync = new ChromaSync('memindex');

    expect(await sync.addDocuments([makeDoc('same')])).toBe(0);
    expect(await sync.addDocuments([makeDoc('same')])).toBe(0);

    expect(calls('chroma_delete_collection')).toBe(0);
  });

  it('starts the confirmation over after a write lands', async () => {
    let failNext = true;
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') {
        if (failNext) throw CORRUPT_SEGMENT_ERROR;
        return {};
      }
      return {};
    });
    const sync = new ChromaSync('memindex');

    expect(await sync.addDocuments([makeDoc('d1')])).toBe(0);
    failNext = false;
    expect(await sync.addDocuments([makeDoc('d2')])).toBe(1);
    failNext = true;
    expect(await sync.addDocuments([makeDoc('d3')])).toBe(0);

    expect(calls('chroma_delete_collection')).toBe(0);
  });

  it('never drops the collection for other tool errors such as an embedding-runtime failure', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw EMBEDDING_RUNTIME_ERROR;
      return {};
    });
    const sync = new ChromaSync('memindex');

    for (const id of ['d1', 'd2', 'd3', 'd4']) {
      expect(await sync.addDocuments([makeDoc(id)])).toBe(0);
    }

    expect(calls('chroma_delete_collection')).toBe(0);
  });

  it('does not treat availability errors as corruption', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw new ChromaUnavailableError('chroma-mcp connection in backoff');
      return {};
    });
    const sync = new ChromaSync('memindex');

    expect(await sync.addDocuments([makeDoc('d1')])).toBe(0);
    expect(await sync.addDocuments([makeDoc('d2')])).toBe(0);

    expect(calls('chroma_delete_collection')).toBe(0);
  });

  it('still reconciles duplicate-ID conflicts without dropping the collection', async () => {
    let addCalls = 0;
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') {
        addCalls += 1;
        if (addCalls === 1) {
          throw new Error('chroma-mcp tool "chroma_add_documents" returned error: IDs already exist');
        }
        return {};
      }
      if (tool === 'chroma_get_documents') return { ids: ['d1'] };
      return {};
    });
    const sync = new ChromaSync('memindex');

    expect(await sync.addDocuments([makeDoc('d1'), makeDoc('d2')])).toBe(2);

    expect(calls('chroma_delete_collection')).toBe(0);
    expect(calls('chroma_update_documents')).toBe(1);
  });

  it('makes every instance recreate the collection instead of writing into the dropped one', async () => {
    let failAdds = true;
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents' && failAdds) throw CORRUPT_SEGMENT_ERROR;
      return {};
    });
    const writer = new ChromaSync('memindex');
    const sibling = new ChromaSync('memindex');
    await sibling.ensureCollectionExists();

    await writer.addDocuments([makeDoc('d1')]);
    await expect(writer.addDocuments([makeDoc('d2')])).rejects.toBeInstanceOf(ChromaCorruptCollectionError);
    const createsBefore = calls('chroma_create_collection');

    failAdds = false;
    expect(await sibling.addDocuments([makeDoc('d3')])).toBe(1);
    expect(calls('chroma_create_collection')).toBe(createsBefore + 1);
  });

  it('shares one corrupt-collection drop across concurrent writers', async () => {
    let releaseCount!: () => void;
    const countPending = new Promise<void>(resolve => { releaseCount = resolve; });
    installCallTool(async tool => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_get_collection_count') { await countPending; return 4; }
      return {};
    });
    const first = new ChromaSync('memindex');
    const second = new ChromaSync('memindex');
    await first.addDocuments([makeDoc('first')]);
    const pending = [first.addDocuments([makeDoc('second')]), second.addDocuments([makeDoc('third')])];
    await new Promise(resolve => setImmediate(resolve));
    releaseCount();
    const results = await Promise.allSettled(pending);
    expect(results.every(result => result.status === 'rejected' && result.reason instanceof ChromaCorruptCollectionError)).toBe(true);
    expect(calls('chroma_get_collection_count')).toBe(1);
    expect(calls('chroma_delete_collection')).toBe(1);
  });

  it('drops a collection at most once per process', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      return {};
    });
    const sync = new ChromaSync('memindex');

    await sync.addDocuments([makeDoc('d1')]);
    await expect(sync.addDocuments([makeDoc('d2')])).rejects.toBeInstanceOf(ChromaCorruptCollectionError);
    expect(await sync.addDocuments([makeDoc('d3')])).toBe(0);
    expect(await sync.addDocuments([makeDoc('d4')])).toBe(0);

    expect(calls('chroma_delete_collection')).toBe(1);
  });

  it('rebuilds even when chroma-mcp commits the delete but the call rejects', async () => {
    let failAdds = true;
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents' && failAdds) throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_delete_collection') {
        throw new ChromaDeleteOutcomeUnknownError('chroma-mcp "chroma_delete_collection" timed out; the subprocess was left running');
      }
      // The manager decodes chroma-mcp's empty-database sentinel to [].
      if (tool === 'chroma_list_collections') return [];
      return {};
    });
    statics.backfillStore = {};
    ChromaSyncState.replace('alpha', { observations: 40, summaries: 3, prompts: 7 });
    ChromaSyncState.replace('beta', { observations: 9, summaries: 0, prompts: 0 });
    const writer = new ChromaSync('memindex');
    const sibling = new ChromaSync('memindex');
    await sibling.ensureCollectionExists();

    await writer.addDocuments([makeDoc('d1')]);
    await expect(writer.addDocuments([makeDoc('d2')])).rejects.toBeInstanceOf(ChromaCorruptCollectionError);
    expect(calls('chroma_delete_collection')).toBe(1);
    expect(calls('chroma_list_collections')).toBe(1);

    expect(ChromaSyncState.isRebuildPending('alpha')).toBe(true);
    expect(ChromaSyncState.isRebuildPending('beta')).toBe(true);
    expect(backfillSweeps).toBe(1);
    const createsBefore = calls('chroma_create_collection');
    failAdds = false;
    expect(await sibling.addDocuments([makeDoc('d3')])).toBe(1);
    expect(calls('chroma_create_collection')).toBe(createsBefore + 1);
  });

  it('retries within the upstream budget when a complete list shows the collection present', async () => {
    let deleteAttempts = 0;
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_delete_collection') {
        deleteAttempts += 1;
        if (deleteAttempts === 1) {
          throw new ChromaDeleteOutcomeUnknownError('delete acknowledgment lost');
        }
      }
      if (tool === 'chroma_list_collections') {
        return [...Array.from({ length: 130 }, (_, i) => `other_${i}`), 'cm__memindex'];
      }
      return {};
    });
    statics.backfillStore = {};
    const sync = new ChromaSync('memindex');
    await sync.addDocuments([makeDoc('d1')]);
    await expect(sync.addDocuments([makeDoc('d2')])).rejects.toBeInstanceOf(ChromaDeleteOutcomeUnknownError);
    // Still listed: a failed attempt, and the restarted sweep is the retry.
    expect(backfillSweeps).toBe(1);
    expect(statics.failedDropAttempts.get('cm__memindex')).toBe(1);
    expect(ChromaSync.getLastCollectionDrop()).toBeNull();
    expect(calls('chroma_delete_collection')).toBe(1);
    expect(toolCalls.find(call => call.tool === 'chroma_list_collections')?.args).toEqual({});
    await expect(sync.addDocuments([makeDoc('d3')])).rejects.toBeInstanceOf(ChromaCorruptCollectionError);
    expect(calls('chroma_delete_collection')).toBe(2);
    expect(calls('chroma_list_collections')).toBe(1);
    expect(backfillSweeps).toBe(2);
  });

  it('counts a failed attempt and restarts the sweep when listing fails', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_delete_collection') {
        throw new ChromaDeleteOutcomeUnknownError('delete acknowledgment lost');
      }
      if (tool === 'chroma_list_collections') {
        throw new ChromaUnavailableError('list timed out');
      }
      return {};
    });
    statics.backfillStore = {};
    const sync = new ChromaSync('memindex');
    await sync.addDocuments([makeDoc('d1')]);
    await expect(sync.addDocuments([makeDoc('d2')])).rejects.toThrow('Could not list Chroma collections');
    expect(calls('chroma_delete_collection')).toBe(1);
    expect(calls('chroma_list_collections')).toBe(1);
    expect(ChromaSync.getLastCollectionDrop()).toBeNull();
    expect(statics.failedDropAttempts.get('cm__memindex')).toBe(1);
    expect(backfillSweeps).toBe(1);
  });

  for (const [label, listing] of [['null', null], ['non-string entries', ['cm__a', 42]]] as const) {
    it(`does not confirm a delete from a malformed listing (${label})`, async () => {
      installCallTool(async (tool) => {
        if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
        if (tool === 'chroma_delete_collection') {
          throw new ChromaDeleteOutcomeUnknownError('delete acknowledgment lost');
        }
        if (tool === 'chroma_list_collections') return listing;
        return {};
      });
      statics.backfillStore = {};
      const sync = new ChromaSync('memindex');
      await sync.addDocuments([makeDoc('d1')]);
      await expect(sync.addDocuments([makeDoc('d2')])).rejects.toThrow('Could not list Chroma collections');
      expect(ChromaSync.getLastCollectionDrop()).toBeNull();
      expect(statics.failedDropAttempts.get('cm__memindex')).toBe(1);
    });
  }

  it('retries a drop whose delete never reached chroma-mcp', async () => {
    let deleteAttempts = 0;
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_delete_collection') {
        deleteAttempts += 1;
        if (deleteAttempts === 1) throw new ChromaUnavailableError('chroma-mcp connection in backoff (8s remaining)');
      }
      return {};
    });
    const sync = new ChromaSync('memindex');

    await sync.addDocuments([makeDoc('d1')]);
    await expect(sync.addDocuments([makeDoc('d2')])).rejects.toThrow('backoff');
    await expect(sync.addDocuments([makeDoc('d3')])).rejects.toBeInstanceOf(ChromaCorruptCollectionError);

    expect(calls('chroma_delete_collection')).toBe(2);
    expect(ChromaSync.getLastCollectionDrop()).toMatchObject({ collection: 'cm__memindex' });
  });

  it('never sends a fourth delete after three ambiguous responses confirm presence', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_delete_collection') {
        throw new ChromaDeleteOutcomeUnknownError('delete acknowledgment lost');
      }
      if (tool === 'chroma_list_collections') return ['cm__memindex'];
      return {};
    });
    const sync = new ChromaSync('memindex');
    await sync.addDocuments([makeDoc('d1')]);
    for (const id of ['d2', 'd3', 'd4']) {
      await expect(sync.addDocuments([makeDoc(id)])).rejects.toBeInstanceOf(ChromaDeleteOutcomeUnknownError);
    }
    expect(await sync.addDocuments([makeDoc('d5')])).toBe(0);
    expect(calls('chroma_delete_collection')).toBe(3);
    expect(calls('chroma_list_collections')).toBe(3);
    expect(statics.failedDropAttempts.get('cm__memindex')).toBe(3);
  });

  it('gives up on a delete that keeps failing after a few attempts, so it never loops', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_delete_collection') {
        throw new Error('chroma-mcp transport error during "chroma_delete_collection" (retry failed): Connection closed');
      }
      return {};
    });
    statics.backfillStore = {};
    const sync = new ChromaSync('memindex');

    await sync.addDocuments([makeDoc('d1')]);
    for (const id of ['d2', 'd3', 'd4']) {
      await expect(sync.addDocuments([makeDoc(id)])).rejects.toThrow('transport error');
    }
    expect(await sync.addDocuments([makeDoc('d5')])).toBe(0);
    expect(await sync.addDocuments([makeDoc('d6')])).toBe(0);

    expect(calls('chroma_delete_collection')).toBe(3);
    expect(backfillSweeps).toBe(3);
  });

  // The real backfill loop: an ambiguous delete reconciles with one listing,
  // and the running sweep restarts the same way it does on main, so the
  // retry and the rebuild both stay bounded by MAX_FAILED_DROP_ATTEMPTS.
  async function runRealSweepLoop(
    listing: () => Promise<unknown>,
    corruptBatchesInSweep: (sweepCall: number) => string[],
  ): Promise<{ result: boolean; sweepCalls: number; outcomes: unknown[] }> {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      if (tool === 'chroma_delete_collection') throw new ChromaDeleteOutcomeUnknownError('reply lost');
      if (tool === 'chroma_list_collections') return listing();
      return {};
    });
    statics.backfillStore = {};
    const sync = new ChromaSync('memindex');
    let sweepCalls = 0;
    const outcomes: unknown[] = [];
    statics.sweepAllProjects = async () => {
      sweepCalls += 1;
      for (const id of corruptBatchesInSweep(sweepCalls)) {
        outcomes.push(await sync.addDocuments([makeDoc(id)]).catch((error: unknown) => error));
      }
      return true;
    };
    statics.backfillAllProjects = realBackfillAllProjects;
    try {
      const result = await statics.backfillAllProjects({});
      return { result, sweepCalls, outcomes };
    } finally {
      statics.sweepAllProjects = realSweepAllProjects;
    }
  }

  it('confirms an ambiguous delete the listing no longer shows, and restarts the running sweep', async () => {
    const run = await runRealSweepLoop(
      async () => ['cm__other'],
      sweepCall => (sweepCall === 1 ? ['d1', 'd2'] : []),
    );
    expect(run.result).toBe(true);
    expect(run.sweepCalls).toBe(2);
    expect(run.outcomes[1]).toBeInstanceOf(ChromaCorruptCollectionError);
    expect(calls('chroma_delete_collection')).toBe(1);
    expect(calls('chroma_list_collections')).toBe(1);
    expect(statics.failedDropAttempts.get('cm__memindex')).toBeUndefined();
    expect(ChromaSync.getLastCollectionDrop()).toMatchObject({ collection: 'cm__memindex' });
  });

  for (const [label, listing] of [
    ['still listed', async () => ['cm__memindex']],
    ['the listing itself fails', async () => { throw new ChromaUnavailableError('list timed out'); }],
  ] as const) {
    it(`retries an ambiguous delete through the restarted sweep when ${label}, and stops after three`, async () => {
      // Each restarted sweep meets the corrupt segment again; the first sweep
      // needs two distinct batches to confirm it.
      const run = await runRealSweepLoop(
        listing,
        sweepCall => (sweepCall === 1 ? ['d1', 'd2'] : [`d${sweepCall + 1}`]),
      );
      expect(run.result).toBe(true);
      // Three failed drops each restarted the sweep; the fourth sweep finds the
      // collection counted as dropped and sends no fourth delete.
      expect(run.sweepCalls).toBe(4);
      expect(calls('chroma_delete_collection')).toBe(3);
      expect(calls('chroma_list_collections')).toBe(3);
      expect(statics.failedDropAttempts.get('cm__memindex')).toBe(3);
      expect(ChromaSync.getLastCollectionDrop()).toBeNull();
    });
  }

  it('starts a rebuild sweep when none is running, and leaves a running sweep to restart itself', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      return {};
    });
    statics.backfillStore = {};
    const sync = new ChromaSync('memindex');

    await sync.addDocuments([makeDoc('d1')]);
    await expect(sync.addDocuments([makeDoc('d2')])).rejects.toBeInstanceOf(ChromaCorruptCollectionError);
    expect(backfillSweeps).toBe(1);

    statics.backfillInProgress = true;
    const other = new ChromaSync('other-tenant');
    await other.addDocuments([makeDoc('o1')]);
    await expect(other.addDocuments([makeDoc('o2')])).rejects.toBeInstanceOf(ChromaCorruptCollectionError);
    expect(backfillSweeps).toBe(1);
  });
});

describe('ChromaSync rebuild after a dropped collection (#3202)', () => {
  function makeStore(project: string, ids: number[]) {
    const rows = ids.map(id => ({
      id,
      memory_session_id: `mem-${id}`,
      project,
      merged_into_project: null,
      platform_source: 'claude',
      text: null,
      type: 'discovery',
      title: `Observation ${id}`,
      subtitle: null,
      facts: '[]',
      narrative: `Narrative ${id}`,
      concepts: '[]',
      files_read: '[]',
      files_modified: '[]',
      prompt_number: id,
      created_at_epoch: 1_700_000_000_000 + id,
    }));
    return {
      db: {
        prepare(query: string) {
          return {
            all: (...params: Array<string | number>) => {
              if (query.includes('FROM observations o')) {
                if (query.includes('IN (')) {
                  const wanted = params.slice(1);
                  return rows.filter(row => wanted.includes(row.id));
                }
                return rows.filter(row => row.id > Number(params[1] ?? 0));
              }
              return [];
            },
            get: (...params: Array<string | number>) => query.includes('o.id = ?')
              ? rows.find(row => row.id === params[1]) : { count: rows.length },
            finalize: () => {},
          };
        },
      },
    } as any;
  }

  it('rebuilds a flagged project from zero even after a live write bumped its watermark', async () => {
    const written: string[] = [];
    installCallTool(async (tool, args) => {
      if (tool === 'chroma_add_documents') written.push(...(args.ids as string[]));
      return {};
    });
    ChromaSyncState.replace('proj', { observations: 3, summaries: 0, prompts: 0, rebuildPending: true });
    ChromaSyncState.bump('proj', 'observations', 5);

    const outcome = await new ChromaSync('memindex').ensureBackfilled('proj', makeStore('proj', [1, 2, 3, 4, 5]));

    expect(outcome).toBe('completed');
    expect(written).toEqual(['obs_1_narrative', 'obs_2_narrative', 'obs_3_narrative', 'obs_4_narrative', 'obs_5_narrative']);
    expect(ChromaSyncState.isRebuildPending('proj')).toBe(false);
    expect(ChromaSyncState.get('proj').observations).toBe(5);
  });

  it('keeps the rebuild flag when the rebuild does not finish, so the next run rebuilds again', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw new ChromaUnavailableError('down');
      return {};
    });
    ChromaSyncState.replace('proj', { observations: 3, summaries: 0, prompts: 0, rebuildPending: true });

    const outcome = await new ChromaSync('memindex').ensureBackfilled('proj', makeStore('proj', [1, 2, 3, 4]));

    expect(outcome).toBe('write_failures');
    expect(ChromaSyncState.isRebuildPending('proj')).toBe(true);
    expect(ChromaSyncState.get('proj').observations).toBe(0);
  });

  it('finishes a rebuild that attempted every row; an isolated failed row stays pending and is retried alone', async () => {
    let failRowTwo = true;
    const written: string[] = [];
    installCallTool(async (tool, args) => {
      if (tool !== 'chroma_add_documents') return {};
      const ids = args.ids as string[];
      if (failRowTwo && ids.includes('obs_2_narrative')) {
        throw new Error('embedding failed for one document');
      }
      written.push(...ids);
      return {};
    });
    ChromaSyncState.replace('proj', { observations: 3, summaries: 0, prompts: 0, rebuildPending: true });
    const sync = new ChromaSync('memindex');
    const store = makeStore('proj', [1, 2, 3, 4, 5]);

    const outcome = await sync.ensureBackfilled('proj', store);

    expect(ChromaSyncState.isRebuildPending('proj')).toBe(false);
    expect(ChromaSyncState.getPending('proj', 'observations')).toEqual([2]);
    expect(ChromaSyncState.get('proj').observations).toBe(5);
    expect(outcome).toBe('rows_pending');

    failRowTwo = false;
    written.length = 0;
    expect(await sync.ensureBackfilled('proj', store)).toBe('completed');
    expect(written).toEqual(['obs_2_narrative']);
    expect(ChromaSyncState.getPending('proj', 'observations')).toEqual([]);
  });

  it('stops a run whose collection is dropped mid-run without bumping anything', async () => {
    let adds = 0;
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') {
        adds += 1;
        if (adds >= 2) throw CORRUPT_SEGMENT_ERROR;
      }
      return {};
    });
    ChromaSyncState.replace('proj', { observations: 0, summaries: 0, prompts: 0 });

    const outcome = await new ChromaSync('memindex').ensureBackfilled('proj', makeStore('proj', [1, 2, 3, 4]));

    expect(outcome).toBe('collection_dropped');
    expect(calls('chroma_delete_collection')).toBe(1);
    expect(ChromaSyncState.isRebuildPending('proj')).toBe(true);
  });
});

describe('logChromaWriteFailure', () => {
  let sink: Error[] = [];
  beforeEach(() => {
    sink = [];
    logger.setErrorSink(error => { sink.push(error); });
  });
  afterEach(() => {
    logger.setErrorSink(null);
  });

  it('reports a corrupt-collection drop to the error sink only once', async () => {
    installCallTool(async (tool) => {
      if (tool === 'chroma_add_documents') throw CORRUPT_SEGMENT_ERROR;
      return {};
    });
    const sync = new ChromaSync('memindex');
    expect(await sync.addDocuments([makeDoc('d1')])).toBe(0);
    const failure = await sync.addDocuments([makeDoc('d2')]).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ChromaCorruptCollectionError);
    const reportedBeforeCaller = sink.length;
    expect(reportedBeforeCaller).toBeGreaterThan(0);

    logChromaWriteFailure('CHROMA', 'live write failed', {}, failure);

    expect(sink.length).toBe(reportedBeforeCaller);
  });

  it('still reports any other write failure to the error sink', () => {
    logChromaWriteFailure('CHROMA', 'live write failed', {}, EMBEDDING_RUNTIME_ERROR);
    expect(sink).toEqual([EMBEDDING_RUNTIME_ERROR]);
  });
});
