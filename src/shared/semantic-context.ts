function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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
  const label = escapeRegExpLiteral(field);
  const candidate = value.trimStart();
  const complete = new RegExp(`^\\[\\*\\*${label}\\*\\*:\\s*([\\s\\S]+?)\\s*\\]$`).exec(candidate);
  const partial = allowPartial
    ? new RegExp(`^\\*\\*${label}\\*\\*:\\s*([\\s\\S]+)$`).exec(candidate)
    : null;
  const inner = (complete ?? partial)?.[1].trim();
  return inner ? inner : value;
}
