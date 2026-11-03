import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ChromaMcpManager } from '../../../../src/services/sync/ChromaMcpManager.js';
import { setExtractorForTesting } from '../../../../src/services/sync/native-vector/embedder.js';
import { ChromaUnavailableError } from '../../../../src/services/worker/search/errors.js';
import { fakeExtractor } from './fake-extractor.js';

describe('ChromaMcpManager with the built-in search', () => {
  beforeEach(async () => {
    await ChromaMcpManager.reset();
    setExtractorForTesting(fakeExtractor());
  });

  afterEach(async () => {
    await ChromaMcpManager.reset();
    setExtractorForTesting(undefined);
  });

  it('answers tool calls itself, without starting chroma-mcp', async () => {
    const manager = ChromaMcpManager.getInstance();
    expect(manager.usesBuiltInSearch()).toBe(true);
    await manager.callTool('chroma_create_collection', { collection_name: 'cm__test' });
    expect(await manager.callTool('chroma_list_collections', {})).toContain('cm__test');
    expect(await manager.isHealthy()).toBe(true);
  });

  it('reports a deep probe that fails when the model is missing and notes an index still being built', async () => {
    const manager = ChromaMcpManager.getInstance();
    const building = await manager.probeSemanticSearch();
    expect(building).toMatchObject({ ok: true, stage: 'done' });
    expect(building.error).toContain('still being built');

    setExtractorForTesting(null);
    const missing = await manager.probeSemanticSearch();
    expect(missing).toMatchObject({ ok: false, stage: 'query' });
    expect(await manager.isHealthy()).toBe(false);
  });

  it('runs a delete after the write it followed, even while that write waits for the model', async () => {
    const quick = fakeExtractor();
    const slow = Object.assign(async (texts: string[], options: Record<string, unknown>) => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return quick(texts, options);
    }, { tokenizer: quick.tokenizer });
    setExtractorForTesting(slow);
    const manager = ChromaMcpManager.getInstance();
    await manager.callTool('chroma_create_collection', { collection_name: 'cm__order' });
    const written = manager.callTool('chroma_add_documents', { collection_name: 'cm__order', ids: ['obs_1_fact_0'], documents: ['an old fact'], metadatas: [{ sqlite_id: 1 }] });
    const removed = manager.callTool('chroma_delete_documents', { collection_name: 'cm__order', ids: ['obs_1_fact_0'] });
    await Promise.all([written, removed]);
    expect(await manager.callTool('chroma_get_collection_count', { collection_name: 'cm__order' })).toBe(0);
  });

  it('refuses writes once shutdown has begun', async () => {
    const manager = ChromaMcpManager.getInstance();
    await manager.stop();
    expect(manager.acceptsMutations()).toBe(false);
    await expect(manager.callTool('chroma_add_documents', { collection_name: 'cm__test', ids: ['a'], documents: ['b'] }))
      .rejects.toBeInstanceOf(ChromaUnavailableError);
  });
});
