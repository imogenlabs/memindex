import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { paths } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { isRetiredHostedUrl } from '../../shared/retired-hosted-memory.js';
import { isGeminiAvailable, isGeminiSelected } from './GeminiProvider.js';
import { isOpenRouterAvailable, isOpenRouterSelected } from './OpenRouterProvider.js';
import { isOpenAICompatAvailable, isOpenAICompatSelected } from './OpenAICompatProvider.js';
import { isCodexSelected } from './CodexProvider.js';
import { canClaudeServeAsFallback } from '../../shared/claude-fallback-readiness.js';
import {
  cooldownAppliesToCurrentAccount,
  getQuotaCooldown,
  isQuotaCooldownHolding,
  recordQuotaExhausted,
  setQuotaFallbackResolver,
  setUnservableProviderRouter,
  type QuotaCooldownState,
  type QuotaProvider,
} from '../../shared/quota-cooldown.js';

export type SelectableProvider = 'claude' | 'gemini' | 'openrouter' | 'codex' | 'openai-compatible';

export interface ProviderSelection {
  provider: SelectableProvider;
  fallbackFrom?: SelectableProvider | null;
}

function isOpenRouterUsable(): boolean {
  if (!isOpenRouterAvailable()) return false;
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const baseUrl = String(settings.MEMINDEX_OPENROUTER_BASE_URL ?? '').trim() || process.env.OPENROUTER_BASE_URL?.trim() || '';
  return !isRetiredHostedUrl(baseUrl);
}

export const QUOTA_FALLBACK_PROVIDERS = ['claude', 'gemini', 'openrouter', 'openai-compatible'] as const;
export type QuotaFallbackProvider = typeof QUOTA_FALLBACK_PROVIDERS[number];

export const QUOTA_FALLBACK_OFF = 'off';

export function readQuotaFallbackProvider(): QuotaFallbackProvider | null {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const raw = String(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER ?? '').trim();
  if (raw === '') return 'claude';
  return (QUOTA_FALLBACK_PROVIDERS as readonly string[]).includes(raw) ? raw as QuotaFallbackProvider : null;
}

function isFallbackAvailable(provider: QuotaFallbackProvider): boolean {
  switch (provider) {
    case 'gemini': return isGeminiAvailable();
    case 'openai-compatible': return isOpenAICompatAvailable();
    case 'claude': return canClaudeServeAsFallback();
    case 'openrouter': return isOpenRouterUsable();
  }
}

function quotaBreakerOf(provider: SelectableProvider): QuotaCooldownState | null {
  const state = getQuotaCooldown(provider);
  return state && state.cause !== 'auth' && cooldownAppliesToCurrentAccount(state) ? state : null;
}

function isHeldForQuota(provider: SelectableProvider, nowMs: number): boolean {
  return quotaBreakerOf(provider) !== null && isQuotaCooldownHolding(provider, nowMs);
}

export function routeAroundUnservableProvider(
  provider: SelectableProvider,
  message: string,
  window: 'unavailable' | 'rate_limit',
  profile?: string,
): QuotaFallbackProvider | null {
  const fallback = quotaFallbackTarget(provider);
  if (fallback === null) return null;
  recordQuotaExhausted(provider, message, window, undefined, profile);
  return fallback;
}

export function quotaFallbackTarget(
  primary: QuotaProvider,
  nowMs: number = Date.now(),
): QuotaFallbackProvider | null {
  const fallback = readQuotaFallbackProvider();
  if (fallback === null || fallback === primary) return null;
  if (!isFallbackAvailable(fallback)) return null;
  if (isQuotaCooldownHolding(fallback, nowMs)) return null;
  return fallback;
}

interface RoutedProvider {
  provider: SelectableProvider;
  fallbackFrom: SelectableProvider | null;
}

function applyQuotaFallback(primary: SelectableProvider, nowMs: number = Date.now()): RoutedProvider {
  if (!isHeldForQuota(primary, nowMs)) return { provider: primary, fallbackFrom: null };
  const fallback = quotaFallbackTarget(primary, nowMs);
  return fallback === null
    ? { provider: primary, fallbackFrom: null }
    : { provider: fallback, fallbackFrom: primary };
}

type QuotaFallbackState = 'primary' | 'fallback' | 'probing' | 'blocked';

let quotaFallbackState: QuotaFallbackState = 'primary';

function noteQuotaFallbackTransition(primary: SelectableProvider, routed: RoutedProvider, nowMs: number): void {
  let next: QuotaFallbackState;
  if (routed.fallbackFrom != null) next = 'fallback';
  else if (isHeldForQuota(primary, nowMs)) next = 'blocked';
  else if (quotaBreakerOf(primary) !== null) next = 'probing';
  else next = 'primary';
  if (next === quotaFallbackState) return;
  quotaFallbackState = next;

  switch (next) {
    case 'fallback':
      if (routed.provider === 'claude') {
        logger.warn('SESSION', 'Primary cannot serve right now; memory runs on the Anthropic plan (Claude) until it recovers', {
          primary,
          fallback: routed.provider,
          window: quotaBreakerOf(primary)?.window ?? 'quota',
        });
      } else {
        logger.warn('SESSION', 'Primary in quota cooldown; dispatching to fallback', {
          primary,
          fallback: routed.provider,
        });
      }
      return;
    case 'probing':
      logger.info('SESSION', 'Primary quota cooldown elapsed; probing primary', { primary });
      return;
    case 'blocked': {
      const fallback = readQuotaFallbackProvider();
      if (fallback !== null && fallback !== primary && isQuotaCooldownHolding(fallback, nowMs)) {
        logger.warn('SESSION', 'Primary and fallback both in quota cooldown; capture waits until one clears', { primary, fallback });
      } else {
        logger.warn('SESSION', 'Primary in quota cooldown and the quota fallback cannot serve; capture waits until it clears', { primary, fallback });
      }
      return;
    }
    case 'primary':
      logger.info('SESSION', 'Primary recovered from quota cooldown', { primary });
      return;
  }
}

function selectWithQuotaFallback(primary: SelectableProvider): ProviderSelection {
  const nowMs = Date.now();
  const routed = applyQuotaFallback(primary, nowMs);
  if (readQuotaFallbackProvider() !== null) {
    noteQuotaFallbackTransition(primary, routed, nowMs);
  }
  return routed.fallbackFrom === null
    ? { provider: routed.provider }
    : { provider: routed.provider, fallbackFrom: routed.fallbackFrom };
}

export function resetQuotaFallbackStateForTesting(): void {
  quotaFallbackState = 'primary';
}

export function getSelectedProvider(): SelectableProvider {
  if (isCodexSelected()) return applyQuotaFallback('codex').provider;
  if (isOpenRouterSelected() && isOpenRouterUsable()) return applyQuotaFallback('openrouter').provider;
  if (isGeminiSelected() && isGeminiAvailable()) return applyQuotaFallback('gemini').provider;
  if (isOpenAICompatSelected() && isOpenAICompatAvailable()) return applyQuotaFallback('openai-compatible').provider;
  return applyQuotaFallback('claude').provider;
}

export function quotaServingProvider(held: QuotaProvider, nowMs: number = Date.now()): SelectableProvider | null {
  if (readQuotaFallbackProvider() === null) return null;
  const serving = getSelectedProvider();
  if (serving === held || isQuotaCooldownHolding(serving, nowMs)) return null;
  return serving;
}

setQuotaFallbackResolver(quotaServingProvider);
setUnservableProviderRouter(routeAroundUnservableProvider);

export function selectProviderForGenerator(): ProviderSelection {
  if (isCodexSelected()) return selectWithQuotaFallback('codex');
  if (isOpenRouterSelected() && isOpenRouterUsable()) return selectWithQuotaFallback('openrouter');
  if (isGeminiSelected() && isGeminiAvailable()) return selectWithQuotaFallback('gemini');
  if (isOpenAICompatSelected() && isOpenAICompatAvailable()) return selectWithQuotaFallback('openai-compatible');
  return selectWithQuotaFallback('claude');
}
