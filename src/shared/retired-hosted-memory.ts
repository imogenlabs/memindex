// SPDX-License-Identifier: Apache-2.0

/**
 * Upstream claude-mem sold a hosted memory service. MemIndex has no part in
 * it: nothing here signs anyone up, starts a trial or sends a request to that
 * service. This is the one place that still knows what its leftovers look like,
 * so an install that was set up against it before is told plainly what to do
 * instead of being cut off without a word or, worse, still sending its key
 * somewhere it was never meant to go.
 *
 * Three leftovers can exist on disk:
 *  - a base URL on the service's own domain (the memory endpoint),
 *  - an account key with the service's prefix, and
 *  - the MEMINDEX_PRO_* settings its installer used to write (kept as they are;
 *    nothing reads them any more).
 */

const RETIRED_HOST = 'cmem.ai';
const RETIRED_KEY_PREFIX = 'cm_pro_';
const RETIRED_OBSERVER_MODEL = 'cmem-observer';
const RETIRED_SETTING_PREFIX = 'MEMINDEX_PRO_';

/** What to tell a user whose setup points at the retired service. */
export const RETIRED_HOSTED_NOTICE =
  "Your settings point at upstream claude-mem's hosted memory service, which MemIndex does not use. "
  + 'Pick a provider of your own instead: run `npx memindex install --provider claude` '
  + '(your Claude plan), or `--provider gemini` or `--provider openrouter` with your own API key.';

/** Matches an account key from the retired service, for the places that scrub secrets from text. */
export const RETIRED_HOSTED_KEY_PATTERN = /\bcm_pro_[A-Za-z0-9_-]{8,}/g;

/** Whether a URL is on the retired service's domain. A blank URL is not. */
export function isRetiredHostedUrl(url: string | undefined | null): boolean {
  const trimmed = (url ?? '').trim();
  if (!trimmed) return false;
  try {
    const { protocol, hostname } = new URL(trimmed);
    if (protocol !== 'http:' && protocol !== 'https:') return false;
    const host = hostname.toLowerCase();
    return host === RETIRED_HOST || host.endsWith(`.${RETIRED_HOST}`);
  } catch {
    return false;
  }
}

/**
 * Whether a model name is one only the retired service serves. Left in a saved
 * setup, it would be sent to a provider that has never heard of it.
 */
export function isRetiredHostedModel(model: unknown): boolean {
  return typeof model === 'string' && model.trim() === RETIRED_OBSERVER_MODEL;
}

/** Whether an API key is one the retired service issued. */
export function isRetiredHostedKey(apiKey: string | undefined | null): boolean {
  return (apiKey ?? '').trim().startsWith(RETIRED_KEY_PREFIX);
}

/**
 * The keys a provider may send to an endpoint, in priority order. The retired
 * service's keys are never sent anywhere (they were issued for that one host),
 * and nothing at all is sent to that host.
 */
export function keysForEndpoint(apiUrl: string, keys: readonly string[]): string[] {
  if (isRetiredHostedUrl(apiUrl)) return [];
  return keys.filter(key => !isRetiredHostedKey(key));
}

/**
 * Whether the provider settings in use still point at the retired service: its
 * domain as the memory endpoint, or its key in the OpenRouter slot. Leftover
 * MEMINDEX_PRO_* values that nothing reads any more do not count: they are
 * parked credentials, not a setup that stopped working.
 * Takes plain settings values, so the installer, the worker and the hooks all
 * ask the same question.
 */
export function hasRetiredHostedSettings(settings: Record<string, unknown>): boolean {
  return isRetiredHostedUrl(String(settings.MEMINDEX_OPENROUTER_BASE_URL ?? ''))
    || isRetiredHostedKey(String(settings.MEMINDEX_OPENROUTER_API_KEY ?? ''));
}

/**
 * Whether memory would actually run on the retired service: its leftovers are
 * in the OpenRouter slot AND OpenRouter is the chosen provider or the quota
 * fallback. Someone who moved to Gemini or Codex and left the old values behind
 * is not affected, so nothing should be said to them.
 */
export function retiredHostedSetupIsSelected(settings: Record<string, unknown>): boolean {
  if (!hasRetiredHostedSettings(settings)) return false;
  return settings.MEMINDEX_PROVIDER === 'openrouter'
    || String(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER ?? '').trim() === 'openrouter';
}

/**
 * Settings that move a retired-service key out of the live OpenRouter slot
 * without deleting it, for the installer to merge when the user picks another
 * provider. The key may still be wanted elsewhere, so nothing is dropped.
 * Empty when the live slot holds nothing from the retired service, and when a
 * key is already parked: there is one parking slot, and the one already in it
 * was set aside first, so it is kept.
 */
export function parkRetiredHostedCredentials(settings: Record<string, unknown>): Record<string, string> {
  if (!hasRetiredHostedSettings(settings)) return {};
  if (String(settings[`${RETIRED_SETTING_PREFIX}MEMORY_KEY`] ?? '').trim()) return {};
  return {
    [`${RETIRED_SETTING_PREFIX}MEMORY_KEY`]: String(settings.MEMINDEX_OPENROUTER_API_KEY ?? '').trim(),
    [`${RETIRED_SETTING_PREFIX}MEMORY_BASE_URL`]: String(settings.MEMINDEX_OPENROUTER_BASE_URL ?? '').trim(),
    [`${RETIRED_SETTING_PREFIX}MEMORY_MODEL`]: String(settings.MEMINDEX_OPENROUTER_MODEL ?? '').trim(),
  };
}
