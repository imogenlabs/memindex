let forcedForTesting: boolean | null = null;

export function forceBuiltInVectorSearchForTesting(builtIn: boolean | null): void {
  forcedForTesting = builtIn;
}

/**
 * Search by meaning runs inside the worker unless the user pointed MemIndex at a Chroma server of
 * their own or picked another embedding function; those two still need chroma-mcp.
 */
export function usesBuiltInVectorSearch(settings: object): boolean {
  if (forcedForTesting !== null) return forcedForTesting;
  const setting = (key: string): string => {
    const value = (settings as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : '';
  };
  if (setting('MEMINDEX_CHROMA_ENABLED') === 'false') return false;
  if ((setting('MEMINDEX_CHROMA_MODE') || 'local') === 'remote') return false;
  return (setting('MEMINDEX_CHROMA_EMBEDDING_FUNCTION') || 'default') === 'default';
}
