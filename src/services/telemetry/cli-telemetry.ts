import { resolveTelemetryConsent, loadTelemetryConfig, getOrCreateInstallId } from './consent.js';
import { scrubProperties } from './scrub.js';
import { getTelemetryApiKey, getTelemetryHost, buildBaseProperties, buildPersonSet } from './common.js';

const CAPTURE_TIMEOUT_MS = 2000;

export async function captureCliEvent(
  event: string,
  props?: Record<string, unknown>,
  opts?: { person?: boolean }
): Promise<void> {
  try {
    if (!resolveTelemetryConsent(process.env, loadTelemetryConfig())) {
      return;
    }

    const properties: Record<string, unknown> = scrubProperties({
      ...buildBaseProperties(),
      ...(props ?? {}),
    });
    if (opts?.person) {
      properties.$set = buildPersonSet(properties);
    } else {
      properties.$process_person_profile = false;
    }

    if (process.env.MEMINDEX_TELEMETRY_DEBUG === '1') {
      process.stderr.write('[telemetry] ' + JSON.stringify({ event, properties }) + '\n');
      return;
    }

    const apiKey = getTelemetryApiKey();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CAPTURE_TIMEOUT_MS);
    try {
      await postCaptureEvent(apiKey, event, properties, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  } catch {
  }
}

async function postCaptureEvent(
  apiKey: string,
  event: string,
  properties: Record<string, unknown>,
  signal: AbortSignal
): Promise<void> {
  await fetch(`${getTelemetryHost()}/capture/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      event,
      distinct_id: getOrCreateInstallId(),
      properties,
    }),
    signal,
  });
}
