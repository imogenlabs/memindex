/**
 * The one provider-dispatch rule, shared by SessionRoutes (generator start)
 * and worker-service (getAiStatus) — previously duplicated in both.
 *
 * Semantics: openrouter wins when selected AND a key exists; else gemini when
 * selected AND a key exists; else openai-compatible when selected AND fully
 * configured; else claude (silent fall-through, unchanged).
 *
 * An openrouter setup left pointing at upstream claude-mem's retired hosted
 * memory service counts as having no usable config: it is never selected and
 * nothing is sent there. OpenRouterProvider logs the one notice saying so.
 *
 * Provider fallback (MEMINDEX_QUOTA_FALLBACK_PROVIDER, default 'claude' —
 * the Anthropic plan): while the selected provider's breaker holds because it
 * cannot serve (a spent allowance, a rate limit or over-capacity refusal that
 * outlasted its retries, an outage or repeated unusable replies — see
 * routeAroundUnservableProvider), every plain return is routed to the
 * fallback, provided it can serve (for Claude: a Claude login or key exists)
 * and is not itself held. Once the window elapses the primary is re-probed and
 * takes the work back. 'off' leaves dispatch waiting on the primary.
 */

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

/**
 * Every provider dispatch can name. `openai-compatible` is the generic
 * OpenAI-shaped endpoint provider (NVIDIA NIM and friends) — see
 * src/shared/openai-compat-presets.ts for why it is not folded into
 * openrouter.
 */
export type SelectableProvider = 'claude' | 'gemini' | 'openrouter' | 'codex' | 'openai-compatible';

/** A dispatch decision. */
export interface ProviderSelection {
  provider: SelectableProvider;
  /**
   * The provider this selection stands in for when the quota fallback routed
   * around it, else null. Optional so callers and test doubles that build a
   * selection by hand stay valid — read it loosely (`?? null`).
   */
  fallbackFrom?: SelectableProvider | null;
}

/**
 * Whether openrouter has a config dispatch may send to. A base URL on the
 * retired hosted memory service never counts, whatever key sits beside it:
 * OpenRouterProvider already refuses it and logs the one notice when it
 * resolves the config, and this guard keeps dispatch from ever choosing it
 * even if that resolution changes.
 */
function isOpenRouterUsable(): boolean {
  if (!isOpenRouterAvailable()) return false;
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const baseUrl = String(settings.MEMINDEX_OPENROUTER_BASE_URL ?? '').trim() || process.env.OPENROUTER_BASE_URL?.trim() || '';
  return !isRetiredHostedUrl(baseUrl);
}

/** What MEMINDEX_QUOTA_FALLBACK_PROVIDER may name. */
export const QUOTA_FALLBACK_PROVIDERS = ['claude', 'gemini', 'openrouter', 'openai-compatible'] as const;
export type QuotaFallbackProvider = typeof QUOTA_FALLBACK_PROVIDERS[number];

/** The MEMINDEX_QUOTA_FALLBACK_PROVIDER value that turns the fallback off. */
export const QUOTA_FALLBACK_OFF = 'off';

/**
 * The configured fallback, or null when it is turned off ('off') or the value
 * is unrecognised. Empty means the default, the Anthropic plan: settings files
 * written before it became the default persisted "" for "nothing chosen", and
 * those installs get the fallback too. Only an explicit 'off' opts out.
 */
export function readQuotaFallbackProvider(): QuotaFallbackProvider | null {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const raw = String(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER ?? '').trim();
  if (raw === '') return 'claude';
  return (QUOTA_FALLBACK_PROVIDERS as readonly string[]).includes(raw) ? raw as QuotaFallbackProvider : null;
}

/**
 * Whether a fallback has what it needs to run. Claude needs a Claude login or
 * key and a CLI that is not failing to start (canClaudeServeAsFallback);
 * without one, work waits on the primary as it always did.
 */
function isFallbackAvailable(provider: QuotaFallbackProvider): boolean {
  switch (provider) {
    case 'gemini': return isGeminiAvailable();
    case 'openai-compatible': return isOpenAICompatAvailable();
    case 'claude': return canClaudeServeAsFallback();
    case 'openrouter': return isOpenRouterUsable();
  }
}

/**
 * `provider`'s breaker when it is a quota hold on the account selected now: a
 * spent allowance or a rate limit that outlasted its retries. A refused
 * credential (an auth cooldown) is not one. Another provider cannot fix the
 * key, and its successes would clear the warning that says it is broken.
 */
function quotaBreakerOf(provider: SelectableProvider): QuotaCooldownState | null {
  const state = getQuotaCooldown(provider);
  return state && state.cause !== 'auth' && cooldownAppliesToCurrentAccount(state) ? state : null;
}

function isHeldForQuota(provider: SelectableProvider, nowMs: number): boolean {
  return quotaBreakerOf(provider) !== null && isQuotaCooldownHolding(provider, nowMs);
}

/**
 * Arm `provider`'s breaker because it cannot serve right now, when — and only
 * when — the fallback can take the work meanwhile. Returns that fallback, or
 * null with nothing armed (no fallback, it is the provider itself, or it
 * cannot serve), leaving the caller's usual handling in place.
 *
 * For failures that do not arm a breaker on their own: an outage or upstream
 * fault that outlived the provider's retries, a rate limit or over-capacity
 * refusal the session would otherwise wait out with Retry-After resumes, a
 * provider that keeps answering without usable output. The window is the
 * short throttle cooldown ('unavailable' / 'rate_limit'), after which the
 * primary is re-probed once and takes the work back when it answers.
 */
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

/**
 * Where work for `primary` may go while `primary` is held: the configured
 * fallback, when it is a different provider, can serve, and is not itself
 * withholding requests (for any reason). Null otherwise — including when
 * nothing is configured.
 *
 * Read-only: it never claims a probe. Keyed on the provider being routed
 * around, so a provider can never be offered as its own fallback.
 */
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

/**
 * The shared rule for every plain dispatch return: keep `primary` unless its
 * breaker holds for its quota AND the fallback can serve. When neither can,
 * this returns `primary`, and admission withholds it exactly as it does today.
 */
function applyQuotaFallback(primary: SelectableProvider, nowMs: number = Date.now()): RoutedProvider {
  if (!isHeldForQuota(primary, nowMs)) return { provider: primary, fallbackFrom: null };
  const fallback = quotaFallbackTarget(primary, nowMs);
  return fallback === null
    ? { provider: primary, fallbackFrom: null }
    : { provider: fallback, fallbackFrom: primary };
}

type QuotaFallbackState = 'primary' | 'fallback' | 'probing' | 'blocked';

/**
 * Last state logged by `selectProviderForGenerator`. Module-level because
 * dispatch runs on every generator start and on the Telegram wrap-up: the log
 * is one line per CHANGE, never one per call.
 */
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
      // Distinct from probing: nothing is being probed and nothing can take
      // the work. Name the real cause — the fallback may be held too, or it may
      // simply be unable to serve (no credentials, or equal to the primary).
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

/**
 * A selection for a caller about to send. The transition log is kept unless
 * the fallback is turned off.
 */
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

/** Test seam: forget the last logged quota-fallback state. */
export function resetQuotaFallbackStateForTesting(): void {
  quotaFallbackState = 'primary';
}

/**
 * Read-only dispatch, for diagnostics and status. A caller about to actually
 * send uses `selectProviderForGenerator`, which also logs fallback transitions.
 */
export function getSelectedProvider(): SelectableProvider {
  if (isCodexSelected()) return applyQuotaFallback('codex').provider;
  if (isOpenRouterSelected() && isOpenRouterUsable()) return applyQuotaFallback('openrouter').provider;
  if (isGeminiSelected() && isGeminiAvailable()) return applyQuotaFallback('gemini').provider;
  if (isOpenAICompatSelected() && isOpenAICompatAvailable()) return applyQuotaFallback('openai-compatible').provider;
  return applyQuotaFallback('claude').provider;
}

/**
 * Where memory capture runs while `held` is in a quota cooldown: the provider
 * dispatch is using, when that is a different one and not itself holding.
 * Null otherwise, and always null with the fallback turned off.
 *
 * Read by the session-start notice, through the mirrored cooldown. It asks
 * dispatch rather than `quotaFallbackTarget(held)` because the held provider
 * can be either one: after the fallback hits its own quota while the primary
 * has recovered, capture is back on the primary.
 *
 * Paused work does not need a resume of its own: the periodic sweep
 * (SessionRoutes.resumePendingSessions) paces itself on the provider dispatch
 * returns here, so it restarts quota-paused sessions on whichever provider can
 * take them.
 */
export function quotaServingProvider(held: QuotaProvider, nowMs: number = Date.now()): SelectableProvider | null {
  if (readQuotaFallbackProvider() === null) return null;
  const serving = getSelectedProvider();
  if (serving === held || isQuotaCooldownHolding(serving, nowMs)) return null;
  return serving;
}

// The session-start notice reads the serving provider from the mirrored
// cooldown in observer-health.json. See setQuotaFallbackResolver for why the
// answer is injected from here rather than imported there.
setQuotaFallbackResolver(quotaServingProvider);
setUnservableProviderRouter(routeAroundUnservableProvider);

/**
 * Dispatch for a caller that is about to start a generator. Same rule as
 * `getSelectedProvider`, plus the quota-fallback transition log.
 */
export function selectProviderForGenerator(): ProviderSelection {
  if (isCodexSelected()) return selectWithQuotaFallback('codex');
  if (isOpenRouterSelected() && isOpenRouterUsable()) return selectWithQuotaFallback('openrouter');
  if (isGeminiSelected() && isGeminiAvailable()) return selectWithQuotaFallback('gemini');
  if (isOpenAICompatSelected() && isOpenAICompatAvailable()) return selectWithQuotaFallback('openai-compatible');
  return selectWithQuotaFallback('claude');
}
