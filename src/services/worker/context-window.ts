import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { isOpenRouterApiUrl } from '../../shared/openrouter-base-url.js';
import { OBS_PROMPT_FIELD_MAX_CHARS } from '../../sdk/prompts.js';
import { logger } from '../../utils/logger.js';
import type { GeminiModel } from './GeminiProvider.js';

const MODELS_URL = 'https://openrouter.ai/api/v1/models';

const FETCH_TIMEOUT_MS = 3_000;

export const FALLBACK_CONTEXT_WINDOW_TOKENS = 131_072;

export const MIN_CONTEXT_WINDOW_TOKENS = 8_192;

const GEMINI_CONTEXT_WINDOWS: Record<GeminiModel, number> = {
  'gemini-flash-latest': 1_048_576,
  'gemini-flash-lite-latest': 1_048_576,
  'gemini-3.5-flash': 1_048_576,
  'gemini-3.1-flash-lite': 1_048_576,
  'gemini-3-flash-preview': 1_048_576,
};

const CLAUDE_CONTEXT_WINDOW_TOKENS = 200_000;
const CLAUDE_1M_CONTEXT_WINDOW_TOKENS = 1_000_000;
const CLAUDE_1M_MODEL_SUFFIX = /\[1m\]$/i;

const CHARS_PER_TOKEN = 4;

const FIELD_WINDOW_SHARE = 0.1;

export type ContextWindowProvider = 'claude' | 'gemini' | 'openrouter';

const CATALOGUE_CACHE_TTL_MS = 60 * 60 * 1000;
let catalogueCache: { value: Map<string, number>; expiresAt: number } | null = null;

const CATALOGUE_FAILURE_TTL_MS = 60_000;
let catalogueFailureUntil = 0;

let inflightCatalogueFetch: Promise<Map<string, number> | null> | null = null;

export function __resetContextWindowCacheForTests(): void {
  catalogueCache = null;
  catalogueFailureUntil = 0;
  inflightCatalogueFetch = null;
}

async function fetchOpenRouterContextWindows(): Promise<Map<string, number> | null> {
  const now = Date.now();
  if (catalogueCache && now < catalogueCache.expiresAt) {
    return catalogueCache.value;
  }
  if (now < catalogueFailureUntil) {
    return null;
  }
  if (inflightCatalogueFetch) {
    return inflightCatalogueFetch;
  }
  inflightCatalogueFetch = fetchCatalogueOnce().finally(() => {
    inflightCatalogueFetch = null;
  });
  return inflightCatalogueFetch;
}

async function fetchCatalogueOnce(): Promise<Map<string, number> | null> {
  try {
    const response = await fetch(MODELS_URL, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      logger.debug('WORKER', 'OpenRouter catalogue returned non-OK; using fallback context window', { status: response.status });
      catalogueFailureUntil = Date.now() + CATALOGUE_FAILURE_TTL_MS;
      return null;
    }

    const payload = (await response.json()) as {
      data?: Array<{ id?: string; context_length?: number }>;
    };
    const byId = new Map<string, number>();
    for (const m of payload.data ?? []) {
      if (m?.id && typeof m.context_length === 'number' && m.context_length > 0) {
        byId.set(m.id, m.context_length);
      }
    }

    catalogueCache = { value: byId, expiresAt: Date.now() + CATALOGUE_CACHE_TTL_MS };
    return byId;
  } catch (err) {
    logger.debug('WORKER', 'OpenRouter catalogue fetch failed; using fallback context window', { rawError: String(err) });
    catalogueFailureUntil = Date.now() + CATALOGUE_FAILURE_TTL_MS;
    return null;
  }
}

function parseContextWindowOverride(raw: unknown): number | null {
  const trimmed = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  if (parsed < MIN_CONTEXT_WINDOW_TOKENS) {
    logger.warn('WORKER', 'MEMINDEX_OBSERVER_CONTEXT_WINDOW below minimum; clamping', {
      requested: parsed,
      minimum: MIN_CONTEXT_WINDOW_TOKENS,
    });
    return MIN_CONTEXT_WINDOW_TOKENS;
  }
  return parsed;
}

export async function resolveContextWindowTokens(
  provider: ContextWindowProvider,
  model: string,
  apiUrl?: string,
): Promise<number> {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const override = parseContextWindowOverride(settings.MEMINDEX_OBSERVER_CONTEXT_WINDOW);
  if (override !== null) return override;

  if (provider === 'claude') {
    return CLAUDE_1M_MODEL_SUFFIX.test(model) ? CLAUDE_1M_CONTEXT_WINDOW_TOKENS : CLAUDE_CONTEXT_WINDOW_TOKENS;
  }

  if (provider === 'gemini') {
    return GEMINI_CONTEXT_WINDOWS[model as GeminiModel] ?? FALLBACK_CONTEXT_WINDOW_TOKENS;
  }

  if (!apiUrl || !isOpenRouterApiUrl(apiUrl)) {
    return FALLBACK_CONTEXT_WINDOW_TOKENS;
  }

  const byId = await fetchOpenRouterContextWindows();
  return byId?.get(model) ?? FALLBACK_CONTEXT_WINDOW_TOKENS;
}

export function observationFieldMaxChars(contextWindowTokens: number | undefined): number {
  if (!contextWindowTokens) return OBS_PROMPT_FIELD_MAX_CHARS;
  return Math.min(OBS_PROMPT_FIELD_MAX_CHARS, Math.floor(contextWindowTokens * FIELD_WINDOW_SHARE * CHARS_PER_TOKEN));
}

const CONDENSE_INPUT_SHARE = 0.5;

const DENSE_RUN_CHARS = 12;

const DENSE_CHARS_PER_TOKEN = 2.5;

export function estimateCondenseTokens(text: string): number {
  let denseChars = 0;
  let runStart = -1;
  for (let i = 0; i <= text.length; i++) {
    const code = i < text.length ? text.charCodeAt(i) : 32;
    const next = code === 92 ? text.charCodeAt(i + 1) : 0;
    if (code === 32 || code === 10 || code === 9 || code === 13 || next === 110 || next === 116 || next === 114) {
      if (runStart >= 0 && i - runStart > DENSE_RUN_CHARS) denseChars += i - runStart;
      runStart = -1;
    } else if (runStart < 0) {
      runStart = i;
    }
  }
  return Math.ceil((text.length - denseChars) / CHARS_PER_TOKEN + denseChars / DENSE_CHARS_PER_TOKEN);
}

export function condenseInputMaxTokens(contextWindowTokens: number | undefined): number {
  return Math.floor((contextWindowTokens || FALLBACK_CONTEXT_WINDOW_TOKENS) * CONDENSE_INPUT_SHARE);
}

export const DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS = 4096;

export const OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS = { min: 256, max: 1_000_000 } as const;

export function resolveObserverMaxOutputTokens(settingsPath: string = USER_SETTINGS_PATH): number {
  const raw: unknown = SettingsDefaultsManager.loadFromFile(settingsPath).MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS;
  // Unset (or an empty string) is the default. A value of any other type, such
  // as null, [] or {} in settings.json, is a typed cap that gets reported.
  if (raw === undefined) return DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    warnIgnoredObserverMaxOutputTokens(raw);
    return DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS;
  }
  const trimmed = String(raw).trim();
  if (trimmed === '') return DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS;
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (parsed >= OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS.min && parsed <= OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS.max) return parsed;
  warnIgnoredObserverMaxOutputTokens(trimmed);
  return DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS;
}

let lastWarnedObserverMaxOutputTokens: string | null = null;

/** A typed cap that is not used is reported, once per value (the resolver runs per request). */
function warnIgnoredObserverMaxOutputTokens(value: unknown): void {
  const shown = JSON.stringify(value);
  if (lastWarnedObserverMaxOutputTokens === shown) return;
  lastWarnedObserverMaxOutputTokens = shown;
  logger.warn('SDK', `Ignoring MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS ${shown}: use a whole number from ${OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS.min} to ${OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS.max}; using ${DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS}`);
}
