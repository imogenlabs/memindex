export function normalizeTitle(s: string | null | undefined): string {
  const normalized = (s ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(normalized) ? normalized : '';
}

export function tokenizeWs(s: string | null | undefined): string[] {
  return (s ?? '')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}
