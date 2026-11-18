import { DEADLINE_EXCEEDED_CODE } from '../provider-errors.js';

export const CAPTURE_DISABLED_ABORT_REASON = 'capture_disabled';

export type NormalizedAbortReason =
  | 'idle'
  | 'shutdown'
  | 'overflow'
  | 'restart_guard'
  | 'quota'
  | 'rate_limit'
  | 'auth'
  | 'provider_switch'
  | 'output_retry'
  | 'drift'
  | typeof CAPTURE_DISABLED_ABORT_REASON
  | typeof DEADLINE_EXCEEDED_CODE
  | 'none';

export const PROVIDER_SWITCH_BOUNDARY_ABORT_REASON = 'provider_switch:boundary';

export function abortCategoryOf(reason: string | null | undefined): string {
  return (reason ?? '').split(':')[0];
}

export const PRESERVED_ABORT_CATEGORIES: ReadonlySet<string> = new Set([
  'quota',
  'rate_limit',
  'auth',
  'overflow',
  'provider_switch',
  'transport',
  'output_retry',
  'drift',
]);

export function normalizeAbortReason(reason: string | null | undefined): NormalizedAbortReason {
  if (reason === `transport:${DEADLINE_EXCEEDED_CODE}`) return DEADLINE_EXCEEDED_CODE;
  switch (abortCategoryOf(reason)) {
    case 'idle': return 'idle';
    case 'shutdown': return 'shutdown';
    case 'overflow': return 'overflow';
    case 'restart-guard': return 'restart_guard';
    case 'quota': return 'quota';
    case 'rate_limit': return 'rate_limit';
    case 'auth': return 'auth';
    case 'provider_switch': return 'provider_switch';
    case 'output_retry': return 'output_retry';
    case 'drift': return 'drift';
    case CAPTURE_DISABLED_ABORT_REASON: return CAPTURE_DISABLED_ABORT_REASON;
    default: return 'none';
  }
}
