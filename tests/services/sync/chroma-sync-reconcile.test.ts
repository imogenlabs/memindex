import { afterAll, beforeEach, describe, it, expect, mock } from 'bun:test';
import * as realChromaMcpManager from '../../../src/services/sync/ChromaMcpManager.js';

const realChromaMcpManagerSnapshot = { ...realChromaMcpManager };

const calls: Array<{ tool: string; args: any }> = [];
let createCollectionImpl: () => Promise<unknown> = async () => ({});
const stored = new Set<string>();

mock.module('../../../src/services/sync/ChromaMcpManager.js', () => ({
  ChromaMcpManager: {
    getInstance: () => ({
      callTool: async (tool: string, args: any) => {
        calls.push({ tool, args });
        const ids: string[] = args?.ids ?? [];
        switch (tool) {
          case 'chroma_create_collection':
            return createCollectionImpl();
          case 'chroma_add_documents': {
            if (ids.some(id => stored.has(id))) {
              throw new Error(`IDs already exist in collection: ${ids.filter(id => stored.has(id)).join(', ')}`);
            }
            ids.forEach(id => stored.add(id));
            return {};
          }
          case 'chroma_get_documents':
            return { ids: ids.filter(id => stored.has(id)) };
          case 'chroma_update_documents':
            return {};
          default:
            return {};
        }
      },
    }),
  },
}));

import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';

afterAll(() => {
  mock.module('../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpManagerSnapshot);
});

beforeEach(() => {
  calls.length = 0;
  stored.clear();
  createCollectionImpl = async () => ({});
});

function newSync(): ChromaSync {
  const sync = new ChromaSync('project');
  (sync as any).collectionCreated = true;
  return sync;
}

describe('ChromaSync duplicate-ID reconcile', () => {
  it('sanitizes NUL bytes before Chroma add to prevent trigram FTS corruption', async () => {
    const sync = newSync();

    const written = await sync.addDocuments([
      { id: 'prompt_1', document: 'before\0after', metadata: { sqlite_id: 1 } },
    ]);

    expect(written).toBe(1);
    const add = calls.find(call => call.tool === 'chroma_add_documents');
    expect(add?.args.documents).toEqual(['before\uFFFDafter']);
    expect(add?.args.documents[0]).not.toContain('\0');
  });

  it('coalesces concurrent collection creation into one Chroma mutation', async () => {
    const sync = new ChromaSync('project');
    let releaseCreation: (() => void) | null = null;
    createCollectionImpl = async () => new Promise<void>(resolve => {
      releaseCreation = resolve;
    });

    const creations = Array.from({ length: 50 }, () => sync.ensureCollectionExists());
    await Promise.resolve();

    expect(calls.filter(call => call.tool === 'chroma_create_collection')).toHaveLength(1);
    releaseCreation?.();
    await Promise.all(creations);
    await sync.ensureCollectionExists();

    expect(calls.filter(call => call.tool === 'chroma_create_collection')).toHaveLength(1);
  });

  it('reconciles a fully-duplicate batch with an in-place update, never delete+add', async () => {
    const sync = newSync();
    const docs = [{ id: 'obs_1_narrative', document: 'hello world', metadata: { sqlite_id: 1 } }];

    await sync.addDocuments(docs);
    calls.length = 0;
    const written = await sync.addDocuments(docs);

    expect(written).toBe(1);
    const tools = calls.map(c => c.tool);
    expect(tools).toContain('chroma_update_documents');
    expect(tools).not.toContain('chroma_delete_documents');

    const update = calls.find(c => c.tool === 'chroma_update_documents');
    expect(update?.args.ids).toEqual(['obs_1_narrative']);
    expect(update?.args.documents).toEqual(['hello world']);
  });

  it('splits a mixed batch: updates the existing ID and INSERTS the new one', async () => {
    const sync = newSync();
    await sync.addDocuments([{ id: 'obs_1_narrative', document: 'v1', metadata: { sqlite_id: 1 } }]);
    calls.length = 0;

    const written = await sync.addDocuments([
      { id: 'obs_1_narrative', document: 'v2', metadata: { sqlite_id: 1 } },
      { id: 'obs_2_narrative', document: 'brand new', metadata: { sqlite_id: 2 } },
    ]);

    expect(written).toBe(2);
    expect(stored.has('obs_2_narrative')).toBe(true);

    const update = calls.find(c => c.tool === 'chroma_update_documents');
    const add = calls.filter(c => c.tool === 'chroma_add_documents').at(-1);
    expect(update?.args.ids).toEqual(['obs_1_narrative']);
    expect(add?.args.ids).toEqual(['obs_2_narrative']);
    expect(calls.map(c => c.tool)).not.toContain('chroma_delete_documents');
  });
});
