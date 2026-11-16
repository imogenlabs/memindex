export function normalizeTitle(s: string | null | undefined): string {
  const normalized = (s ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(normalized) ? normalized : '';
}

export function exactTitleIdentity(s: string | null | undefined): string {
  const normalized = normalizeTitle(s);
  if (!normalized) return '';
  // Punctuation inside identifiers distinguishes files, paths, and code names.
  // Keep ordinary prose keys unchanged; surrounding punctuation remains cosmetic.
  const canonical = (s ?? '').normalize('NFC').toLowerCase();
  const identifiers: Array<[number, string]> = [];
  let previousEnd = 0;
  let wordOffset = 0;
  const wordCount = (text: string): number => normalizeTitle(text).split(' ').filter(Boolean).length;
  for (const match of canonical.matchAll(/[$_][\p{L}\p{N}\p{M}_]+|[\p{L}\p{N}\p{M}]+(?:[._/:\\#-]+[\p{L}\p{N}\p{M}]+)+|[\p{L}\p{N}\p{M}]+(?:\+\+|#)/gu)) {
    wordOffset += wordCount(canonical.slice(previousEnd, match.index));
    identifiers.push([wordOffset, match[0]]);
    wordOffset += wordCount(match[0]);
    previousEnd = match.index + match[0].length;
  }
  return identifiers.length ? JSON.stringify([normalized, identifiers]) : normalized;
}

export function tokenizeWs(s: string | null | undefined): string[] {
  return (s ?? '')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}
