import { redactText } from './error-scrub.js';

export const WORKER_FAILURE_REASONS = [
  'port_occupied_unknown', 'port_unbindable', 'worker_ownership_unverified',
  'recovery_budget_exhausted', 'worker_not_ready', 'worker_spawn_failed',
] as const;
export type WorkerFailureReason = typeof WORKER_FAILURE_REASONS[number];

export const ALLOWED_PROPERTY_KEYS: Set<string> = new Set([
  'version',
  'os',
  'os_version',
  'is_wsl',
  'arch',
  'runtime',
  'runtime_version',
  'node_version',
  'duration_ms',
  'outcome',
  'error_category',
  'locale',
  'is_ci',
  'endpoint',
  'ide',
  'provider',
  'runtime_mode',
  'trigger',
  'count',
  'has_summary',
  'is_update',
  'phase',
  'install_method',
  'interactive',
  'provider_source',
  'bun_version',
  'uv_version',
  'claude_code_version',
  'observation_count',
  'session_count',
  'timeline_depth_days',
  'has_session_summary',
  'obs_type_bugfix',
  'obs_type_discovery',
  'obs_type_decision',
  'obs_type_refactor',
  'obs_type_other',
  'tokens_injected',
  'tokens_saved_vs_naive',
  'mode',
  'search_strategy',
  'observation_type',
  'hook',
  'compression_ms',
  'tokens_input',
  'tokens_output',
  'compression_ratio',
  'model',
  'cost_usd',
  'endpoint_class',
  'db_observation_count',
  'db_session_count',
  'db_summary_count',
  'db_project_count',
  'db_size_mb',
  'install_age_days',
  'obs_count_7d',
  'obs_count_30d',
  'days_since_last_obs',
  'result_count',
  'chroma_available',
  'fallback_reason',
  'invalid_output_class',
  'consecutive_invalid_outputs',
  'respawn_triggered',
  'abort_reason',
  'previous_shutdown',
  'previous_uptime_seconds',
  'uptime_seconds',
  'shutdown_reason',
  'process_rss_mb',
  'heap_used_mb',
  'hook_type',
  'error_mode',
  'worker_failure_reason',
  'consecutive_failures',
  'threshold_tripped',
  'limit_window',
  'overage_status',
  'is_using_overage',
  'resets_in_minutes',
  'discovery_tokens',
  'read_tokens',
  'summary_count',
  'prompt_count',
  'project_count',
  'backfilled',
  'first_active_date',
  'session_completed_count',
  'session_failed_count',
  'sessions_claude_count',
  'sessions_codex_count',
  'sessions_gemini_count',
  'sessions_other_platform_count',
  'subagent_obs_count',
  'total_tokens_input',
  'total_tokens_output',
  'total_cost_usd',
  'avg_duration_ms',
  'avg_compression_ms',
  'outcomes_ok',
  'outcomes_error',
  'outcomes_aborted',
  'outcomes_aborted_deadline_exceeded',
  'outcomes_invalid_output',
  'top_model',
  'top_abort_reason',
  'observed_model',
  'observed_billing',
  'window_start_ts',
  'rollup_reason',
  'window_seq',
  'total_tokens',
  'avg_tokens',
  'skill_id',
  'skill_source',
  'skill_trigger',
  'observations_created',
  'total_observations_injected',
  'total_tokens_saved_vs_naive',
]);

const MAX_STRING_LENGTH = 200;

function copyAllowedProperties(
  props: Record<string, unknown>,
  scrubbed: Record<string, string | number | boolean>
): void {
  if (!props || typeof props !== 'object') return;
  for (const key of Object.keys(props)) {
    if (!ALLOWED_PROPERTY_KEYS.has(key)) continue;
    const value = props[key];
    if (key === 'worker_failure_reason'
      && !(WORKER_FAILURE_REASONS as readonly unknown[]).includes(value)) continue;
    if (typeof value === 'string') {
      const truncated = value.length > MAX_STRING_LENGTH ? value.slice(0, MAX_STRING_LENGTH) : value;
      scrubbed[key] = redactText(truncated);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      scrubbed[key] = value;
    } else if (typeof value === 'boolean') {
      scrubbed[key] = value;
    }
  }
}

export function scrubProperties(
  props: Record<string, unknown>
): Record<string, string | number | boolean> {
  const scrubbed: Record<string, string | number | boolean> = {};
  try {
    copyAllowedProperties(props, scrubbed);
  } catch {
  }
  return scrubbed;
}
