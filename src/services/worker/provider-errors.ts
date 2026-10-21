export type ProviderErrorClass =
  | 'transient'
  | 'unrecoverable'
  | 'rate_limit'
  | 'quota_exhausted'
  | 'auth_invalid'
  | 'setup_required'
  | 'context_overflow'
  | (string & {});

export const DEADLINE_EXCEEDED_CODE = 'deadline_exceeded';

export const CODEX_COOLDOWN_REFUSAL_CODE = 'codex_cooldown_active';

export type PaidSendOutcome = 'refused_before_work' | 'ambiguous' | 'output_failure' | 'rejected';

export const PAID_SEND_BUDGET_EXHAUSTED_CODE = 'paid_send_budget_exhausted';

export { MAX_ERROR_BODY_BYTES, readCappedErrorBody } from '../../shared/capped-error-body.js';

export interface ProviderErrorDetail {
  code?: string;
  action?: string;
  url?: string;
  requestId?: string;
  executablePath?: string;
  clientAttemptId?: string;
  paidSendOutcome?: PaidSendOutcome;
  failedBeforeOutput?: boolean;
}

export class ClassifiedProviderError extends Error {
  readonly kind: ProviderErrorClass;
  readonly retryAfterMs?: number;
  readonly cause: unknown;
  readonly code?: string;
  readonly action?: string;
  readonly url?: string;
  readonly requestId?: string;
  readonly executablePath?: string;
  clientAttemptId?: string;
  paidSendOutcome?: PaidSendOutcome;
  failedBeforeOutput?: boolean;

  constructor(message: string, opts: {
    kind: ProviderErrorClass;
    cause: unknown;
    retryAfterMs?: number;
  } & ProviderErrorDetail) {
    super(message);
    this.name = 'ClassifiedProviderError';
    this.kind = opts.kind;
    this.cause = opts.cause;
    if (opts.retryAfterMs !== undefined) {
      this.retryAfterMs = opts.retryAfterMs;
    }
    if (opts.code !== undefined) {
      this.code = opts.code;
    }
    if (opts.action !== undefined) {
      this.action = opts.action;
    }
    if (opts.url !== undefined) {
      this.url = opts.url;
    }
    if (opts.requestId !== undefined) {
      this.requestId = opts.requestId;
    }
    if (opts.executablePath !== undefined) {
      this.executablePath = opts.executablePath;
    }
    if (opts.clientAttemptId !== undefined) {
      this.clientAttemptId = opts.clientAttemptId;
    }
    if (opts.paidSendOutcome !== undefined) {
      this.paidSendOutcome = opts.paidSendOutcome;
    }
    if (opts.failedBeforeOutput !== undefined) {
      this.failedBeforeOutput = opts.failedBeforeOutput;
    }
  }
}

export function rateLimitUntilNextKey(retryAfterMs: number, lastError: unknown): ClassifiedProviderError {
  const words = lastError instanceof Error ? lastError.message : String(lastError);
  return new ClassifiedProviderError(
    `${words}; another key in the pool frees in ${Math.ceil(retryAfterMs / 1000)}s`,
    { kind: 'rate_limit', retryAfterMs, cause: lastError },
  );
}

export function isClassified(err: unknown): err is ClassifiedProviderError {
  return err instanceof ClassifiedProviderError;
}

export function paidSendOutcomeOf(err: unknown): PaidSendOutcome {
  if (!isClassified(err)) return 'ambiguous';
  if (err.paidSendOutcome) return err.paidSendOutcome;
  if (err.kind === 'rate_limit') return 'refused_before_work';
  if (err.kind === 'transient') return 'ambiguous';
  return 'rejected';
}

export function describeProviderError(err: ClassifiedProviderError): string {
  return `${err.message}${err.action ? ' — ' + err.action : ''}${err.url ? ' ' + err.url : ''}${err.requestId ? ` (req ${err.requestId})` : ''}${err.clientAttemptId ? ` (client attempt ${err.clientAttemptId})` : ''}`;
}
