import {
  ClassifiedProviderError,
  DEADLINE_EXCEEDED_CODE,
  PAID_SEND_BUDGET_EXHAUSTED_CODE,
  isClassified,
  paidSendOutcomeOf,
} from './provider-errors.js';
import type { PaidSendBudget } from './paid-send-budget.js';
import { logger } from '../../utils/logger.js';
import { DEFAULT_LLM_TIMEOUT_MS, SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { FIELD_OPTIMIZE_TIMEOUT_MS } from './field-optimizer.js';

const IMF_FIXDATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const RFC850_DATE = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2}(?:\d{2})? \d{2}:\d{2}:\d{2} GMT$/;
const ASCTIME_DATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/;

export function parseRetryAfterMs(value: string | null): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const milliseconds = Number(text) * 1000;
    return Number.isFinite(milliseconds) ? Math.floor(milliseconds) : undefined;
  }
  if (![IMF_FIXDATE, RFC850_DATE, ASCTIME_DATE].some((form) => form.test(text))) return undefined;
  const dateMs = Date.parse(text);
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? delta : 0;
  }
  return undefined;
}

export interface RetryOptions {
  maxRetries?: number;
  perAttemptTimeoutMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  label?: string;
  abortSignal?: AbortSignal;
  nonRetryableKinds?: readonly string[];
  paidSendBudget?: PaidSendBudget;
  clientAttemptId?: string;
  attemptDeadlineOwnedByCaller?: boolean;
  retryBeforeOutput?: boolean;
}

export const MAX_RETRY_AFTER_MS = 60_000;

export const MAX_LLM_TIMEOUT_MS = 300_000;
const LLM_TIMEOUT_BOUNDS = { min: 500, max: MAX_LLM_TIMEOUT_MS } as const;

function parseTimeoutMs(raw: unknown, keyName: string, fallbackMs: number): number {
  if (!raw) return fallbackMs;
  const trimmed = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (
    Number.isFinite(parsed)
    && parsed >= LLM_TIMEOUT_BOUNDS.min
    && parsed <= LLM_TIMEOUT_BOUNDS.max
  ) {
    return parsed;
  }
  logger.warn('SDK', `Invalid ${keyName}, using default`, {
    value: raw,
    min: LLM_TIMEOUT_BOUNDS.min,
    max: LLM_TIMEOUT_BOUNDS.max,
  });
  return fallbackMs;
}

export function resolveLlmTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
  settingsPath: string = USER_SETTINGS_PATH,
): number {
  const raw = env.MEMINDEX_LLM_TIMEOUT_MS
    ?? SettingsDefaultsManager.loadFromFile(settingsPath, false).MEMINDEX_LLM_TIMEOUT_MS;
  return parseTimeoutMs(raw, 'MEMINDEX_LLM_TIMEOUT_MS', DEFAULT_LLM_TIMEOUT_MS);
}

function llmTimeoutRemedy(): string {
  return process.env.MEMINDEX_LLM_TIMEOUT_MS === undefined
    ? `Raise MEMINDEX_LLM_TIMEOUT_MS in ~/.memindex/settings.json (up to ${LLM_TIMEOUT_BOUNDS.max}) if the backend is simply slow.`
    : `Raise MEMINDEX_LLM_TIMEOUT_MS (up to ${LLM_TIMEOUT_BOUNDS.max}) if the backend is simply slow. `
      + 'It is set in your environment, which overrides ~/.memindex/settings.json, so change it there.';
}

export function resolveFieldOptimizeTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
  settingsPath: string = USER_SETTINGS_PATH,
): number {
  const raw = env.MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS
    ?? SettingsDefaultsManager.loadFromFile(settingsPath, false).MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS;
  return parseTimeoutMs(raw, 'MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS', FIELD_OPTIMIZE_TIMEOUT_MS);
}

const lastWarnedOptionalIntByKey = new Map<string, string>();

/**
 * Parse an optional positive whole-integer setting (env or settings.json).
 * Unset or empty string returns undefined (no cap, no warning). Any other
 * non-positive or non-integer value warns once per value and returns undefined.
 */
function parseOptionalPositiveInt(raw: unknown, settingName: string): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    const shown = JSON.stringify(raw);
    if (lastWarnedOptionalIntByKey.get(settingName) !== shown) {
      lastWarnedOptionalIntByKey.set(settingName, shown);
      logger.warn('SDK', `Ignoring ${settingName} ${shown}: use a positive whole number; leaving uncapped`);
    }
    return undefined;
  }
  const trimmed = String(raw).trim();
  if (trimmed === '') return undefined;
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  const shown = JSON.stringify(trimmed);
  if (lastWarnedOptionalIntByKey.get(settingName) !== shown) {
    lastWarnedOptionalIntByKey.set(settingName, shown);
    logger.warn('SDK', `Ignoring ${settingName} ${shown}: use a positive whole number; leaving uncapped`);
  }
  return undefined;
}

/**
 * Optional streaming thinking-token cap (cumulative `estimated_tokens`) for
 * Claude oversized-field condense calls (#6503). Unset by default until backed
 * by measurements. Env overrides settings.json.
 */
export function resolveFieldCondenseMaxThinkingTokens(
  env: NodeJS.ProcessEnv = process.env,
  settingsPath: string = USER_SETTINGS_PATH,
): number | undefined {
  const raw: unknown = env.MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS
    ?? SettingsDefaultsManager.loadFromFile(settingsPath, false).MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS;
  return parseOptionalPositiveInt(raw, 'MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS');
}

/**
 * Optional streaming reply-character cap (cumulative `text_delta` chars) for
 * Claude oversized-field condense calls (#6503). Kept separate from the
 * thinking budget and unset by default until backed by measurements. Env
 * overrides settings.json.
 */
export function resolveFieldCondenseMaxReplyChars(
  env: NodeJS.ProcessEnv = process.env,
  settingsPath: string = USER_SETTINGS_PATH,
): number | undefined {
  const raw: unknown = env.MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS
    ?? SettingsDefaultsManager.loadFromFile(settingsPath, false).MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS;
  return parseOptionalPositiveInt(raw, 'MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS');
}

const DEFAULT_OPTIONS: Required<Pick<RetryOptions, 'maxRetries' | 'baseDelayMs' | 'maxDelayMs'>> = {
  maxRetries: 2,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
};

export function isRetryableKind(err: unknown, nonRetryableKinds?: readonly string[]): boolean {
  if (isClassified(err) && nonRetryableKinds?.includes(err.kind)) return false;
  return paidSendOutcomeOf(err) === 'refused_before_work';
}

function isRetryableBeforeOutput(err: unknown, options: RetryOptions, alreadyRetriedBeforeOutput: boolean): boolean {
  if (!options.retryBeforeOutput || alreadyRetriedBeforeOutput) return false;
  if (options.abortSignal?.aborted) return false;
  if (!isClassified(err) || err.failedBeforeOutput !== true) return false;
  if (paidSendOutcomeOf(err) !== 'ambiguous') return false;
  return options.paidSendBudget ? options.paidSendBudget.hasRemainingPaidSend() : true;
}

export function computeBackoffMs(attempt: number, opts: { baseDelayMs: number; maxDelayMs: number }): number {
  const exponential = Math.min(opts.baseDelayMs * Math.pow(2, attempt), opts.maxDelayMs);
  return Math.floor(exponential * (0.5 + Math.random() * 0.5));
}

export async function withRetry<T>(
  fn: (attemptSignal: AbortSignal) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const opts = {
    ...DEFAULT_OPTIONS,
    ...options,
    perAttemptTimeoutMs: options.perAttemptTimeoutMs ?? resolveLlmTimeoutMs(),
  };
  let lastError: unknown;

  const budget = options.paidSendBudget;
  const clientAttemptId = options.clientAttemptId ?? budget?.clientAttemptId;
  let retriedBeforeOutput = false;

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    if (options.abortSignal?.aborted) {
      throw new Error('Aborted');
    }
    if (budget && !budget.hasRemainingPaidSend()) {
      throw new ClassifiedProviderError(
        `${opts.label ?? 'Request'} not sent: this batch already made ${budget.spentPaidSends} paid sends`,
        {
          kind: 'transient',
          code: PAID_SEND_BUDGET_EXHAUSTED_CODE,
          paidSendOutcome: 'rejected',
          cause: null,
          ...(clientAttemptId ? { clientAttemptId } : {}),
        },
      );
    }

    const attemptController = new AbortController();
    let deadlineExpired = false;
    const timeoutHandle = options.attemptDeadlineOwnedByCaller ? undefined : setTimeout(() => {
      deadlineExpired = true;
      attemptController.abort();
    }, opts.perAttemptTimeoutMs);
    const onExternalAbort = () => attemptController.abort();
    options.abortSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      budget?.reservePaidSend();
      const result = await fn(attemptController.signal);
      budget?.recordPaidSend();
      return result;
    } catch (err: unknown) {
      lastError = err;
      if (isClassified(err) && clientAttemptId && !err.clientAttemptId) {
        err.clientAttemptId = clientAttemptId;
      }

      if (deadlineExpired) {
        budget?.recordPaidSend();
        throw new ClassifiedProviderError(
          `${opts.label ?? 'Request'} exceeded the ${opts.perAttemptTimeoutMs}ms per-attempt deadline.`,
          {
            kind: 'transient',
            code: DEADLINE_EXCEEDED_CODE,
            paidSendOutcome: 'ambiguous',
            action: llmTimeoutRemedy(),
            cause: err,
            ...(clientAttemptId ? { clientAttemptId } : {}),
          },
        );
      }

      const outcome = paidSendOutcomeOf(err);
      if (outcome !== 'refused_before_work' && outcome !== 'rejected') {
        budget?.recordPaidSend();
      } else budget?.releaseUnspentReservation();

      if (options.abortSignal?.aborted && !isClassified(err)) {
        throw new Error('Aborted', { cause: err });
      }

      const retryableInPlace = isRetryableKind(err, options.nonRetryableKinds);
      const resendBeforeOutput = !retryableInPlace && isRetryableBeforeOutput(err, options, retriedBeforeOutput);
      if (!retryableInPlace && !resendBeforeOutput) {
        throw err;
      }

      if (attempt === opts.maxRetries) {
        throw err;
      }
      if (resendBeforeOutput) retriedBeforeOutput = true;

      const delayMs = isClassified(err) && err.retryAfterMs !== undefined
        ? Math.min(Math.max(err.retryAfterMs, 0), MAX_RETRY_AFTER_MS)
        : computeBackoffMs(attempt, { baseDelayMs: opts.baseDelayMs, maxDelayMs: opts.maxDelayMs });

      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn('SDK', `Retrying ${opts.label ?? 'fetch'} after ${delayMs}ms (attempt ${attempt + 1}/${opts.maxRetries})`, {
        kind: isClassified(err) ? err.kind : 'unclassified',
        outcome,
        ...(clientAttemptId ? { clientAttemptId } : {}),
        message: errMsg.substring(0, 200),
      });
      await new Promise<void>((resolve, reject) => {
        const signal = options.abortSignal;
        if (signal?.aborted) {
          reject(new Error('Aborted'));
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, delayMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('Aborted'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    } finally {
      clearTimeout(timeoutHandle);
      options.abortSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  throw lastError ?? new Error('withRetry exited without an attempt (maxRetries < 0)');
}
