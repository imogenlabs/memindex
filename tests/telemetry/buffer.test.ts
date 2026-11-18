import { removeTree } from '../../src/shared/safe-remove.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { postHogCaptureCalls } from '../preload';
import { __resetTelemetryForTests } from '../../src/services/telemetry/telemetry';
import { telemetryBuffer } from '../../src/services/telemetry/buffer';

let tempDir: string;
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'MEMINDEX_DATA_DIR',
  'MEMINDEX_TELEMETRY',
  'MEMINDEX_TELEMETRY_KEY',
  'MEMINDEX_TELEMETRY_DEBUG',
  'DO_NOT_TRACK',
];

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = mkdtempSync(join(tmpdir(), 'memindex-buffer-test-'));
  process.env.MEMINDEX_DATA_DIR = tempDir;
  process.env.MEMINDEX_TELEMETRY = '1';
  process.env.MEMINDEX_TELEMETRY_KEY = 'phc_test_key_for_tests';
  delete process.env.MEMINDEX_TELEMETRY_DEBUG;
  delete process.env.DO_NOT_TRACK;
  __resetTelemetryForTests();
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  removeTree(tempDir, tmpdir());
  telemetryBuffer.__resetForTests();
  __resetTelemetryForTests();
});

beforeEach(() => {
  postHogCaptureCalls.length = 0;
  telemetryBuffer.__resetForTests();
});

afterEach(() => {
  telemetryBuffer.__resetForTests();
});

describe('flushSession() — observer_turn_rollup', () => {
  it('emits exactly ONE rollup for N records of one session with correct sums and rollup_reason', () => {
    const SID = 42;
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'ok',
      tokens_input: 1000,
      tokens_output: 200,
      cost_usd: 0.01,
      duration_ms: 800,
      compression_ms: 400,
      model: 'claude-sonnet-4-5',
    });
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'ok',
      tokens_input: 2000,
      tokens_output: 300,
      cost_usd: 0.02,
      duration_ms: 1200,
      compression_ms: 600,
      model: 'claude-sonnet-4-5',
    });
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'error',
      tokens_input: 500,
      tokens_output: 100,
      cost_usd: 0.005,
      duration_ms: 300,
      model: 'claude-haiku-3-5',
    });

    const emitted = telemetryBuffer.flushSession(SID, 'session_end');
    expect(emitted).toBe(true);

    expect(postHogCaptureCalls.length).toBe(1);
    const call = postHogCaptureCalls[0] as { event: string; properties: Record<string, unknown> };
    expect(call.event).toBe('observer_turn_rollup');

    const p = call.properties;
    expect(p.count).toBe(3);
    expect(p.total_tokens_input).toBe(3500);
    expect(p.total_tokens_output).toBe(600);
    expect(p.total_cost_usd).toBeCloseTo(0.035, 6);
    expect(p.avg_duration_ms).toBeCloseTo(2300 / 3, 4);
    expect(p.avg_compression_ms).toBe(500);
    expect(p.outcomes_ok).toBe(2);
    expect(p.outcomes_error).toBe(1);
    expect(p.outcomes_aborted).toBe(0);
    expect(p.outcomes_invalid_output).toBe(0);
    expect(p.top_model).toBe('claude-sonnet-4-5');
    expect(typeof p.window_start_ts).toBe('number');
    expect(p.window_start_ts).toBeGreaterThan(0);
    expect(p.rollup_reason).toBe('session_end');
    expect(p.window_seq).toBe(0);
    expect(p.sessionDbId).toBeUndefined();
  });

  it('sums generation-side observation volume and obs_type_* across the session', () => {
    const SID = 7;
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'ok', cost_usd: 0.04, count: 5,
      obs_type_bugfix: 2, obs_type_discovery: 1, obs_type_decision: 0,
      obs_type_refactor: 1, obs_type_other: 1,
    });
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'ok', cost_usd: 0.06, count: 3,
      obs_type_bugfix: 0, obs_type_discovery: 2, obs_type_decision: 1,
      obs_type_refactor: 0, obs_type_other: 0,
    });

    expect(telemetryBuffer.flushSession(SID, 'session_end')).toBe(true);
    expect(postHogCaptureCalls.length).toBe(1);
    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;

    expect(p.count).toBe(2);
    expect(p.observations_created).toBe(8);
    expect(p.total_cost_usd).toBeCloseTo(0.1, 6);
    expect((p.total_cost_usd as number) / (p.observations_created as number)).toBeCloseTo(0.0125, 6);
    expect(p.obs_type_bugfix).toBe(2);
    expect(p.obs_type_discovery).toBe(3);
    expect(p.obs_type_decision).toBe(1);
    expect(p.obs_type_refactor).toBe(1);
    expect(p.obs_type_other).toBe(1);
  });

  it('covers all outcome buckets correctly', () => {
    const SID = 7;
    telemetryBuffer.record('session_compressed', SID, { outcome: 'ok' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'aborted' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'invalid_output' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'error' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'ok' });

    telemetryBuffer.flushSession(SID, 'session_end');

    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.count).toBe(5);
    expect(p.outcomes_ok).toBe(2);
    expect(p.outcomes_error).toBe(1);
    expect(p.outcomes_aborted).toBe(1);
    expect(p.outcomes_invalid_output).toBe(1);
    expect(p.outcomes_aborted_deadline_exceeded).toBe(0);
  });

  it('counts deadline aborts as a subset of outcomes_aborted', () => {
    const SID = 8;
    telemetryBuffer.record('session_compressed', SID, { outcome: 'aborted', abort_reason: 'deadline_exceeded' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'aborted', abort_reason: 'deadline_exceeded' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'aborted', abort_reason: 'idle' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'ok' });

    telemetryBuffer.flushSession(SID, 'session_end');

    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.outcomes_aborted).toBe(3);
    expect(p.outcomes_aborted_deadline_exceeded).toBe(2);
    expect(p.outcomes_ok).toBe(1);
  });

  it('omits top_model when no model strings are recorded', () => {
    const SID = 9;
    telemetryBuffer.record('session_compressed', SID, { outcome: 'error' });
    telemetryBuffer.flushSession(SID, 'session_end');

    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.top_model).toBeUndefined();
  });

  it('names the dominant abort_reason among aborted turns as top_abort_reason (#4150)', () => {
    const SID = 11;
    telemetryBuffer.record('session_compressed', SID, { outcome: 'aborted', abort_reason: 'auth' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'ok' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'aborted', abort_reason: 'idle' });
    telemetryBuffer.record('session_compressed', SID, { outcome: 'aborted', abort_reason: 'auth' });
    telemetryBuffer.flushSession(SID, 'session_end');

    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.outcomes_aborted).toBe(3);
    expect(p.top_abort_reason).toBe('auth');
  });

  it('omits top_abort_reason when no turn aborted', () => {
    const SID = 12;
    telemetryBuffer.record('session_compressed', SID, { outcome: 'ok' });
    telemetryBuffer.flushSession(SID, 'session_end');

    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.top_abort_reason).toBeUndefined();
  });

  it('carries last-seen ide, provider, observed_model, observed_billing on the rollup', () => {
    const SID = 10;
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'ok',
      ide: 'claude-code',
      provider: 'claude',
      observed_model: 'claude-fable-5-1',
      observed_billing: 'max',
      hook: 'ingest',
    });
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'ok',
      ide: 'claude-code',
      provider: 'claude',
      observed_model: 'claude-fable-5-1',
      observed_billing: 'max',
      hook: 'summarize',
    });
    telemetryBuffer.flushSession(SID, 'session_end');

    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.ide).toBe('claude-code');
    expect(p.provider).toBe('claude');
    expect(p.observed_model).toBe('claude-fable-5-1');
    expect(p.observed_billing).toBe('max');
    expect(p.hook).toBeUndefined();
  });

  it('defaults observed_* to "unknown" and omits ide/provider when no record had them', () => {
    const SID = 11;
    telemetryBuffer.record('session_compressed', SID, { outcome: 'error' });
    telemetryBuffer.flushSession(SID, 'session_end');

    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.observed_model).toBe('unknown');
    expect(p.observed_billing).toBe('unknown');
    expect(p.ide).toBeUndefined();
    expect(p.provider).toBeUndefined();
  });

  it('uses last-seen semantics: a later record overrides an earlier one, and empty/missing values do not clobber', () => {
    const SID = 12;
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'ok',
      ide: 'cursor',
      provider: 'openrouter',
      observed_model: 'claude-sonnet-4-5',
      observed_billing: 'pro',
    });
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'ok',
      observed_model: 'claude-fable-5-1',
      observed_billing: 'max',
    });
    telemetryBuffer.record('session_compressed', SID, {
      outcome: 'aborted',
      observed_model: '',
      observed_billing: undefined,
    });
    telemetryBuffer.flushSession(SID, 'session_end');

    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.ide).toBe('cursor');
    expect(p.provider).toBe('openrouter');
    expect(p.observed_model).toBe('claude-fable-5-1');
    expect(p.observed_billing).toBe('max');
  });

  it('two sessions accumulate independently and each emits its own rollup', () => {
    const A = 100;
    const B = 200;
    telemetryBuffer.record('session_compressed', A, { outcome: 'ok', tokens_input: 10 });
    telemetryBuffer.record('session_compressed', B, { outcome: 'error', tokens_input: 999 });
    telemetryBuffer.record('session_compressed', A, { outcome: 'ok', tokens_input: 20 });

    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(2);

    telemetryBuffer.flushSession(A, 'session_end');
    expect(postHogCaptureCalls.length).toBe(1);
    let p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.count).toBe(2);
    expect(p.total_tokens_input).toBe(30);
    expect(p.outcomes_ok).toBe(2);
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(1);

    telemetryBuffer.flushSession(B, 'session_end');
    expect(postHogCaptureCalls.length).toBe(2);
    p = (postHogCaptureCalls[1] as { properties: Record<string, unknown> }).properties;
    expect(p.count).toBe(1);
    expect(p.total_tokens_input).toBe(999);
    expect(p.outcomes_error).toBe(1);
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(0);
  });

  it('re-flush of an already-flushed (absent) session is a safe no-op', () => {
    const SID = 55;
    telemetryBuffer.record('session_compressed', SID, { outcome: 'ok' });

    expect(telemetryBuffer.flushSession(SID, 'session_end')).toBe(true);
    expect(postHogCaptureCalls.length).toBe(1);

    expect(telemetryBuffer.flushSession(SID, 'session_end')).toBe(false);
    expect(postHogCaptureCalls.length).toBe(1);

    expect(telemetryBuffer.flushSession(99999, 'session_end')).toBe(false);
    expect(postHogCaptureCalls.length).toBe(1);
  });

  it('drops a session_compressed record with a non-numeric session key', () => {
    // @ts-expect-error — exercising the runtime guard against a null key
    telemetryBuffer.record('session_compressed', null, { outcome: 'ok' });
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(0);
    telemetryBuffer.drainAllSessions('worker_shutdown');
    expect(postHogCaptureCalls.length).toBe(0);
  });
});

describe('drainAllSessions() — worker_shutdown', () => {
  it('flushes ALL active session buckets with rollup_reason worker_shutdown', () => {
    telemetryBuffer.record('session_compressed', 1, { outcome: 'ok' });
    telemetryBuffer.record('session_compressed', 2, { outcome: 'ok' });
    telemetryBuffer.record('session_compressed', 3, { outcome: 'error' });
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(3);

    telemetryBuffer.drainAllSessions('worker_shutdown');

    expect(postHogCaptureCalls.length).toBe(3);
    for (const c of postHogCaptureCalls) {
      const call = c as { event: string; properties: Record<string, unknown> };
      expect(call.event).toBe('observer_turn_rollup');
      expect(call.properties.rollup_reason).toBe('worker_shutdown');
    }
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(0);
  });

  it('is a no-op when there are no active sessions', () => {
    telemetryBuffer.drainAllSessions('worker_shutdown');
    expect(postHogCaptureCalls.length).toBe(0);
  });
});

describe('safetyFlush() — over-cap sessions', () => {
  it('emits a partial rollup for an over-count session, bumps window_seq, and re-arms the bucket', () => {
    const SID = 314;
    for (let i = 0; i < 1000; i++) {
      telemetryBuffer.record('session_compressed', SID, { outcome: 'ok', tokens_input: 1 });
    }

    telemetryBuffer.safetyFlush();

    expect(postHogCaptureCalls.length).toBe(1);
    const p = (postHogCaptureCalls[0] as { properties: Record<string, unknown> }).properties;
    expect(p.rollup_reason).toBe('safety_flush');
    expect(p.window_seq).toBe(0);
    expect(p.count).toBe(1000);
    expect(p.total_tokens_input).toBe(1000);

    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(1);

    telemetryBuffer.record('session_compressed', SID, { outcome: 'error' });
    telemetryBuffer.flushSession(SID, 'session_end');

    expect(postHogCaptureCalls.length).toBe(2);
    const p2 = (postHogCaptureCalls[1] as { properties: Record<string, unknown> }).properties;
    expect(p2.window_seq).toBe(1);
    expect(p2.rollup_reason).toBe('session_end');
    expect(p2.count).toBe(1);
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(0);
  });

  it('leaves under-cap sessions untouched', () => {
    telemetryBuffer.record('session_compressed', 1, { outcome: 'ok' });
    telemetryBuffer.safetyFlush();
    expect(postHogCaptureCalls.length).toBe(0);
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(1);
  });
});

describe('consent off ⇒ nothing sent', () => {
  it('emits no events when DO_NOT_TRACK forces consent off', () => {
    const prev = process.env.DO_NOT_TRACK;
    process.env.DO_NOT_TRACK = '1';
    __resetTelemetryForTests();
    try {
      telemetryBuffer.record('session_compressed', 1, { outcome: 'ok' });
      telemetryBuffer.flushSession(1, 'session_end');
      telemetryBuffer.record('session_compressed', 2, { outcome: 'ok' });
      telemetryBuffer.drainAllSessions('worker_shutdown');
      expect(postHogCaptureCalls.length).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.DO_NOT_TRACK;
      else process.env.DO_NOT_TRACK = prev;
      __resetTelemetryForTests();
    }
  });
});

describe('flush() — context_injected_rollup', () => {
  it('emits one rollup event with correct token sums and averages', () => {
    telemetryBuffer.record('context_injected', null, {
      outcome: 'ok', tokens_injected: 500, observation_count: 12, tokens_saved_vs_naive: 4000,
    });
    telemetryBuffer.record('context_injected', null, {
      outcome: 'ok', tokens_injected: 1500, observation_count: 30, tokens_saved_vs_naive: 11000,
    });
    telemetryBuffer.record('context_injected', null, { outcome: 'error' });

    telemetryBuffer.flush();

    expect(postHogCaptureCalls.length).toBe(1);
    const call = postHogCaptureCalls[0] as { event: string; properties: Record<string, unknown> };
    expect(call.event).toBe('context_injected_rollup');

    const p = call.properties;
    expect(p.count).toBe(3);
    expect(p.total_tokens).toBe(2000);
    expect(p.avg_tokens).toBe(1000);
    expect(p.total_observations_injected).toBe(42);
    expect(p.total_tokens_saved_vs_naive).toBe(15000);
    expect(p.outcomes_ok).toBe(2);
    expect(p.outcomes_error).toBe(1);
    expect(typeof p.window_start_ts).toBe('number');
  });

  it('does NOT flush per-session session_compressed buckets', () => {
    telemetryBuffer.record('session_compressed', 1, { outcome: 'ok' });
    telemetryBuffer.record('context_injected', null, { outcome: 'ok', tokens_injected: 100 });

    telemetryBuffer.flush();

    expect(postHogCaptureCalls.length).toBe(1);
    expect((postHogCaptureCalls[0] as { event: string }).event).toBe('context_injected_rollup');
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(1);
  });
});

describe('flush() — empty buckets', () => {
  it('emits no events when no records have been buffered', () => {
    telemetryBuffer.flush();
    expect(postHogCaptureCalls.length).toBe(0);
  });
});

describe('start() / stop() interval wiring', () => {
  it('is idempotent — calling start() twice does not create two intervals', async () => {
    telemetryBuffer.start(50);
    telemetryBuffer.start(50);

    telemetryBuffer.record('context_injected', null, { outcome: 'ok', tokens_injected: 1 });

    await new Promise(resolve => setTimeout(resolve, 80));

    telemetryBuffer.stop();

    expect(postHogCaptureCalls.length).toBe(1);
    expect((postHogCaptureCalls[0] as { event: string }).event).toBe('context_injected_rollup');
  });

  it('stop() clears the interval so no further auto-flushes occur', async () => {
    telemetryBuffer.start(30);
    telemetryBuffer.stop();

    telemetryBuffer.record('context_injected', null, { outcome: 'ok', tokens_injected: 1 });

    await new Promise(resolve => setTimeout(resolve, 60));

    expect(postHogCaptureCalls.length).toBe(0);

    telemetryBuffer.flush();
    expect(postHogCaptureCalls.length).toBe(1);
  });

  it('stop() does not flush — caller must drain explicitly', async () => {
    telemetryBuffer.start(100);
    telemetryBuffer.record('context_injected', null, { outcome: 'ok', tokens_injected: 1 });

    telemetryBuffer.stop();

    expect(postHogCaptureCalls.length).toBe(0);

    telemetryBuffer.flush();
    expect(postHogCaptureCalls.length).toBe(1);
  });
});

describe('incremental statistics retain rollup semantics', () => {
  const properties = (index: number) => (postHogCaptureCalls[index] as {
    properties: Record<string, unknown>;
  }).properties;

  it('counts finite samples separately for each session average, including zero', () => {
    telemetryBuffer.record('session_compressed', 1, { duration_ms: 0, compression_ms: 10, tokens_input: 4 });
    telemetryBuffer.record('session_compressed', 1, { duration_ms: NaN, compression_ms: Infinity, tokens_input: NaN });
    telemetryBuffer.record('session_compressed', 1, { duration_ms: 100, tokens_input: Infinity });
    telemetryBuffer.record('session_compressed', 1, { duration_ms: -Infinity, compression_ms: 30, tokens_input: 6 });
    telemetryBuffer.flushSession(1, 'session_end');
    expect(properties(0)).toMatchObject({ count: 4, avg_duration_ms: 50, avg_compression_ms: 20, total_tokens_input: 10 });
  });

  it('counts finite context samples without using every event as the average denominator', () => {
    telemetryBuffer.record('context_injected', null, { tokens_injected: 0, observation_count: 2, outcome: 'ok' });
    telemetryBuffer.record('context_injected', null, { tokens_injected: NaN, observation_count: Infinity, outcome: 'error' });
    telemetryBuffer.record('context_injected', null, { tokens_injected: 120, tokens_saved_vs_naive: 500, outcome: 'ok' });
    telemetryBuffer.record('context_injected', null, { tokens_saved_vs_naive: -Infinity });
    telemetryBuffer.flush();
    expect(properties(0)).toMatchObject({ count: 4, total_tokens: 120, avg_tokens: 60,
      total_observations_injected: 2, total_tokens_saved_vs_naive: 500, outcomes_ok: 2, outcomes_error: 1 });
  });

  it('retains first-seen frequency ties and last nonempty source values', () => {
    telemetryBuffer.record('session_compressed', 1, {
      model: 'first', outcome: 'aborted', abort_reason: 'idle', provider: 'claude', ide: 'claude',
      observed_model: 'original', observed_billing: 'api_key',
    });
    telemetryBuffer.record('session_compressed', 1, {
      model: 'second', outcome: 'aborted', abort_reason: 'deadline_exceeded', provider: 'openrouter',
      observed_model: 'changed', observed_billing: 'subscription',
    });
    telemetryBuffer.record('session_compressed', 1, { model: 'second', provider: '', observed_model: '', observed_billing: '' });
    telemetryBuffer.record('session_compressed', 1, { model: 'first' });
    telemetryBuffer.flushSession(1, 'session_end');
    expect(properties(0)).toMatchObject({ top_model: 'first', top_abort_reason: 'idle', provider: 'openrouter',
      ide: 'claude', observed_model: 'changed', observed_billing: 'subscription' });
  });

  it('clears sums, frequencies and source fields when a safety window is rearmed', () => {
    for (let i = 0; i < 1000; i++) telemetryBuffer.record('session_compressed', 1, {
      outcome: 'aborted', abort_reason: 'idle', tokens_input: 20, duration_ms: 10,
      model: 'old', provider: 'claude', observed_model: 'old', observed_billing: 'api_key', count: 2,
    });
    expect(postHogCaptureCalls).toHaveLength(0);
    telemetryBuffer.safetyFlush();
    telemetryBuffer.record('session_compressed', 1, { outcome: 'ok', tokens_input: 7 });
    telemetryBuffer.flushSession(1, 'session_end');
    expect(properties(1)).toMatchObject({ count: 1, window_seq: 1, outcomes_ok: 1, outcomes_aborted: 0,
      total_tokens_input: 7, avg_duration_ms: 0, observations_created: 0,
      observed_model: 'unknown', observed_billing: 'unknown' });
    expect(properties(1).top_model).toBeUndefined();
    expect(properties(1).top_abort_reason).toBeUndefined();
    expect(properties(1).provider).toBeUndefined();
    expect(telemetryBuffer.flushSession(1, 'session_end')).toBe(false);
  });

  it('starts the next context window with no previous samples', () => {
    telemetryBuffer.record('context_injected', null, {
      outcome: 'ok', tokens_injected: 900, observation_count: 12, tokens_saved_vs_naive: 1000,
    });
    telemetryBuffer.flush();
    telemetryBuffer.record('context_injected', null, { outcome: 'error' });
    telemetryBuffer.flush();
    telemetryBuffer.flush();
    expect(postHogCaptureCalls).toHaveLength(2);
    expect(properties(1)).toMatchObject({ count: 1, total_tokens: 0, avg_tokens: 0,
      total_observations_injected: 0, total_tokens_saved_vs_naive: 0, outcomes_ok: 0, outcomes_error: 1 });
  });

  it('keeps interleaved session and context totals exact until their existing flush points', () => {
    for (let i = 0; i < 5000; i++) {
      telemetryBuffer.record('session_compressed', i % 2, { outcome: 'ok', tokens_input: 3, count: 2 });
      telemetryBuffer.record('context_injected', null, { outcome: 'ok', tokens_injected: 4 });
    }
    expect(postHogCaptureCalls).toHaveLength(0);
    telemetryBuffer.flushSession(0, 'session_end');
    telemetryBuffer.flush();
    telemetryBuffer.flushSession(1, 'worker_shutdown');
    expect(postHogCaptureCalls).toHaveLength(3);
    expect(properties(0)).toMatchObject({ count: 2500, total_tokens_input: 7500, observations_created: 5000, window_seq: 0 });
    expect(properties(1)).toMatchObject({ count: 5000, total_tokens: 20000, avg_tokens: 4 });
    expect(properties(2)).toMatchObject({ count: 2500, total_tokens_input: 7500, observations_created: 5000, window_seq: 0 });
  });
});
