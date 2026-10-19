/**
 * The MemIndex hosting offer shown at the end of an install.
 *
 * MemIndex itself is free to run on your own machine. The one thing that costs
 * money is optional managed hosting from us. The offer is a single line and
 * stays hidden until the MEMINDEX_HOSTING_OFFER setting is turned on. Off is
 * the default: a fresh install shows only the free choices and ends without an
 * account step.
 *
 * Nothing here signs anyone up. The offer is one line of words and a link to
 * the pricing page, where the plans and checkout live.
 */

/**
 * DRAFT — needs Michael's yes. This is the only sentence the installer says
 * about hosting; change it here and nowhere else. The price is the cheapest
 * plan on https://memindex.ai/pricing.
 */
export const HOSTING_OFFER_LINE =
  'MemIndex hosting: we run it for you, from $30 a month, first 30 days free. https://memindex.ai/pricing';

/** The setting that puts the offer on screen. Anything but a yes leaves it off. */
export const HOSTING_OFFER_SETTING = 'MEMINDEX_HOSTING_OFFER';

export function isHostingOfferOn(value: unknown): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

/** The offer as lines of text: one line when it is on, none when it is off. */
export function hostingOfferLines(settingValue: unknown, line: string = HOSTING_OFFER_LINE): string[] {
  return isHostingOfferOn(settingValue) ? [line] : [];
}
