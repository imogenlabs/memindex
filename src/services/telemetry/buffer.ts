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
  records: SessionCompressedRecord[];
  windowStartTs: number;
  windowSeq: number;
}

interface ContextInjectedBucket {
  records: ContextInjectedRecord[];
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

function computeSessionCompressedRollup(
  bucket: SessionCompressedBucket,
  rollupReason: RollupReason
): Record<string, unknown> {
  const { records, windowStartTs, windowSeq } = bucket;
  const count = records.length;

  let totalTokensInput = 0;
  let totalTokensOutput = 0;
  let totalCostUsd = 0;
  let durationSum = 0;
  let durationCount = 0;
  let compressionSum = 0;
  let compressionCount = 0;
  let outcomesOk = 0;
  let outcomesError = 0;
  let outcomesAborted = 0;
  let outcomesAbortedDeadlineExceeded = 0;
  let outcomesInvalidOutput = 0;
  let observationsCreated = 0;
  let obsTypeBugfix = 0;
  let obsTypeDiscovery = 0;
  let obsTypeDecision = 0;
  let obsTypeRefactor = 0;
  let obsTypeOther = 0;
  const modelFrequency: Map<string, number> = new Map();
  const abortReasonFrequency: Map<string, number> = new Map();
  let lastIde: string | undefined;
  let lastProvider: string | undefined;
  let lastObservedModel: string | undefined;
  let lastObservedBilling: string | undefined;

  for (const r of records) {
    if (typeof r.tokens_input === 'number' && Number.isFinite(r.tokens_input)) {
      totalTokensInput += r.tokens_input;
    }
    if (typeof r.tokens_output === 'number' && Number.isFinite(r.tokens_output)) {
      totalTokensOutput += r.tokens_output;
    }
    if (typeof r.cost_usd === 'number' && Number.isFinite(r.cost_usd)) {
      totalCostUsd += r.cost_usd;
    }
    if (typeof r.duration_ms === 'number' && Number.isFinite(r.duration_ms)) {
      durationSum += r.duration_ms;
      durationCount++;
    }
    if (typeof r.compression_ms === 'number' && Number.isFinite(r.compression_ms)) {
      compressionSum += r.compression_ms;
      compressionCount++;
    }
    if (r.outcome === 'ok') outcomesOk++;
    else if (r.outcome === 'error') outcomesError++;
    else if (r.outcome === 'aborted') {
      outcomesAborted++;
      if (r.abort_reason === 'deadline_exceeded') outcomesAbortedDeadlineExceeded++;
    } else if (r.outcome === 'invalid_output') outcomesInvalidOutput++;

    if (typeof r.abort_reason === 'string' && r.abort_reason) {
      abortReasonFrequency.set(r.abort_reason, (abortReasonFrequency.get(r.abort_reason) ?? 0) + 1);
    }

    if (typeof r.model === 'string' && r.model) {
      modelFrequency.set(r.model, (modelFrequency.get(r.model) ?? 0) + 1);
    }
    if (typeof r.ide === 'string' && r.ide) lastIde = r.ide;
    if (typeof r.provider === 'string' && r.provider) lastProvider = r.provider;
    if (typeof r.observed_model === 'string' && r.observed_model) lastObservedModel = r.observed_model;
    if (typeof r.observed_billing === 'string' && r.observed_billing) lastObservedBilling = r.observed_billing;
    if (typeof r.count === 'number' && Number.isFinite(r.count)) {
      observationsCreated += r.count;
    }
    if (typeof r.obs_type_bugfix === 'number' && Number.isFinite(r.obs_type_bugfix)) {
      obsTypeBugfix += r.obs_type_bugfix;
    }
    if (typeof r.obs_type_discovery === 'number' && Number.isFinite(r.obs_type_discovery)) {
      obsTypeDiscovery += r.obs_type_discovery;
    }
    if (typeof r.obs_type_decision === 'number' && Number.isFinite(r.obs_type_decision)) {
      obsTypeDecision += r.obs_type_decision;
    }
    if (typeof r.obs_type_refactor === 'number' && Number.isFinite(r.obs_type_refactor)) {
      obsTypeRefactor += r.obs_type_refactor;
    }
    if (typeof r.obs_type_other === 'number' && Number.isFinite(r.obs_type_other)) {
      obsTypeOther += r.obs_type_other;
    }
  }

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
    outcomes_aborted_deadline_exceeded: outcomesAbortedDeadlineExceeded,
    outcomes_invalid_output: outcomesInvalidOutput,
    observations_created: observationsCreated,
    obs_type_bugfix: obsTypeBugfix,
    obs_type_discovery: obsTypeDiscovery,
    obs_type_decision: obsTypeDecision,
    obs_type_refactor: obsTypeRefactor,
    obs_type_other: obsTypeOther,
    window_start_ts: windowStartTs,
    rollup_reason: rollupReason,
    window_seq: windowSeq,
  };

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

  if (lastIde) rollup.ide = lastIde;
  if (lastProvider) rollup.provider = lastProvider;
  rollup.observed_model = lastObservedModel ?? 'unknown';
  rollup.observed_billing = lastObservedBilling ?? 'unknown';

  return rollup;
}

function computeContextInjectedRollup(
  bucket: ContextInjectedBucket
): Record<string, unknown> {
  const { records, windowStartTs } = bucket;
  const count = records.length;

  let totalTokens = 0;
  let tokenCount = 0;
  let outcomesOk = 0;
  let outcomesError = 0;
  let totalObservationsInjected = 0;
  let totalTokensSaved = 0;

  for (const r of records) {
    const t = r.tokens_injected;
    if (typeof t === 'number' && Number.isFinite(t)) {
      totalTokens += t;
      tokenCount++;
    }
    if (typeof r.observation_count === 'number' && Number.isFinite(r.observation_count)) {
      totalObservationsInjected += r.observation_count;
    }
    if (typeof r.tokens_saved_vs_naive === 'number' && Number.isFinite(r.tokens_saved_vs_naive)) {
      totalTokensSaved += r.tokens_saved_vs_naive;
    }
    if (r.outcome === 'ok') outcomesOk++;
    else if (r.outcome === 'error') outcomesError++;
  }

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
        bucket = { records: [], windowStartTs: now, windowSeq: 0 };
        sessionCompressedBuckets.set(sessionDbId, bucket);
      }
      bucket.records.push(props as SessionCompressedRecord);
    } else {
      if (!contextInjectedBucket) {
        contextInjectedBucket = { records: [], windowStartTs: now };
      }
      contextInjectedBucket.records.push(props as ContextInjectedRecord);
    }
  },

  flushSession(sessionDbId: number, reason: RollupReason): boolean {
    const bucket = sessionCompressedBuckets.get(sessionDbId);
    if (!bucket || bucket.records.length === 0) {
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
      const overCount = bucket.records.length >= SAFETY_MAX_RECORDS;
      if (!overAge && !overCount) continue;
      if (bucket.records.length === 0) continue;
      const rollup = computeSessionCompressedRollup(bucket, 'safety_flush');
      captureEvent('observer_turn_rollup', rollup);
      bucket.records = [];
      bucket.windowStartTs = now;
      bucket.windowSeq += 1;
    }
  },

  flush(): void {
    if (contextInjectedBucket && contextInjectedBucket.records.length > 0) {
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
