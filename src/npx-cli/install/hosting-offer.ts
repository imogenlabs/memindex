/**
 * The MemIndex hosting offer shown at the end of an install.
 *
 * MemIndex itself is free to run on your own machine. The one thing that costs
 * money is optional managed hosting from us, in three plans. The offer stays
 * hidden until the MEMINDEX_HOSTING_OFFER setting is turned on. Off is the
 * default: a fresh install shows only the free choices and ends without an
 * account step.
 *
 * Nothing here signs anyone up. The offer is words, prices and a link to the
 * pricing page, where checkout happens.
 */

export interface HostingPlan {
  name: string;
  /** How the price reads on screen, in the pricing page's words. */
  price: string;
}

export interface HostingOffer {
  /** One short line. */
  title: string;
  /** Plain description, one or two sentences. */
  description: string;
  /** The plans, cheapest first. An empty list renders no plan lines. */
  plans: HostingPlan[];
  /** Where to read more and sign up. */
  url: string;
}

/**
 * DRAFT — needs Michael's yes. These are the only words the installer says
 * about hosting; change them here and nowhere else. Plans and prices match
 * https://memindex.ai/pricing.
 */
export const HOSTING_OFFER: HostingOffer = {
  title: 'MemIndex hosting (optional)',
  description: 'Prefer not to run it yourself? We can host MemIndex for you. Everything else in MemIndex stays free to run on your own machine.',
  plans: [
    { name: 'Lite', price: '$30 a month, first 30 days free' },
    { name: 'Pro', price: '$70 a month' },
    { name: 'Max', price: '$100 a month' },
  ],
  url: 'https://memindex.ai/pricing',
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
  const plans = offer.plans
    .filter(plan => plan.name.trim() && plan.price.trim())
    .map(plan => `  ${plan.name}: ${plan.price.trim()}`);
  return [
    offer.title,
    offer.description,
    ...plans,
    `Plans and sign-up: ${offer.url}`,
  ];
}
