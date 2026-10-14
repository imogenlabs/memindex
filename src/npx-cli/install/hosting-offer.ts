/**
 * The MemIndex hosting offer shown at the end of an install.
 *
 * MemIndex itself is free to run on your own machine. The one thing that will
 * cost money is optional managed hosting from us, and it is not on sale yet, so
 * the offer stays hidden until the MEMINDEX_HOSTING_OFFER setting is turned on.
 * Off is the default: a fresh install shows only the free choices and ends
 * without an account step.
 *
 * Nothing here signs anyone up. The offer is words and a link; the sign-up
 * flow is future work.
 */

export interface HostingOffer {
  /** One short line. */
  title: string;
  /** Plain description, one or two sentences. */
  description: string;
  /** Where to read more. */
  url: string;
  /** Left unset until there is a real price; an unset price renders nothing. */
  price?: string;
}

/**
 * DRAFT — needs Michael's yes. These are the only words the installer says
 * about hosting; change them here and nowhere else.
 */
export const HOSTING_OFFER: HostingOffer = {
  title: 'MemIndex hosting (optional)',
  description: 'Prefer not to run it yourself? We can host MemIndex for you. Everything else in MemIndex stays free to run on your own machine.',
  url: 'https://memindex.ai',
};

/** The setting that puts the offer on screen. Anything but a yes leaves it off. */
export const HOSTING_OFFER_SETTING = 'MEMINDEX_HOSTING_OFFER';

export function isHostingOfferOn(value: unknown): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

/** The offer as lines of text, or none when it is switched off. */
export function hostingOfferLines(
  settingValue: unknown,
  offer: HostingOffer = HOSTING_OFFER,
): string[] {
  if (!isHostingOfferOn(settingValue)) return [];
  const price = offer.price?.trim();
  return [
    offer.title,
    offer.description,
    ...(price ? [`Price: ${price}`] : []),
    `More: ${offer.url}`,
  ];
}
