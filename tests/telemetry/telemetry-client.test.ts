import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { postHogConstructorCalls, postHogCaptureCalls } from '../preload';
import { captureEvent, __resetTelemetryForTests } from '../../src/services/telemetry/telemetry';

/**
 * Guards the PostHog client construction options. The posthog-node SDK stamps
 * $geoip_disable: true on every event unless disableGeoip: false is passed —
 * losing ingest-side coarse location for every worker event.
 *
 * posthog-node is mocked globally in tests/preload.ts (it cannot be mocked
 * per-file: telemetry.ts is imported transitively by many other test files in
 * the same process, so a local mock.module registers too late). The telemetry
 * module's process-wide state is reset below so construction is observed from
 * scratch regardless of suite order.
 */

let tempDir: string;
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'AGENT_MEM_DATA_DIR',
  'AGENT_MEM_TELEMETRY',
  'AGENT_MEM_TELEMETRY_DEBUG',
  'AGENT_MEM_TELEMETRY_KEY',
  'DO_NOT_TRACK',
];

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = mkdtempSync(join(tmpdir(), 'agent-mem-telemetry-client-'));
  process.env.AGENT_MEM_DATA_DIR = tempDir;
  process.env.AGENT_MEM_TELEMETRY = '1';
  // Agent Mem has no built-in analytics key; sending needs one (AMEM-24).
  process.env.AGENT_MEM_TELEMETRY_KEY = 'phc_test_key_for_tests';
  delete process.env.AGENT_MEM_TELEMETRY_DEBUG;
  delete process.env.DO_NOT_TRACK;

  __resetTelemetryForTests();
  postHogConstructorCalls.length = 0;
  postHogCaptureCalls.length = 0;
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  rmSync(tempDir, { recursive: true, force: true });
  // Drop the client/consent state built under this file's env so later test
  // files start from the same blank slate this file demanded.
  __resetTelemetryForTests();
});

describe('PostHog client construction', () => {
  it('constructs the client with disableGeoip: false so ingest-side geolocation works', () => {
    captureEvent('test_event');

    expect(postHogConstructorCalls.length).toBe(1);
    expect(postHogConstructorCalls[0].options.disableGeoip).toBe(false);
  });

  it('reuses the client and queues the capture', () => {
    captureEvent('test_event_2');

    expect(postHogConstructorCalls.length).toBe(1);
    expect(postHogCaptureCalls.length).toBe(2);
    expect(postHogCaptureCalls[1].event).toBe('test_event_2');
  });
});
