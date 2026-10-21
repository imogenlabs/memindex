import { PostHog, type EventMessage } from 'posthog-node';
import {
  resolveTelemetryConsent,
  loadTelemetryConfig,
  getOrCreateInstallId,
  isErrorTelemetryEnabled,
} from './consent.js';
import { scrubProperties } from './scrub.js';
import {
  scrubError,
  messageTemplate,
  scrubMessage,
  redactHomeDir,
  redactAbsolutePaths,
} from './error-scrub.js';
import { getTelemetryApiKey, getTelemetryHost, buildBaseProperties, buildPersonSet } from './common.js';
import { telemetryBuffer } from './buffer.js';
import { logger } from '../../utils/logger.js';

let client: PostHog | null = null;
let isShutdown = false;

const CONSENT_CACHE_TTL_MS = 30_000;
let consentCache: { value: boolean; expiresAt: number } | null = null;

function hasConsent(): boolean {
  const now = Date.now();
  if (consentCache && now < consentCache.expiresAt) {
    return consentCache.value;
  }
  const value = resolveTelemetryConsent(process.env, loadTelemetryConfig());
  consentCache = { value, expiresAt: now + CONSENT_CACHE_TTL_MS };
  return value;
}

let autocaptureEnabled = false;

export function enableExceptionAutocaptureForWorker(): void {
  autocaptureEnabled = true;
}

function getClient(): PostHog {
  if (!client) {
    const enableAutocapture =
      autocaptureEnabled &&
      isErrorTelemetryEnabled(process.env) &&
      hasConsent();

    client = new PostHog(getTelemetryApiKey(), {
      host: getTelemetryHost(),
      flushAt: 20,
      flushInterval: 10000,
      disableGeoip: false,
      enableExceptionAutocapture: enableAutocapture,
      before_send: errorBeforeSend,
    });
  }
  return client;
}

const ERROR_RATELIMIT_WINDOW_MS = 60_000;
const ERROR_FINGERPRINT_MAX = 500;

type ErrorRateState = {
  count: number;
  firstTs: number;
  lastSentTs: number;
};

const errorRateMap = new Map<string, ErrorRateState>();

function fingerprintError(type: string, message: string, stack: string): string {
  let topFrame = '';
  try {
    const lines = (stack || '').split('\n').map(l => l.trim()).filter(Boolean);
    topFrame = lines.find(l => l.startsWith('at ')) ?? lines[1] ?? '';
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Telemetry: stack parse failed while fingerprinting; using empty top frame', undefined, err);
    topFrame = '';
  }
  return `${type}::${messageTemplate(message)}::${topFrame}`.slice(0, 400);
}

function applyErrorRateLimit(
  fingerprint: string,
  now: number
): { send: boolean; count: number } {
  try {
    return applyErrorRateLimitInner(fingerprint, now);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Telemetry: error rate-limit bookkeeping failed; failing closed (event dropped)', undefined, err);
    return { send: false, count: 0 };
  }
}

function applyErrorRateLimitInner(
  fingerprint: string,
  now: number
): { send: boolean; count: number } {
  let state = errorRateMap.get(fingerprint);
  if (!state) {
    if (errorRateMap.size >= ERROR_FINGERPRINT_MAX) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of errorRateMap) {
        const activity = Math.max(v.lastSentTs, v.firstTs);
        if (activity < oldestTs) {
          oldestTs = activity;
          oldestKey = k;
        }
      }
      if (oldestKey !== null) errorRateMap.delete(oldestKey);
    }
    state = { count: 1, firstTs: now, lastSentTs: now };
    errorRateMap.set(fingerprint, state);
    return { send: true, count: 1 };
  }
  state.count += 1;
  if (now - state.lastSentTs >= ERROR_RATELIMIT_WINDOW_MS) {
    state.lastSentTs = now;
    const count = state.count;
    state.count = 0;
    return { send: true, count };
  }
  return { send: false, count: state.count };
}

const RATE_LIMITED_SENTINEL = '__cm_rate_limited';

function redactFilename(value: unknown): string {
  try {
    if (typeof value !== 'string' || value.length === 0) return '';
    return redactAbsolutePaths(redactHomeDir(value));
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Telemetry: frame filename redaction failed; stripping value entirely', undefined, err);
    return '';
  }
}

function redactAutocapturedExceptionList(props: Record<string, unknown>): void {
  const list = props.$exception_list;
  if (!Array.isArray(list)) return;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const ex = entry as Record<string, unknown>;
    if (typeof ex.value === 'string') ex.value = scrubMessage(ex.value);
    const trace = ex.stacktrace as { frames?: unknown } | undefined;
    const frames = trace?.frames;
    if (Array.isArray(frames)) {
      for (const frame of frames) {
        if (!frame || typeof frame !== 'object') continue;
        const f = frame as Record<string, unknown>;
        delete f.context_line;
        delete f.pre_context;
        delete f.post_context;
        if (typeof f.filename === 'string') f.filename = redactFilename(f.filename);
      }
    }
  }
}

function isEnvironmentChdirError(props: Record<string, unknown>): boolean {
  try {
    const parts: string[] = [];
    const push = (value: unknown): void => {
      if (typeof value === 'string') parts.push(value);
    };
    push(props.$exception_message);
    push(props.$exception_type);
    push(props.error_message);
    push(props.error_type);
    const list = props.$exception_list;
    if (Array.isArray(list)) {
      for (const entry of list) {
        if (entry && typeof entry === 'object') {
          push((entry as Record<string, unknown>).value);
          push((entry as Record<string, unknown>).type);
        }
      }
    }
    const haystack = parts.join(' ');
    if (!/chdir/i.test(haystack)) return false;
    return /\b(?:EPERM|EACCES)\b|operation not permitted|permission denied/i.test(haystack);
  } catch {
    return false;
  }
}

function errorBeforeSend(event: EventMessage | null): EventMessage | null {
  try {
    if (!event || typeof event !== 'object') return event;
    const ev = event;
    if (ev.event !== '$exception') return event;

    const props = (ev.properties ?? {}) as Record<string, unknown>;

    if (isEnvironmentChdirError(props)) return null;

    if (props[RATE_LIMITED_SENTINEL]) {
      try {
        delete props[RATE_LIMITED_SENTINEL];
        ev.properties = props;
      } catch {
      }
      return event;
    }

    redactAutocapturedExceptionList(props);
    props.$process_person_profile = false;
    ev.properties = props;

    let type = 'Error';
    let message = '';
    let stack = '';
    try {
      const list = props.$exception_list;
      if (Array.isArray(list) && list[0] && typeof list[0] === 'object') {
        const first = list[0] as Record<string, unknown>;
        if (typeof first.type === 'string') type = first.type;
        if (typeof first.value === 'string') message = first.value;
        const trace = (first.stacktrace as { frames?: unknown[] } | undefined)?.frames;
        if (Array.isArray(trace) && trace.length > 0) {
          stack = 'at ' + JSON.stringify(trace[trace.length - 1]).slice(0, 200);
        }
      }
    } catch {
    }
    if (typeof props.$exception_type === 'string') type = props.$exception_type;
    if (typeof props.$exception_message === 'string') message = props.$exception_message;

    const fingerprint = fingerprintError(type, message, stack);
    const decision = applyErrorRateLimit(fingerprint, Date.now());
    if (!decision.send) return null;
    try {
      props.occurrence_count = decision.count;
      ev.properties = props;
    } catch {
    }
    return event;
  } catch {
    return null;
  }
}

export function captureException(
  err: unknown,
  ctx?: Record<string, unknown>
): void {
  try {
    captureExceptionInner(err, ctx);
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Telemetry: captureException failed; $exception dropped', undefined, failure);
  }
}

function captureExceptionInner(
  err: unknown,
  ctx?: Record<string, unknown>
): void {
  if (isShutdown || !hasConsent() || !isErrorTelemetryEnabled(process.env)) {
    return;
  }

  const scrubbed = scrubError(err);
  const fingerprint = fingerprintError(scrubbed.type, scrubbed.message, scrubbed.stack);
  const decision = applyErrorRateLimit(fingerprint, Date.now());
  if (!decision.send) {
    return;
  }

  const whitelistedContext = scrubProperties({
    ...buildBaseProperties(),
    ...(ctx ?? {}),
  });

  const additionalProperties: Record<string, unknown> = {
    ...whitelistedContext,
    $process_person_profile: false,
    $exception_message: scrubbed.message,
    $exception_type: scrubbed.type,
    error_message: scrubbed.message,
    error_type: scrubbed.type,
    error_stack: scrubbed.stack,
    occurrence_count: decision.count,
    [RATE_LIMITED_SENTINEL]: true,
  };

  if (process.env.MEMINDEX_TELEMETRY_DEBUG === '1') {
    process.stderr.write(
      '[telemetry] ' + JSON.stringify({ event: '$exception', additionalProperties }) + '\n'
    );
    return;
  }

  const safeError = new Error(scrubbed.message);
  safeError.name = scrubbed.type;
  safeError.stack = scrubbed.stack || `${scrubbed.type}: ${scrubbed.message}`;

  getClient().captureException(safeError, getOrCreateInstallId(), additionalProperties);
}

export function captureEvent(
  event: string,
  props?: Record<string, unknown>,
  opts?: { person?: boolean }
): void {
  try {
    captureEventInner(event, props, opts);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Telemetry: captureEvent failed; event dropped', { event }, err);
  }
}

function captureEventInner(
  event: string,
  props?: Record<string, unknown>,
  opts?: { person?: boolean }
): void {
  if (isShutdown || !hasConsent()) {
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

  getClient().capture({
    distinctId: getOrCreateInstallId(),
    event,
    properties,
  });
}

export function __resetTelemetryForTests(): void {
  client = null;
  consentCache = null;
  isShutdown = false;
  autocaptureEnabled = false;
  errorRateMap.clear();
}

export function __errorBeforeSendForTests(event: EventMessage | null): EventMessage | null {
  return errorBeforeSend(event);
}

async function flushClientWithTimeout(current: PostHog): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      current.shutdown(),
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, 3000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function shutdownTelemetry(): Promise<void> {
  try {
    telemetryBuffer.stop();
    telemetryBuffer.drainAllSessions('worker_shutdown');
    telemetryBuffer.flush();
    const current = client;
    isShutdown = true;
    client = null;
    if (!current) return;
    await flushClientWithTimeout(current);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SHUTDOWN', 'Telemetry shutdown flush failed; latching shutdown anyway', undefined, err);
    isShutdown = true;
    client = null;
  }
}
