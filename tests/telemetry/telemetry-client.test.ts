import { describe, it, expect, beforeAll, afterAll, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { postHogConstructorCalls, postHogCaptureCalls, postHogExceptionCalls } from '../preload';
import { captureEvent, captureException, __resetTelemetryForTests } from '../../src/services/telemetry/telemetry';
import { captureCliEvent } from '../../src/services/telemetry/cli-telemetry';

let tempDir: string;
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'MEMINDEX_DATA_DIR',
  'MEMINDEX_TELEMETRY',
  'MEMINDEX_TELEMETRY_DEBUG',
  'MEMINDEX_TELEMETRY_KEY',
  'DO_NOT_TRACK',
];

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = mkdtempSync(join(tmpdir(), 'memindex-telemetry-client-'));
  process.env.MEMINDEX_DATA_DIR = tempDir;
  process.env.MEMINDEX_TELEMETRY = '1';
  process.env.MEMINDEX_TELEMETRY_KEY = 'phc_test_key_for_tests';
  delete process.env.MEMINDEX_TELEMETRY_DEBUG;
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

describe('pending project key', () => {
  it('sends no worker events, exceptions or CLI requests without a usable key', async () => {
    const previousKey = process.env.MEMINDEX_TELEMETRY_KEY;
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('Telemetry must not send with a pending key');
    });
    try {
      for (const key of [undefined, 'POSTHOG_PROJECT_KEY_PENDING', '']) {
        if (key === undefined) delete process.env.MEMINDEX_TELEMETRY_KEY;
        else process.env.MEMINDEX_TELEMETRY_KEY = key;
        __resetTelemetryForTests();
        postHogConstructorCalls.length = 0;
        postHogCaptureCalls.length = 0;
        postHogExceptionCalls.length = 0;

        captureEvent('worker_started');
        captureException(new Error('test failure'));
        await captureCliEvent('install_completed');

        expect(postHogConstructorCalls).toHaveLength(0);
        expect(postHogCaptureCalls).toHaveLength(0);
        expect(postHogExceptionCalls).toHaveLength(0);
        expect(fetchSpy).not.toHaveBeenCalled();
      }
    } finally {
      if (previousKey === undefined) delete process.env.MEMINDEX_TELEMETRY_KEY;
      else process.env.MEMINDEX_TELEMETRY_KEY = previousKey;
      fetchSpy.mockRestore();
      __resetTelemetryForTests();
    }
  });
});
