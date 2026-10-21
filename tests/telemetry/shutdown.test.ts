import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { postHogCaptureCalls } from '../preload';
import {
  __resetTelemetryForTests,
  shutdownTelemetry,
} from '../../src/services/telemetry/telemetry';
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
  tempDir = mkdtempSync(join(tmpdir(), 'memindex-shutdown-test-'));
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
  rmSync(tempDir, { recursive: true, force: true });
  telemetryBuffer.__resetForTests();
  __resetTelemetryForTests();
});

beforeEach(() => {
  postHogCaptureCalls.length = 0;
  telemetryBuffer.__resetForTests();
  __resetTelemetryForTests();
});

afterEach(() => {
  telemetryBuffer.__resetForTests();
  __resetTelemetryForTests();
});

describe('shutdownTelemetry() — drains live before latching shutdown', () => {
  it('emits worker_shutdown rollups for every live session bucket through the real client', async () => {
    telemetryBuffer.record('session_compressed', 1, {
      outcome: 'ok',
      tokens_input: 1000,
      tokens_output: 200,
    });
    telemetryBuffer.record('session_compressed', 1, {
      outcome: 'error',
      tokens_input: 500,
    });
    telemetryBuffer.record('session_compressed', 2, {
      outcome: 'ok',
      tokens_input: 333,
    });
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(2);

    await shutdownTelemetry();

    const shutdownRollups = postHogCaptureCalls.filter(
      c => (c as { event?: string }).event === 'observer_turn_rollup'
    );
    expect(shutdownRollups.length).toBe(2);
    for (const c of shutdownRollups) {
      const call = c as { properties: Record<string, unknown> };
      expect(call.properties.rollup_reason).toBe('worker_shutdown');
    }
    expect(telemetryBuffer.__activeSessionBucketCount()).toBe(0);
  });

  it('also drains the time-window context_injected bucket on shutdown', async () => {
    telemetryBuffer.record('session_compressed', 42, { outcome: 'ok' });
    telemetryBuffer.record('context_injected', null, {
      outcome: 'ok',
      tokens_injected: 750,
    });

    await shutdownTelemetry();

    const events = postHogCaptureCalls.map(c => (c as { event?: string }).event);
    expect(events).toContain('observer_turn_rollup');
    expect(events).toContain('context_injected_rollup');
  });

  it('latches shutdown so post-shutdown drains emit nothing', async () => {
    telemetryBuffer.record('session_compressed', 7, { outcome: 'ok' });
    await shutdownTelemetry();
    const afterFirst = postHogCaptureCalls.length;
    expect(afterFirst).toBeGreaterThan(0);

    telemetryBuffer.record('session_compressed', 8, { outcome: 'ok' });
    telemetryBuffer.drainAllSessions('worker_shutdown');
    expect(postHogCaptureCalls.length).toBe(afterFirst);
  });
});
