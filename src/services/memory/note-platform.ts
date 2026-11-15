export function memoryPlatform(metadata?: Record<string, unknown>): string | undefined {
  if (metadata?.source === 'jira' || metadata?.source === 'github-review') return metadata.source;
  return typeof metadata?.platformSource === 'string' && metadata.platformSource.trim() ? metadata.platformSource.trim() : undefined;
}
