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
  const candidate = value.trimStart();
  const completePrefix = `[**${field}**:`;
  if (candidate.startsWith(completePrefix) && candidate.endsWith(']')) {
    const inner = candidate.slice(completePrefix.length, -1).trim();
    return inner ? inner : value;
  }
  if (allowPartial) {
    const partialPrefix = `**${field}**:`;
    if (candidate.startsWith(partialPrefix)) {
      const inner = candidate.slice(partialPrefix.length).trim();
      return inner ? inner : value;
    }
  }
  return value;
}
