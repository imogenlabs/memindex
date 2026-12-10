import { HOOK_TIMEOUTS, getTimeout, hookProcessOverheadMs } from './hook-constants.js';

export const GEMINI_HOOK_TIMEOUT_MS = 30_000;

export const ANTIGRAVITY_HOOK_TIMEOUT_MS = 30_000;

export const SESSION_START_HOOK_LIMIT_MS: Readonly<Record<string, number>> = Object.freeze({
  'claude-code': 60_000,
  codex: 20_000,
  gemini: GEMINI_HOOK_TIMEOUT_MS,
  'antigravity-cli': ANTIGRAVITY_HOOK_TIMEOUT_MS,
  antigravity: ANTIGRAVITY_HOOK_TIMEOUT_MS,
});

export function serverSessionStartBudgetMs(host: string | undefined): number {
  const clientDefaultMs = getTimeout(HOOK_TIMEOUTS.API_REQUEST);
  if (host === undefined || !Object.hasOwn(SESSION_START_HOOK_LIMIT_MS, host)) return clientDefaultMs;
  const limitMs = SESSION_START_HOOK_LIMIT_MS[host];
  return Math.max(1_000, Math.min(clientDefaultMs, limitMs - hookProcessOverheadMs()));
}

/** One request budget per Gemini invocation, leaving time to persist held work. */
export function geminiHookDeadline(input: { platform?: string; hookDeadlineEpochMs?: number }): number | undefined {
  if (input.platform !== 'gemini') return undefined;
  return input.hookDeadlineEpochMs ??= Date.now() + serverSessionStartBudgetMs('gemini');
}
