export const HOSTING_OFFER_LINE =
  'MemIndex hosting: we run it for you, from $30 a month, first 30 days free. https://memindex.ai/pricing';

export const HOSTING_OFFER_SETTING = 'MEMINDEX_HOSTING_OFFER';

export function isHostingOfferOn(value: unknown): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

export function hostingOfferLines(settingValue: unknown, line: string = HOSTING_OFFER_LINE): string[] {
  return isHostingOfferOn(settingValue) ? [line] : [];
}
