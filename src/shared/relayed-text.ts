export const RELAYED_TEXT_MAX_CHARS = 300;

export function relayedLine(text: string | null | undefined): string {
  const line = (text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/ {2,}/g, ' ')
    .trim();
  const codePoints = Array.from(line);
  return codePoints.length > RELAYED_TEXT_MAX_CHARS
    ? `${codePoints.slice(0, RELAYED_TEXT_MAX_CHARS - 1).join('').trimEnd()}…`
    : line;
}

function isApprovedDestination(url: URL): boolean {
  if (url.hostname === 'openrouter.ai') return true;
  return url.hostname === 'github.com' && /^\/imogenlabs\/memindex\/issues(\/|$)/.test(url.pathname);
}

export function relayedLink(url: string | null | undefined): string | null {
  try {
    const parsed = new URL((url ?? '').trim());
    if (
      parsed.protocol === 'https:'
      && !parsed.port
      && !parsed.username
      && !parsed.password
      && isApprovedDestination(parsed)
      && parsed.href.length <= RELAYED_TEXT_MAX_CHARS
    ) {
      return parsed.href;
    }
  } catch {
  }
  return null;
}
