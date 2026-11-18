import { captureEvent } from './telemetry.js';

interface SessionCompressedRecord {
  tokens_input?: number;
  tokens_output?: number;
  cost_usd?: number;
  duration_ms?: number;
  compression_ms?: number;
  outcome?: string;
  model?: string;
  ide?: string;
  provider?: string;
  observed_model?: string;
  observed_billing?: string;
  count?: number;
  obs_type_bugfix?: number;
  obs_type_discovery?: number;
  obs_type_decision?: number;
  obs_type_refactor?: number;
  obs_type_other?: number;
  abort_reason?: string;
  [key: string]: unknown;
}

interface ContextInjectedRecord {
  tokens_injected?: number;
  outcome?: string;
  observation_count?: number;
  tokens_saved_vs_naive?: number;
  [key: string]: unknown;
}

interface SessionCompressedBucket {
  count: number;
  totals: ReturnType<typeof createSessionTotals>;
  windowStartTs: number;
  windowSeq: number;
}

interface ContextInjectedBucket {
  count: number;
  totalTokens: number;
  tokenCount: number;
  outcomesOk: number;
  outcomesError: number;
  totalObservationsInjected: number;
  totalTokensSaved: number;
  windowStartTs: number;
}

export type RollupReason = 'session_end' | 'worker_shutdown' | 'safety_flush';

const sessionCompressedBuckets: Map<number, SessionCompressedBucket> = new Map();
let contextInjectedBucket: ContextInjectedBucket | null = null;
let intervalHandle: ReturnType<typeof setInterval> | null = null;
let safetyHandle: ReturnType<typeof setInterval> | null = null;

const SAFETY_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const SAFETY_MAX_AGE_MS = 60 * 60 * 1000;
const SAFETY_MAX_RECORDS = 1000;

function createSessionTotals() {
  return {
    totalTokensInput: 0, totalTokensOutput: 0, totalCostUsd: 0,
    durationSum: 0, durationCount: 0, compressionSum: 0, compressionCount: 0,
    outcomesOk: 0, outcomesError: 0, outcomesAborted: 0,
    outcomesAbortedDeadlineExceeded: 0, outcomesInvalidOutput: 0,
    observationsCreated: 0, obsTypeBugfix: 0, obsTypeDiscovery: 0,
    obsTypeDecision: 0, obsTypeRefactor: 0, obsTypeOther: 0,
    modelFrequency: new Map<string, number>(),
    abortReasonFrequency: new Map<string, number>(),
    lastIde: undefined as string | undefined,
    lastProvider: undefined as string | undefined,
    lastObservedModel: undefined as string | undefined,
    lastObservedBilling: undefined as string | undefined,
  };
}

function addSessionCompressedRecord(bucket: SessionCompressedBucket, r: SessionCompressedRecord): void {
  bucket.count++;
  const totals = bucket.totals;
  if (typeof r.tokens_input === 'number' && Number.isFinite(r.tokens_input)) {
    totals.totalTokensInput += r.tokens_input;
  }
  if (typeof r.tokens_output === 'number' && Number.isFinite(r.tokens_output)) {
    totals.totalTokensOutput += r.tokens_output;
  }
  if (typeof r.cost_usd === 'number' && Number.isFinite(r.cost_usd)) {
    totals.totalCostUsd += r.cost_usd;
  }
  if (typeof r.duration_ms === 'number' && Number.isFinite(r.duration_ms)) {
    totals.durationSum += r.duration_ms;
    totals.durationCount++;
  }
  if (typeof r.compression_ms === 'number' && Number.isFinite(r.compression_ms)) {
    totals.compressionSum += r.compression_ms;
    totals.compressionCount++;
  }
  if (r.outcome === 'ok') totals.outcomesOk++;
  else if (r.outcome === 'error') totals.outcomesError++;
  else if (r.outcome === 'aborted') {
    totals.outcomesAborted++;
    if (r.abort_reason === 'deadline_exceeded') totals.outcomesAbortedDeadlineExceeded++;
  } else if (r.outcome === 'invalid_output') totals.outcomesInvalidOutput++;

  // abort_reason is a closed enum SessionRoutes already normalized; only
  // aborted turns carry it. Count it here for top_abort_reason below.
  if (typeof r.abort_reason === 'string' && r.abort_reason) {
    totals.abortReasonFrequency.set(r.abort_reason, (totals.abortReasonFrequency.get(r.abort_reason) ?? 0) + 1);
  }

  if (typeof r.model === 'string' && r.model) {
    totals.modelFrequency.set(r.model, (totals.modelFrequency.get(r.model) ?? 0) + 1);
  }
  // Provider/model/billing can change during a session. Preserve the last
  // nonempty value, including when later turns omit these fields.
  if (typeof r.ide === 'string' && r.ide) totals.lastIde = r.ide;
  if (typeof r.provider === 'string' && r.provider) totals.lastProvider = r.provider;
  if (typeof r.observed_model === 'string' && r.observed_model) totals.lastObservedModel = r.observed_model;
  if (typeof r.observed_billing === 'string' && r.observed_billing) totals.lastObservedBilling = r.observed_billing;
  // Generation-side observation volume. r.count is observations created in
  // this turn (NOT the rollup's turn count); sum it so the rollup carries
  // observations_created alongside total_cost_usd.
  if (typeof r.count === 'number' && Number.isFinite(r.count)) {
    totals.observationsCreated += r.count;
  }
  if (typeof r.obs_type_bugfix === 'number' && Number.isFinite(r.obs_type_bugfix)) {
    totals.obsTypeBugfix += r.obs_type_bugfix;
  }
  if (typeof r.obs_type_discovery === 'number' && Number.isFinite(r.obs_type_discovery)) {
    totals.obsTypeDiscovery += r.obs_type_discovery;
  }
  if (typeof r.obs_type_decision === 'number' && Number.isFinite(r.obs_type_decision)) {
    totals.obsTypeDecision += r.obs_type_decision;
  }
  if (typeof r.obs_type_refactor === 'number' && Number.isFinite(r.obs_type_refactor)) {
    totals.obsTypeRefactor += r.obs_type_refactor;
  }
  if (typeof r.obs_type_other === 'number' && Number.isFinite(r.obs_type_other)) {
    totals.obsTypeOther += r.obs_type_other;
  }
}

function computeSessionCompressedRollup(
  bucket: SessionCompressedBucket,
  rollupReason: RollupReason
): Record<string, unknown> {
  const { count, windowStartTs, windowSeq } = bucket;
  const {
    totalTokensInput, totalTokensOutput, totalCostUsd, durationSum, durationCount,
    compressionSum, compressionCount, outcomesOk, outcomesError, outcomesAborted,
    outcomesAbortedDeadlineExceeded, outcomesInvalidOutput, observationsCreated,
    obsTypeBugfix, obsTypeDiscovery, obsTypeDecision, obsTypeRefactor, obsTypeOther,
    modelFrequency, abortReasonFrequency, lastIde, lastProvider, lastObservedModel, lastObservedBilling,
  } = bucket.totals;

  const rollup: Record<string, unknown> = {
    count,
    total_tokens_input: totalTokensInput,
    total_tokens_output: totalTokensOutput,
    total_cost_usd: totalCostUsd,
    avg_duration_ms: durationCount > 0 ? durationSum / durationCount : 0,
    avg_compression_ms: compressionCount > 0 ? compressionSum / compressionCount : 0,
    outcomes_ok: outcomesOk,
    outcomes_error: outcomesError,
    outcomes_aborted: outcomesAborted,
    // Subset of outcomes_aborted: requests abandoned at the LLM deadline
    // (MEMINDEX_LLM_TIMEOUT_MS). Per-turn abort_reason does not survive the
    // rollup, and these are the aborts a backend may still have billed.
    outcomes_aborted_deadline_exceeded: outcomesAbortedDeadlineExceeded,
    outcomes_invalid_output: outcomesInvalidOutput,
    // Generation-side observation volume + type mix for the session. Lets
    // PostHog derive cost-per-observation (total_cost_usd / observations_created)
    // and observation-type-by-(top_)model directly from the rollup, instead of
    // the decaying legacy session_compressed stream.
    observations_created: observationsCreated,
    obs_type_bugfix: obsTypeBugfix,
    obs_type_discovery: obsTypeDiscovery,
    obs_type_decision: obsTypeDecision,
    obs_type_refactor: obsTypeRefactor,
    obs_type_other: obsTypeOther,
    window_start_ts: windowStartTs,
    // Phase 2: why this rollup was emitted (session_end | worker_shutdown |
    // safety_flush) and the partial-flush sequence number for long-lived
    // sessions that tripped a safety sweep.
    rollup_reason: rollupReason,
    window_seq: windowSeq,
  };

  // top_model: only present if at least one model string was recorded
  if (modelFrequency.size > 0) {
    let topModel = '';
    let topCount = 0;
    for (const [model, freq] of modelFrequency) {
      if (freq > topCount) {
        topCount = freq;
        topModel = model;
      }
    }
    rollup.top_model = topModel;
  }

  // top_abort_reason: only present when at least one turn aborted, so a clean
  // session carries no abort field at all (matches top_model's shape).
  if (abortReasonFrequency.size > 0) {
    let topAbortReason = '';
    let topAbortCount = 0;
    for (const [reason, freq] of abortReasonFrequency) {
      if (freq > topAbortCount) {
        topAbortCount = freq;
        topAbortReason = reason;
      }
    }
    rollup.top_abort_reason = topAbortReason;
  }

  // Source fields: only present if at least one record carried them (matches
  // top_model). Observed-session fields: always present so PostHog can filter
  // on 'unknown' explicitly rather than on a missing property.
  if (lastIde) rollup.ide = lastIde;
  if (lastProvider) rollup.provider = lastProvider;
  rollup.observed_model = lastObservedModel ?? 'unknown';
  rollup.observed_billing = lastObservedBilling ?? 'unknown';

  return rollup;
}

function createContextInjectedBucket(windowStartTs: number): ContextInjectedBucket {
  return {
    count: 0, totalTokens: 0, tokenCount: 0, outcomesOk: 0, outcomesError: 0,
    totalObservationsInjected: 0, totalTokensSaved: 0, windowStartTs,
  };
}

function addContextInjectedRecord(bucket: ContextInjectedBucket, r: ContextInjectedRecord): void {
  bucket.count++;
  // Callers spread ContextInjectStats which uses tokens_injected
  const t = r.tokens_injected;
  if (typeof t === 'number' && Number.isFinite(t)) {
    bucket.totalTokens += t;
    bucket.tokenCount++;
  }
  // Injection depth/economics. observation_count is how many observations
  // this injection served from the cache; tokens_saved_vs_naive its read-vs-
  // discovery savings. Summed so context-cache value (observations injected ×
  // cost/obs) is derivable from the rollup, not just legacy context_injected.
  if (typeof r.observation_count === 'number' && Number.isFinite(r.observation_count)) {
    bucket.totalObservationsInjected += r.observation_count;
  }
  if (typeof r.tokens_saved_vs_naive === 'number' && Number.isFinite(r.tokens_saved_vs_naive)) {
    bucket.totalTokensSaved += r.tokens_saved_vs_naive;
  }
  // Injection callers only ever emit 'ok' or 'error'. Tracking the split
  // keeps a window of 100% failed injections (zero tokens, all errors)
  // distinguishable from a window of zero-token successes.
  if (r.outcome === 'ok') bucket.outcomesOk++;
  else if (r.outcome === 'error') bucket.outcomesError++;
}

function computeContextInjectedRollup(bucket: ContextInjectedBucket): Record<string, unknown> {
  const { count, windowStartTs, totalTokens, tokenCount, outcomesOk, outcomesError,
    totalObservationsInjected, totalTokensSaved } = bucket;
  return {
    count,
    total_tokens: totalTokens,
    avg_tokens: tokenCount > 0 ? totalTokens / tokenCount : 0,
    total_observations_injected: totalObservationsInjected,
    total_tokens_saved_vs_naive: totalTokensSaved,
    outcomes_ok: outcomesOk,
    outcomes_error: outcomesError,
    window_start_ts: windowStartTs,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export const telemetryBuffer = {
  record(
    event: 'session_compressed' | 'context_injected',
    sessionDbId: number | null,
    props: Record<string, unknown>
  ): void {
    const now = Date.now();
    if (event === 'session_compressed') {
      if (typeof sessionDbId !== 'number') {
        return;
      }
      let bucket = sessionCompressedBuckets.get(sessionDbId);
      if (!bucket) {
        bucket = { count: 0, totals: createSessionTotals(), windowStartTs: now, windowSeq: 0 };
        sessionCompressedBuckets.set(sessionDbId, bucket);
      }
      addSessionCompressedRecord(bucket, props as SessionCompressedRecord);
    } else {
      if (!contextInjectedBucket) {
        contextInjectedBucket = createContextInjectedBucket(now);
      }
      addContextInjectedRecord(contextInjectedBucket, props as ContextInjectedRecord);
    }
  },

  flushSession(sessionDbId: number, reason: RollupReason): boolean {
    const bucket = sessionCompressedBuckets.get(sessionDbId);
    if (!bucket || bucket.count === 0) {
      sessionCompressedBuckets.delete(sessionDbId);
      return false;
    }
    const rollup = computeSessionCompressedRollup(bucket, reason);
    sessionCompressedBuckets.delete(sessionDbId);
    captureEvent('observer_turn_rollup', rollup);
    return true;
  },

  drainAllSessions(reason: RollupReason): void {
    for (const sessionDbId of Array.from(sessionCompressedBuckets.keys())) {
      telemetryBuffer.flushSession(sessionDbId, reason);
    }
  },

  safetyFlush(): void {
    const now = Date.now();
    for (const [sessionDbId, bucket] of Array.from(sessionCompressedBuckets.entries())) {
      const overAge = now - bucket.windowStartTs >= SAFETY_MAX_AGE_MS;
      const overCount = bucket.count >= SAFETY_MAX_RECORDS;
      if (!overAge && !overCount) continue;
      if (bucket.count === 0) continue;
      const rollup = computeSessionCompressedRollup(bucket, 'safety_flush');
      captureEvent('observer_turn_rollup', rollup);
      bucket.count = 0;
      bucket.totals = createSessionTotals();
      bucket.windowStartTs = now;
      bucket.windowSeq += 1;
    }
  },

  flush(): void {
    if (contextInjectedBucket && contextInjectedBucket.count > 0) {
      const rollup = computeContextInjectedRollup(contextInjectedBucket);
      contextInjectedBucket = null;
      captureEvent('context_injected_rollup', rollup);
    }
  },

  start(intervalMs: number = 5 * 60 * 1000): void {
    if (intervalHandle === null) {
      intervalHandle = setInterval(() => {
        telemetryBuffer.flush();
      }, intervalMs);
      if (intervalHandle && typeof (intervalHandle as NodeJS.Timeout).unref === 'function') {
        (intervalHandle as NodeJS.Timeout).unref();
      }
    }
    if (safetyHandle === null) {
      safetyHandle = setInterval(() => {
        telemetryBuffer.safetyFlush();
      }, SAFETY_SWEEP_INTERVAL_MS);
      if (safetyHandle && typeof (safetyHandle as NodeJS.Timeout).unref === 'function') {
        (safetyHandle as NodeJS.Timeout).unref();
      }
    }
  },

  stop(): void {
    if (intervalHandle !== null) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
    if (safetyHandle !== null) {
      clearInterval(safetyHandle);
      safetyHandle = null;
    }
  },

  __resetForTests(): void {
    if (intervalHandle !== null) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
    if (safetyHandle !== null) {
      clearInterval(safetyHandle);
      safetyHandle = null;
    }
    sessionCompressedBuckets.clear();
    contextInjectedBucket = null;
  },

  __activeSessionBucketCount(): number {
    return sessionCompressedBuckets.size;
  },
};
