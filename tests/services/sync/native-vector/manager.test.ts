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

  it('refuses writes once shutdown has begun', async () => {
    const manager = ChromaMcpManager.getInstance();
    await manager.stop();
    expect(manager.acceptsMutations()).toBe(false);
    await expect(manager.callTool('chroma_add_documents', { collection_name: 'cm__test', ids: ['a'], documents: ['b'] }))
      .rejects.toBeInstanceOf(ChromaUnavailableError);
  });
});
