/**
 * Remove one model echo of the emitting field's own label from the head of a
 * value: the complete wrapper `[**title**: X]` always, the partial form
 * `**title**: X` only when `allowPartial` is set. Matching runs on the
 * `trimStart`ed value (case-sensitive); with no match, or an empty interior
 * after trimming, the original value is returned unchanged. Another field's
 * label, bare brackets and mid-text mentions never match. Nullish becomes ''.
 * This is the single implementation shared by the parser (storage) and the
 * render sites (healing rows stored before the parser unwrapped the echo).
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
