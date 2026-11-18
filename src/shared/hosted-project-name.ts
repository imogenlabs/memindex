/** Worktrees share their repository's hosted project; the full key stays in metadata. */
export function hostedProjectName(value: unknown): string {
  if (typeof value !== 'string') return 'default';
  return value.trim().split('/', 1)[0].trim() || 'default';
}
