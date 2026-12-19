import { HOOK_TIMEOUTS, getTimeout, hookProcessOverheadMs } from './hook-constants.js';
import type { WorkerFallbackOptions } from './worker-utils.js';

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

/**
 * Antigravity starts a hook and carries on without waiting for it, so a hook
 * that waits on a booting worker only piles up as a live process. These hooks
 * get this much time to reach the worker, then give up and report the outage.
 */
export const UNWAITED_HOOK_WORKER_BUDGET_MS = 1_200;

export function isUnwaitedHookHost(platform: string | undefined): boolean {
  return platform === 'antigravity-cli' || platform === 'antigravity';
}

/** One worker deadline per hook run for hosts that do not wait for hooks. */
export function unwaitedHookDeadline(
  input: { platform?: string; hookDeadlineEpochMs?: number },
  startedAtEpochMs: number = Date.now(),
): number | undefined {
  if (!isUnwaitedHookHost(input.platform)) return undefined;
  return input.hookDeadlineEpochMs ??= startedAtEpochMs + UNWAITED_HOOK_WORKER_BUDGET_MS;
}

/** Short worker budget that still counts a failed attempt toward the outage notice. */
export function unwaitedHookWorkerOptions(deadlineEpochMs: number): WorkerFallbackOptions {
  const leftMs = Math.max(0, deadlineEpochMs - Date.now());
  return {
    deadlineEpochMs,
    workerStartupTimeoutMs: leftMs,
    timeoutMs: Math.max(1, leftMs),
    reportOutage: true,
  };
}
