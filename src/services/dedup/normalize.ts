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

/**
 * The indexed normal form is a candidate key, not proof that two technical
 * titles identify the same fact. Keep C/C++/C#, paths, field names and version
 * identifiers apart before a silent merge, while retaining the existing
 * positional identifier and prose-hyphenation distinctions.
 */
export function exactTitleMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const identity = exactTitleIdentity(a);
  if (!identity || identity !== exactTitleIdentity(b)) return false;
  const identifiers = (value: string | null | undefined): Array<[number, string]> => {
    const canonical = (value ?? '').normalize('NFC').toLowerCase().replace(/^(?:\s*>+\s+)+/, '');
    const found: Array<[number, string]> = [];
    const words = (text: string): number => normalizeTitle(text).split(' ').filter(Boolean).length;
    let previousEnd = 0;
    let wordOffset = 0;
    for (const match of canonical.matchAll(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)) {
      wordOffset += words(canonical.slice(previousEnd, match.index));
      const position = wordOffset;
      wordOffset += words(match[0]);
      previousEnd = match.index + match[0].length;
      const token = /^(?:\.+)$|[/\\]\.+$/u.test(match[0]) ? match[0] : match[0].replace(/\.+$/u, '');
      if (/^(?:\.+|[<>=]+|!==?)$/u.test(token) || /[/\\]/.test(token) || (
        /[\p{L}\p{N}]/u.test(token) && (
          /[._@#=<>+~]/.test(token)
          || /[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(token)
          || /^[a-z]:$/u.test(token)
        )
      )) found.push([position, token]);
    }
    return found;
  };
  return JSON.stringify(identifiers(a)) === JSON.stringify(identifiers(b));
}

export function tokenizeWs(s: string | null | undefined): string[] {
  return (s ?? '')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}
