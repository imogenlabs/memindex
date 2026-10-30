const HOSTING_OFFER_TEXT = 'MemIndex hosting: we run it for you, from $30 a month, with a 30-day trial.';
const HOSTING_OFFER_URL = 'https://memindex.ai/pricing';

export const HOSTING_OFFER_LINE = `${HOSTING_OFFER_TEXT} ${HOSTING_OFFER_URL}`;

export const HOSTING_OFFER_SETTING = 'MEMINDEX_HOSTING_OFFER';

export function isHostingOfferOn(value: unknown): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

export function hostingOfferLines(settingValue: unknown, line: string = HOSTING_OFFER_LINE): string[] {
  return isHostingOfferOn(settingValue) ? [line] : [];
}

// The session-start banner line: marked so it stands out, and in bold yellow
// where the terminal shows colour. The link stays plain so terminals still
// make it clickable.
export function sessionStartOfferLine(settingValue: unknown, useColor: boolean): string {
  if (!isHostingOfferOn(settingValue)) return '';
  const text = useColor ? `\x1b[1m\x1b[33m${HOSTING_OFFER_TEXT}\x1b[0m` : HOSTING_OFFER_TEXT;
  return `✨ ${text} ${HOSTING_OFFER_URL}`;
}
