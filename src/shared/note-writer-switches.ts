import { logger } from '../utils/logger.js';
import { normalizePlatformSource } from './platform-source.js';

import { SELECTABLE_PROVIDERS } from '../ui/provider-options.js';

export const PROVIDER_NAMES = SELECTABLE_PROVIDERS;
export type ProviderName = typeof PROVIDER_NAMES[number];

interface SettingsLike {
  MEMINDEX_OBSERVER_ENABLED?: unknown;
  MEMINDEX_DISABLE_SUMMARY?: unknown;
  MEMINDEX_PROVIDER?: unknown;
  MEMINDEX_PROVIDER_BY_SOURCE?: unknown;
}

function isOff(value: unknown): boolean {
  return ['false', '0', 'off', 'no'].includes(String(value ?? '').trim().toLowerCase());
}

function isOn(value: unknown): boolean {
  return ['true', '1', 'on', 'yes'].includes(String(value ?? '').trim().toLowerCase());
}

export function isObserverEnabled(settings: SettingsLike): boolean {
  return !isOff(settings.MEMINDEX_OBSERVER_ENABLED);
}

export function isSummaryDisabled(settings: SettingsLike): boolean {
  return isOn(settings.MEMINDEX_DISABLE_SUMMARY);
}

export type ProviderMapResult =
  | { ok: true; map: Record<string, ProviderName> }
  | { ok: false; error: string };

export function parseProviderBySource(raw: unknown): ProviderMapResult {
  const text = String(raw ?? '').trim();
  if (text === '') return { ok: true, map: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'MEMINDEX_PROVIDER_BY_SOURCE must be a JSON object such as {"codex":"codex","claude":"claude"}' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'MEMINDEX_PROVIDER_BY_SOURCE must be a JSON object such as {"codex":"codex","claude":"claude"}' };
  }
  const map: Record<string, ProviderName> = {};
  for (const [source, provider] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof provider !== 'string' || !(PROVIDER_NAMES as readonly string[]).includes(provider)) {
      return {
        ok: false,
        error: `MEMINDEX_PROVIDER_BY_SOURCE: "${source}" must map to one of ${PROVIDER_NAMES.join(', ')}`,
      };
    }
    map[source] = provider as ProviderName;
  }
  return { ok: true, map };
}

let warnedAbout: string | null = null;

export function providerNameFor(settings: SettingsLike, platformSource?: string): string {
  const fallback = String(settings.MEMINDEX_PROVIDER ?? '') || 'claude';
  if (!platformSource) return fallback;
  const parsed = parseProviderBySource(settings.MEMINDEX_PROVIDER_BY_SOURCE);
  if (!parsed.ok) {
    const raw = String(settings.MEMINDEX_PROVIDER_BY_SOURCE);
    if (warnedAbout !== raw) {
      warnedAbout = raw;
      logger.warn('SETTINGS', `${parsed.error}; using MEMINDEX_PROVIDER for every agent`);
    }
    return fallback;
  }
  const wanted = normalizePlatformSource(platformSource);
  for (const [source, provider] of Object.entries(parsed.map)) {
    if (normalizePlatformSource(source) === wanted) return provider;
  }
  return fallback;
}
