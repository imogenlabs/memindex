const RETIRED_HOST = 'cmem.ai';
const RETIRED_KEY_PREFIX = 'cm_pro_';
const RETIRED_OBSERVER_MODEL = 'cmem-observer';
const RETIRED_SETTING_PREFIX = 'MEMINDEX_PRO_';

export const RETIRED_HOSTED_NOTICE =
  'Your settings point at a hosted memory service that MemIndex does not use. '
  + 'Pick a provider of your own instead: run `npx memindex install --provider claude` '
  + '(your Claude plan), or `--provider gemini` or `--provider openrouter` with your own API key.';

export const RETIRED_HOSTED_KEY_PATTERN = /\bcm_pro_[A-Za-z0-9_-]{8,}/g;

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

export function isRetiredHostedModel(model: unknown): boolean {
  return typeof model === 'string' && model.trim() === RETIRED_OBSERVER_MODEL;
}

export function isRetiredHostedKey(apiKey: string | undefined | null): boolean {
  return (apiKey ?? '').trim().startsWith(RETIRED_KEY_PREFIX);
}

export function keysForEndpoint(apiUrl: string, keys: readonly string[]): string[] {
  if (isRetiredHostedUrl(apiUrl)) return [];
  return keys.filter(key => !isRetiredHostedKey(key));
}

export function hasRetiredHostedSettings(settings: Record<string, unknown>): boolean {
  return isRetiredHostedUrl(String(settings.MEMINDEX_OPENROUTER_BASE_URL ?? ''))
    || isRetiredHostedKey(String(settings.MEMINDEX_OPENROUTER_API_KEY ?? ''));
}

export function retiredHostedSetupIsSelected(settings: Record<string, unknown>): boolean {
  if (settings.MEMINDEX_PROVIDER === 'cmem') return true;
  if (!hasRetiredHostedSettings(settings)) return false;
  return settings.MEMINDEX_PROVIDER === 'openrouter'
    || String(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER ?? '').trim() === 'openrouter';
}

export function parkRetiredHostedCredentials(settings: Record<string, unknown>): Record<string, string> {
  if (!hasRetiredHostedSettings(settings)) return {};
  if (String(settings[`${RETIRED_SETTING_PREFIX}MEMORY_KEY`] ?? '').trim()) return {};
  return {
    [`${RETIRED_SETTING_PREFIX}MEMORY_KEY`]: String(settings.MEMINDEX_OPENROUTER_API_KEY ?? '').trim(),
    [`${RETIRED_SETTING_PREFIX}MEMORY_BASE_URL`]: String(settings.MEMINDEX_OPENROUTER_BASE_URL ?? '').trim(),
    [`${RETIRED_SETTING_PREFIX}MEMORY_MODEL`]: String(settings.MEMINDEX_OPENROUTER_MODEL ?? '').trim(),
  };
}
