export const MAX_BRANCH_LENGTH = 255;

export function normalizeBranch(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_BRANCH_LENGTH) return null;
  return trimmed;
}

export function branchOfMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object') return null;
  return normalizeBranch((metadata as Record<string, unknown>).branch);
}
