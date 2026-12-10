import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { PostHog } from 'posthog-node';
import {
  __resetTelemetryForTests,
  captureEvent,
} from '../../src/services/telemetry/telemetry.js';
import * as telemetryConsent from '../../src/services/telemetry/consent.js';

beforeEach(() => {
  __resetTelemetryForTests();
});

afterEach(() => {
  mock.restore();
  __resetTelemetryForTests();
});

describe('telemetry consent opt-out applies immediately', () => {
  it('stops sending events on the very next captureEvent after consent flips to false', () => {
    let consented = true;
    spyOn(telemetryConsent, 'resolveTelemetryConsent').mockImplementation(() => consented);
    spyOn(telemetryConsent, 'loadTelemetryConfig').mockImplementation(() => ({
      installId: 'test-install-id',
      enabled: consented,
      decidedAt: '2026-01-01T00:00:00.000Z',
    }));
    spyOn(telemetryConsent, 'getOrCreateInstallId').mockImplementation(() => 'test-install-id');
    const captureSpy = spyOn(PostHog.prototype, 'capture').mockImplementation(() => {});

    captureEvent('first_event' as any, {});
    expect(captureSpy).toHaveBeenCalledTimes(1);

    consented = false;
    captureEvent('second_event' as any, {});
    expect(captureSpy).toHaveBeenCalledTimes(1);
  });
});
