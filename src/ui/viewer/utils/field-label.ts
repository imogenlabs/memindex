function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Remove one model echo of the emitting field's own label from the head of a
 * value (`[**title**: X]` always, `**title**: X` when `allowPartial` is true).
 * Mirrors `src/shared/semantic-context.ts` for the viewer tsconfig rootDir.
 */
export function unwrapLeadingFieldLabel(
  value: string | null | undefined,
  field: string,
  allowPartial: boolean,
): string {
  if (value === null || value === undefined) return '';
  const label = escapeRegExpLiteral(field);
  const candidate = value.trimStart();
  const complete = new RegExp(`^\\[\\*\\*${label}\\*\\*:\\s*([\\s\\S]+?)\\s*\\]$`).exec(candidate);
  const partial = allowPartial
    ? new RegExp(`^\\*\\*${label}\\*\\*:\\s*([\\s\\S]+)$`).exec(candidate)
    : null;
  const inner = (complete ?? partial)?.[1].trim();
  return inner ? inner : value;
}
