import { describe, expect, it } from 'bun:test';
import { usesBuiltInVectorSearch } from '../../../../src/services/sync/native-vector/backend.js';

describe('which engine runs search by meaning', () => {
  it('is the built-in one for a default install', () => {
    expect(usesBuiltInVectorSearch({})).toBe(true);
    expect(usesBuiltInVectorSearch({ MEMINDEX_CHROMA_ENABLED: 'true', MEMINDEX_CHROMA_MODE: 'local', MEMINDEX_CHROMA_EMBEDDING_FUNCTION: 'default' })).toBe(true);
  });

  it('stays on chroma-mcp for a Chroma server of your own or another embedding function', () => {
    expect(usesBuiltInVectorSearch({ MEMINDEX_CHROMA_MODE: 'remote' })).toBe(false);
    expect(usesBuiltInVectorSearch({ MEMINDEX_CHROMA_EMBEDDING_FUNCTION: 'openai' })).toBe(false);
  });

  it('is off when vector search is switched off', () => {
    expect(usesBuiltInVectorSearch({ MEMINDEX_CHROMA_ENABLED: 'false' })).toBe(false);
  });
});
