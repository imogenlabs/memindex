import { SELECTABLE_PROVIDERS, type SelectableProvider } from '../../ui/provider-options.js';
import { hasCodexChatGptLogin } from './CodexAppServerClient.js';
import { CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS, getDependencyStatus, isDependencyStatusInCooldown } from '../../shared/dependency-health.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { paths } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { isGeminiAvailable } from './GeminiProvider.js';
import { isOpenRouterAvailable } from './OpenRouterProvider.js';
import { isOpenAICompatAvailable } from './OpenAICompatProvider.js';
import { providerNameFor } from '../../shared/note-writer-switches.js';
import { canClaudeServeAsFallback } from '../../shared/claude-fallback-readiness.js';
import type { ClaudeCredentialIdentity } from '../../shared/EnvManager.js';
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

export type { SelectableProvider } from '../../ui/provider-options.js';

export interface ProviderSelection {
  provider: SelectableProvider;
  fallbackFrom?: SelectableProvider | null;
}

export const QUOTA_FALLBACK_PROVIDERS = SELECTABLE_PROVIDERS;
export type QuotaFallbackProvider = typeof QUOTA_FALLBACK_PROVIDERS[number];

export { QUOTA_FALLBACK_OFF } from '../../ui/provider-options.js';

export function readQuotaFallbackProvider(): QuotaFallbackProvider | null {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const raw = String(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER ?? '').trim();
  if (raw === '') return 'claude';
  return (QUOTA_FALLBACK_PROVIDERS as readonly string[]).includes(raw) ? raw as QuotaFallbackProvider : null;
}

function isFallbackAvailable(provider: QuotaFallbackProvider): boolean {
  switch (provider) {
    case 'codex': {
      const setup = getDependencyStatus('codex_cli');
      return (!setup || !isDependencyStatusInCooldown(setup, CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS))
        && hasCodexChatGptLogin();
    }
    case 'gemini': return isGeminiAvailable();
    case 'openai-compatible': return isOpenAICompatAvailable();
    case 'claude': return canClaudeServeAsFallback();
    case 'openrouter': return isOpenRouterAvailable();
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
  capturedCredential?: ClaudeCredentialIdentity,
): QuotaFallbackProvider | null {
  const fallback = quotaFallbackTarget(provider);
  if (fallback === null) return null;
  recordQuotaExhausted(provider, message, window, undefined, profile, undefined, capturedCredential);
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
    case 'fallback': {
      // Name the primary that stopped and the provider now doing the work.
      // A Claude backup spends the owner's Anthropic account, so say that and
      // how to stop it.
      const names: Record<SelectableProvider, string> = { claude: 'Claude', gemini: 'Gemini', openrouter: 'OpenRouter', codex: 'Codex (your ChatGPT subscription)', 'openai-compatible': 'OpenAI-compatible' };
      const used = routed.provider === 'claude'
        ? 'the Anthropic plan (Claude), which spends your Anthropic account,'
        : names[routed.provider];
      logger.warn(
        'SESSION',
        `Primary (${names[primary]}) cannot serve right now; memory runs on ${used} until it recovers. To stop this, set MEMINDEX_QUOTA_FALLBACK_PROVIDER=off`,
        { primary, fallback: routed.provider, window: quotaBreakerOf(primary)?.window ?? 'quota' },
      );
      return;
    }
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

function configuredProvider(platformSource?: string): string {
  return providerNameFor(SettingsDefaultsManager.loadFromFile(paths.settings()), platformSource);
}

export function getSelectedProvider(platformSource?: string): SelectableProvider {
  const name = configuredProvider(platformSource);
  if (name === 'codex') return applyQuotaFallback('codex').provider;
  if (name === 'openrouter' && isOpenRouterAvailable()) return applyQuotaFallback('openrouter').provider;
  if (name === 'gemini' && isGeminiAvailable()) return applyQuotaFallback('gemini').provider;
  if (name === 'openai-compatible' && isOpenAICompatAvailable()) return applyQuotaFallback('openai-compatible').provider;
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

export function selectProviderForGenerator(platformSource?: string): ProviderSelection {
  const name = configuredProvider(platformSource);
  if (name === 'codex') return selectWithQuotaFallback('codex');
  if (name === 'openrouter' && isOpenRouterAvailable()) return selectWithQuotaFallback('openrouter');
  if (name === 'gemini' && isGeminiAvailable()) return selectWithQuotaFallback('gemini');
  if (name === 'openai-compatible' && isOpenAICompatAvailable()) return selectWithQuotaFallback('openai-compatible');
  return selectWithQuotaFallback('claude');
}
