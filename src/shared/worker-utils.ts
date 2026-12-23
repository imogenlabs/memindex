import { WorkerRequestTimeoutError } from './worker-request-timeout-error.js';
import {
  WorkerIdentityError,
  forgetVerifiedWorker,
  healthUrlWithChallenge,
  newWorkerChallenge,
  recordVerifiedWorker,
  verifyWorkerIdentity,
  withWorkerAuth,
  workerProofMatches,
} from './worker-auth.js';
import path from "path";
import type { WorkerFailureReason } from "../services/telemetry/scrub.js";
import { randomUUID } from "crypto";
import { readFileSync, existsSync, writeFileSync, renameSync, mkdirSync, statSync, unlinkSync } from "fs";
import { logger } from "../utils/logger.js";
import { HOOK_TIMEOUTS, defaultSessionInitRequestTimeoutMs, getTimeout, maxSessionInitRequestTimeoutMs } from "./hook-constants.js";
import { readSseEvents } from "./sse-reader.js";
import { SettingsDefaultsManager, type SettingsDefaults } from "./SettingsDefaultsManager.js";
import { resolveDataDir } from "./paths.js";
import { loadFromFileOnce } from "./hook-settings.js";
import { isWorkerAutostartDisabled } from "./worker-autostart.js";
import { viewerBaseUrl, viewerSshTunnelHint } from "./viewer-url.js";
import { formatHostForUrl } from "./worker-url.js";
import { defaultWorkerPort, hasExplicitWorkerPort, isIsolatedHome, isolatedWorkerPort, matchWorkerDataDir, userWorkerPort } from "./worker-isolation.js";
import { readOwnedWorkerPidInfo } from "../supervisor/index.js";
import { isPidAlive } from "../supervisor/process-registry.js";
import { emitDiagnostic } from "./hook-io.js";
import { captureCliEvent } from "../services/telemetry/cli-telemetry.js";
import { checkVersionMatch, isPortInUse } from "../services/infrastructure/index.js";
import { workerVersionChange } from "./version-order.js";
import { probePortBind, classifyPortOccupancy } from "../services/infrastructure/HealthMonitor.js";
import { resolveWorkerPortForBind } from "./worker-port-fallback.js";
import { UNBINDABLE_PORT_REMEDIATION } from "./connection-errors.js";
import {
  resolveWorkerRuntimePath,
  spawnDetachedWorkerDaemon,
} from "../services/infrastructure/ProcessManager.js";
import { acquireSpawnLock, releaseSpawnLock } from "./worker-spawn-gate.js";
import { reclaimGhostListeningPort } from "./port-reclaim.js";
import { sanitizeEnv } from "../supervisor/env-sanitizer.js";
import { killProcessTree } from "./kill-process-tree.js";
import { writeJsonFileAtomic } from "./atomic-json.js";
import { resolveWorkerScript, resolveWorkerScriptPath, type WorkerScriptCandidate } from './worker-script-resolution.js';
export {
  cacheWorkerScriptCandidates,
  compareVersionsDescending,
  pluginRootOfWorkerScript,
  isWorkerScriptOutsideRoot,
  resolvePluginRoot,
  resolveWorkerScript,
  resolveWorkerScriptPath,
  selectWorkerScript,
  type PluginRootResolution,
  type WorkerScriptCandidate,
  type WorkerScriptSearchRoots,
} from './worker-script-resolution.js';
import {
  STANDBY_FAILURE_BACKOFF_MS,
  STANDBY_HEALTH_WAIT_MS as DEFAULT_STANDBY_HEALTH_WAIT_MS,
  STANDBY_SELF_EXIT_MS,
  WORKER_STANDBY_ENV,
  clearStandbyAttempt,
  clearStandbyFailure,
  clearStandbyRecord,
  readStandbyAttempt,
  writeStandbyAttempt,
  readStandbyRecord,
  recentStandbyFailure,
  recordStandbyFailure,
  type WorkerStandbyRecord,
} from "./worker-standby.js";

function readTimeoutEnv(
  envName: string,
  defaultValue: number,
  bounds: { min: number; max: number }
): number {
  const envVal = process.env[envName];
  if (envVal) {
    const parsed = parseInt(envVal, 10);
    if (Number.isFinite(parsed) && parsed >= bounds.min && parsed <= bounds.max) {
      return parsed;
    }
    logger.warn('SYSTEM', `Invalid ${envName}, using default`, {
      value: envVal, min: bounds.min, max: bounds.max
    });
  }
  return defaultValue;
}

const HEALTH_CHECK_TIMEOUT_MS = readTimeoutEnv(
  'MEMINDEX_HEALTH_TIMEOUT_MS',
  getTimeout(HOOK_TIMEOUTS.HEALTH_CHECK),
  { min: 500, max: 300000 }
);

const HOOK_READINESS_TIMEOUT_MS = readTimeoutEnv(
  'MEMINDEX_HOOK_READINESS_TIMEOUT_MS',
  getTimeout(HOOK_TIMEOUTS.HOOK_READINESS_WAIT),
  { min: 0, max: 300000 }
);

const STANDBY_HEALTH_WAIT_MS = readTimeoutEnv(
  'MEMINDEX_WORKER_STANDBY_WAIT_MS',
  DEFAULT_STANDBY_HEALTH_WAIT_MS,
  { min: 500, max: 300000 }
);

const READY_STREAM_IDLE_TIMEOUT_MS = 5000;

const API_REQUEST_TIMEOUT_BOUNDS = { min: 500, max: 300000 } as const;
const SESSION_INIT_REQUEST_TIMEOUT_BOUNDS = {
  min: 500,
  max: HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX,
} as const;
const MIN_WORKER_BUDGET_MS = 100;

type WorkerFetchInit = RequestInit & { verbose?: boolean };

export function isWorkerFetchVerboseEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.MEMINDEX_FETCH_VERBOSE;
  if (raw === undefined) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'on' || normalized === 'yes';
}

function withFetchDiagnostics(init: RequestInit): WorkerFetchInit {
  if (!isWorkerFetchVerboseEnabled()) return init;
  return { ...init, verbose: true };
}

function describeFetchError(err: unknown): Record<string, unknown> {
  const details: Record<string, unknown> = {};
  let current: unknown = err;
  for (let depth = 0; current && depth < 4; depth++) {
    const key = depth === 0 ? 'error' : `cause${depth}`;
    if (current instanceof Error) {
      const errno = current as NodeJS.ErrnoException;
      details[key] = {
        name: current.name,
        message: current.message,
        ...(errno.code !== undefined ? { code: errno.code } : {}),
      };
      current = current.cause;
      continue;
    }
    details[key] = String(current);
    break;
  }
  return details;
}

function logVerboseFetchFailure(url: string, init: RequestInit, err: unknown): void {
  const method = typeof init.method === 'string' ? init.method : 'GET';
  const details = describeFetchError(err);
  const serialized = JSON.stringify(details);
  logger.warn('SYSTEM', 'Worker IPC fetch failed', { url, method }, serialized);
  emitDiagnostic(`[memindex] fetch verbose: ${method} ${url} ${serialized}\n`);
}

async function workerFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const requestInit = withFetchDiagnostics(init);
  try {
    return await fetch(url, requestInit);
  } catch (err: unknown) {
    if (isWorkerFetchVerboseEnabled()) {
      logVerboseFetchFailure(url, init, err);
    }
    throw err;
  }
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs: number): Promise<Response> {
  try {
    return await workerFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new WorkerRequestTimeoutError(timeoutMs);
    }
    throw err;
  }
}

export interface IdleTimeoutOptions {
  idleTimeoutMs: number;
  absoluteCapMs?: number;
  onChunk?: (chunk: Uint8Array) => void;
}

export interface IdleFetchResponseMeta {
  status: number;
  statusText: string;
  ok: boolean;
  headers: Headers;
}

export interface IdleFetchTextResult extends IdleFetchResponseMeta {
  text: string;
}

export interface IdleFetchStreamResult extends IdleFetchResponseMeta {
  chunks: AsyncIterable<Uint8Array>;
  cancel(): Promise<void>;
}

function createIdleWatchdog(options: IdleTimeoutOptions, callerSignal: AbortSignal | null | undefined) {
  const controller = new AbortController();
  let timeoutError: Error | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let capTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearIdle = () => {
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
  };
  const dispose = () => {
    disposed = true;
    clearIdle();
    if (capTimer !== null) { clearTimeout(capTimer); capTimer = null; }
  };
  const trip = (error: Error) => {
    if (disposed) return;
    timeoutError = error;
    dispose();
    controller.abort(error);
  };
  const touch = () => {
    if (disposed) return;
    clearIdle();
    idleTimer = setTimeout(
      () => trip(new Error(`Request timed out after ${options.idleTimeoutMs}ms idle`)),
      options.idleTimeoutMs
    );
  };

  if (options.absoluteCapMs !== undefined && options.absoluteCapMs > 0) {
    const absoluteCapMs = options.absoluteCapMs;
    capTimer = setTimeout(() => trip(new Error(`Request timed out after ${absoluteCapMs}ms`)), absoluteCapMs);
  }
  touch();

  return {
    signal: callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal,
    touch,
    pause: clearIdle,
    dispose,
    translate: (err: unknown): unknown => timeoutError ?? err,
  };
}

export async function fetchStreamWithIdleTimeout(
  url: string,
  init: RequestInit,
  options: IdleTimeoutOptions
): Promise<IdleFetchStreamResult> {
  const watchdog = createIdleWatchdog(options, init.signal);
  let response: Response;
  try {
    response = await workerFetch(url, { ...init, signal: watchdog.signal });
  } catch (err: unknown) {
    watchdog.dispose();
    throw watchdog.translate(err);
  }
  watchdog.touch();

  const body = response.body;
  const reader = body ? body.getReader() : null;
  let bodyFinished = false;

  async function* readChunks(): AsyncGenerator<Uint8Array> {
    if (!reader) { bodyFinished = true; watchdog.dispose(); return; }
    try {
      while (true) {
        watchdog.touch();
        let result: Awaited<ReturnType<typeof reader.read>>;
        try {
          result = await reader.read();
        } catch (err: unknown) {
          bodyFinished = true;
          throw watchdog.translate(err);
        }
        if (result.done) { bodyFinished = true; return; }
        watchdog.pause();
        options.onChunk?.(result.value);
        yield result.value;
      }
    } finally {
      watchdog.dispose();
      if (!bodyFinished) await reader.cancel();
    }
  }

  return {
    status: response.status,
    statusText: response.statusText,
    ok: response.ok,
    headers: response.headers,
    chunks: readChunks(),
    cancel: async () => {
      watchdog.dispose();
      if (reader && !bodyFinished) { bodyFinished = true; await reader.cancel(); }
    },
  };
}

export async function fetchWithIdleTimeout(
  url: string,
  init: RequestInit,
  options: IdleTimeoutOptions
): Promise<IdleFetchTextResult> {
  const streamed = await fetchStreamWithIdleTimeout(url, init, options);
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of streamed.chunks) {
    text += decoder.decode(chunk, { stream: true });
  }
  text += decoder.decode();
  return { status: streamed.status, statusText: streamed.statusText, ok: streamed.ok, headers: streamed.headers, text };
}

let cachedPort: number | null = null;
let cachedHost: string | null = null;
let cachedSettings: SettingsDefaults | null = null;
let cachedApiRequestTimeoutMs: number | null = null;
let cachedSessionInitRequestTimeoutMs: number | null = null;

function getWorkerSettingsPath(): string {
  return path.join(SettingsDefaultsManager.get('MEMINDEX_DATA_DIR'), 'settings.json');
}

function getWorkerSettings(options: { readOnly?: boolean } = {}): SettingsDefaults {
  if (options.readOnly) {
    return SettingsDefaultsManager.loadFromFile(getWorkerSettingsPath(), true, options);
  }
  if (cachedSettings !== null) {
    return cachedSettings;
  }

  cachedSettings = SettingsDefaultsManager.loadFromFile(getWorkerSettingsPath());
  return cachedSettings;
}

function parseBoundedTimeout(
  rawValue: string | undefined,
  bounds: { min: number; max: number }
): number | null {
  if (!rawValue) return null;
  const parsed = parseInt(rawValue, 10);
  if (Number.isFinite(parsed) && parsed >= bounds.min && parsed <= bounds.max) {
    return parsed;
  }
  return null;
}

function readSettingsBackedTimeout(
  settingName: keyof SettingsDefaults,
  defaultValue: number,
  bounds: { min: number; max: number }
): number {
  const envVal = process.env[settingName];
  if (envVal !== undefined) {
    const parsed = parseBoundedTimeout(envVal, bounds);
    if (parsed !== null) {
      return parsed;
    }
    logger.warn('SYSTEM', `Invalid ${settingName}, using default`, {
      value: envVal, min: bounds.min, max: bounds.max
    });
    return defaultValue;
  }

  const settingsValue = getWorkerSettings()[settingName];
  const parsed = parseBoundedTimeout(settingsValue, bounds);
  if (parsed !== null) {
    return parsed;
  }

  logger.warn('SYSTEM', `Invalid ${settingName} in settings.json, using default`, {
    value: settingsValue, min: bounds.min, max: bounds.max
  });
  return defaultValue;
}

export class InvalidWorkerPortError extends Error {
  override name = 'InvalidWorkerPortError';
}

export function parseWorkerPortValue(raw: unknown): number | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const port = Number(text);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

export function getWorkerPort(options: { readOnly?: boolean } = {}): number {
  if (process.platform === 'win32' && !isIsolatedHome() && !hasExplicitWorkerPort()) return defaultWorkerPort();
  if (!options.readOnly && cachedPort !== null) {
    return cachedPort;
  }

  const rawPort = getWorkerSettings(options).MEMINDEX_WORKER_PORT;
  const configured = parseWorkerPortValue(rawPort);
  if (configured === null) {
    throw new InvalidWorkerPortError('MEMINDEX_WORKER_PORT must be a whole number from 1 to 65535');
  }
  // Settings copied from a real install (or an older build) can still name the user's port.
  const port = configured === userWorkerPort() && isIsolatedHome() ? isolatedWorkerPort(resolveDataDir()) : configured;
  if (!options.readOnly) cachedPort = port;
  return port;
}

export function getWorkerHost(options: { readOnly?: boolean } = {}): string {
  if (!options.readOnly && cachedHost !== null) {
    return cachedHost;
  }

  const host = getWorkerSettings(options).MEMINDEX_WORKER_HOST;
  if (!options.readOnly) cachedHost = host;
  return host;
}

export function getViewerBaseUrl(port: number | string): string {
  return viewerBaseUrl(port, getWorkerSettings().MEMINDEX_PUBLIC_URL);
}

export function getViewerSshTunnelHint(port: number | string): string {
  return viewerSshTunnelHint(port, getWorkerSettings().MEMINDEX_PUBLIC_URL);
}

export function getWorkerApiRequestTimeoutMs(): number {
  if (cachedApiRequestTimeoutMs !== null) {
    return cachedApiRequestTimeoutMs;
  }

  cachedApiRequestTimeoutMs = readSettingsBackedTimeout(
    'MEMINDEX_API_TIMEOUT_MS',
    getTimeout(HOOK_TIMEOUTS.API_REQUEST),
    API_REQUEST_TIMEOUT_BOUNDS
  );
  return cachedApiRequestTimeoutMs;
}

export function getSessionInitRequestTimeoutMs(): number {
  if (cachedSessionInitRequestTimeoutMs !== null) {
    return cachedSessionInitRequestTimeoutMs;
  }

  cachedSessionInitRequestTimeoutMs = Math.min(
    readSettingsBackedTimeout(
      'MEMINDEX_SESSION_INIT_TIMEOUT_MS',
      defaultSessionInitRequestTimeoutMs(),
      SESSION_INIT_REQUEST_TIMEOUT_BOUNDS
    ),
    maxSessionInitRequestTimeoutMs(),
  );
  return cachedSessionInitRequestTimeoutMs;
}

export function clearPortCache(): void {
  foreignWorkerDataDir = undefined;
  forgetVerifiedWorker();
  cachedPort = null;
  cachedHost = null;
  cachedSettings = null;
  cachedApiRequestTimeoutMs = null;
  cachedSessionInitRequestTimeoutMs = null;
}

function remainingBudgetMs(deadlineAt: number | null): number | null {
  return deadlineAt === null ? null : Math.max(0, deadlineAt - Date.now());
}

function isBudgetExhausted(deadlineAt: number | null): boolean {
  const remainingMs = remainingBudgetMs(deadlineAt);
  return remainingMs !== null && remainingMs < MIN_WORKER_BUDGET_MS;
}

function boundedByBudget(stepTimeoutMs: number, deadlineAt: number | null): number {
  const remainingMs = remainingBudgetMs(deadlineAt);
  return remainingMs === null ? stepTimeoutMs : Math.max(1, Math.min(stepTimeoutMs, remainingMs));
}

export { formatHostForUrl } from "./worker-url.js";

export function buildWorkerUrl(apiPath: string): string {
  return `http://${formatHostForUrl(getWorkerHost())}:${getWorkerPort()}${apiPath}`;
}

function isOpenWorkerPath(apiPath: string): boolean {
  const path = apiPath.split('?')[0].toLowerCase().replace(/\/+$/, '');
  return path === '/api/health' || path === '/api/readiness' || path === '/api/ready';
}

let unverifiedWorkerLogged = false;

export const UNVERIFIED_WORKER_MESSAGE =
  'The program answering on the MemIndex worker port did not prove it holds this install\'s secret, so MemIndex sent it nothing. Notes wait in the hook spool until the real worker answers. If this keeps happening, run npx memindex doctor.';

async function requireVerifiedWorker(timeoutMs: number): Promise<void> {
  if (await verifyWorkerIdentity(buildWorkerUrl(''), { timeoutMs, fetchImpl: workerFetch })) return;
  if (!unverifiedWorkerLogged) {
    unverifiedWorkerLogged = true;
    logger.warn('SECURITY', 'The listener on the worker port did not prove it is this install\'s worker; nothing was sent to it', {
      port: getWorkerPort(),
      host: getWorkerHost(),
    });
  }
  throw new WorkerIdentityError(UNVERIFIED_WORKER_MESSAGE);
}

export async function workerHttpRequest(
  apiPath: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    idleTimeoutMs?: number;
  } = {}
): Promise<Response> {
  const method = options.method ?? 'GET';

  const url = buildWorkerUrl(apiPath);
  const init: RequestInit = { method };
  if (options.headers) {
    init.headers = options.headers;
  }
  if (options.body) {
    init.body = options.body;
  }

  // Health and readiness answer without the secret, so a probe never hands it to whatever owns the port.
  const open = isOpenWorkerPath(apiPath);
  const startedAt = Date.now();
  const cappedTimeoutMs = options.idleTimeoutMs !== undefined && options.idleTimeoutMs > 0
    ? options.timeoutMs
    : options.timeoutMs ?? getWorkerApiRequestTimeoutMs();
  const spentMs = (): number => Date.now() - startedAt;
  const leftMs = (totalMs: number | undefined): number | undefined =>
    totalMs === undefined || totalMs <= 0 ? totalMs : Math.max(1, totalMs - spentMs());
  try {
    if (!open) {
      await requireVerifiedWorker(cappedTimeoutMs !== undefined && cappedTimeoutMs > 0
        ? Math.min(HEALTH_CHECK_TIMEOUT_MS, cappedTimeoutMs)
        : HEALTH_CHECK_TIMEOUT_MS);
    }
    const authenticatedInit = open ? init : withWorkerAuth(init);
    if (options.idleTimeoutMs !== undefined && options.idleTimeoutMs > 0) {
      const result = await fetchWithIdleTimeout(url, authenticatedInit, {
        idleTimeoutMs: options.idleTimeoutMs,
        absoluteCapMs: leftMs(options.timeoutMs),
      });
      return new Response(result.text.length > 0 ? result.text : null, {
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
      });
    }

    const timeoutMs = leftMs(cappedTimeoutMs) ?? 0;
    if (timeoutMs > 0) {
      return await fetchWithTimeout(url, authenticatedInit, timeoutMs);
    }
    return await workerFetch(url, authenticatedInit);
  } catch (error: unknown) {
    if (!(error instanceof WorkerIdentityError)) forgetVerifiedWorker();
    throw error;
  }
}

async function isWorkerHealthy(timeoutMs: number): Promise<boolean> {
  const response = await workerHttpRequest('/api/health', { timeoutMs });
  return response.ok;
}

async function isWorkerReady(timeoutMs: number = HEALTH_CHECK_TIMEOUT_MS): Promise<boolean> {
  const response = await workerHttpRequest('/api/readiness', { timeoutMs });
  return response.ok;
}

async function waitForWorkerPort(
  options: { attempts: number; backoffMs: number; deadlineAt?: number | null },
): Promise<boolean> {
  const deadlineAt = options.deadlineAt ?? null;
  let delayMs = options.backoffMs;
  for (let attempt = 1; attempt <= options.attempts; attempt++) {
    if (isBudgetExhausted(deadlineAt)) return false;
    if (await isWorkerPortAlive(deadlineAt ?? Number.POSITIVE_INFINITY)) return true;
    if (attempt < options.attempts) {
      await new Promise<void>(resolve => setTimeout(resolve, boundedByBudget(delayMs, deadlineAt)));
      delayMs *= 2;
    }
  }
  return false;
}

type WorkerReadyOutcome = 'ready' | 'failed' | 'wedged' | 'unresponsive' | 'still_booting' | 'not_running';

interface WorkerReadyResult {
  outcome: WorkerReadyOutcome;
  detail?: string;
}

type ReadyStreamRead = WorkerReadyResult | { outcome: 'unsupported' };

function isIdleTimeoutError(error: unknown): boolean {
  return error instanceof Error && /^Request timed out after \d+ms idle$/.test(error.message);
}

function isAbsoluteCapTimeoutError(error: unknown): boolean {
  return error instanceof Error && /^Request timed out after \d+ms$/.test(error.message);
}

async function readWorkerReadyStream(budgetMs: number): Promise<ReadyStreamRead> {
  let stream: Awaited<ReturnType<typeof fetchStreamWithIdleTimeout>>;
  try {
    stream = await fetchStreamWithIdleTimeout(buildWorkerUrl('/api/ready'), { method: 'GET' }, {
      idleTimeoutMs: READY_STREAM_IDLE_TIMEOUT_MS,
      absoluteCapMs: Math.max(1, budgetMs),
    });
  } catch (error: unknown) {
    if (isIdleTimeoutError(error)) return { outcome: 'unresponsive', detail: 'no response headers within the idle window' };
    if (isAbsoluteCapTimeoutError(error)) return { outcome: 'still_booting', detail: 'budget spent before response headers' };
    logger.debug('SYSTEM', 'Worker /api/ready connection failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { outcome: 'not_running' };
  }

  const releaseStream = (): Promise<void> => stream.cancel().catch((error: unknown) => {
    logger.debug('SYSTEM', 'Releasing the /api/ready body failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  const contentType = stream.headers?.get('content-type') ?? '';
  if (!stream.ok || !contentType.includes('text/event-stream')) {
    clearUnresponsiveWorkerRecord();
    await releaseStream();
    return { outcome: 'unsupported' };
  }

  let lastPhase: string | null = null;
  try {
    for await (const event of readSseEvents(stream.chunks)) {
      if (event.event !== 'phase') continue;
      const parsed = JSON.parse(event.data) as { phase?: unknown; message?: unknown };
      lastPhase = typeof parsed.phase === 'string' ? parsed.phase : null;
      if (lastPhase === 'ready') {
        clearUnresponsiveWorkerRecord();
        await releaseStream();
        return { outcome: 'ready' };
      }
      if (lastPhase === 'failed') {
        await releaseStream();
        return { outcome: 'failed', detail: typeof parsed.message === 'string' ? parsed.message : 'unknown init failure' };
      }
    }
  } catch (error: unknown) {
    if (isAbsoluteCapTimeoutError(error)) {
      clearUnresponsiveWorkerRecord();
      return { outcome: 'still_booting', detail: `last phase ${lastPhase ?? 'none'}` };
    }
    if (isIdleTimeoutError(error)) {
      return { outcome: 'unresponsive', detail: `silent past the idle window after response headers (last phase ${lastPhase ?? 'none'})` };
    }
    return { outcome: 'wedged', detail: `stream error: ${error instanceof Error ? error.message : String(error)} (last phase ${lastPhase ?? 'none'})` };
  }
  return { outcome: 'wedged', detail: `stream closed before ready/failed (last phase ${lastPhase ?? 'none'})` };
}

async function pollLegacyWorkerReadiness(timeoutMs: number): Promise<WorkerReadyResult> {
  if (timeoutMs <= 0) {
    try {
      return await isWorkerReady() ? { outcome: 'ready' } : { outcome: 'still_booting' };
    } catch (error: unknown) {
      logger.debug('SYSTEM', 'Worker readiness check threw', {}, error instanceof Error ? error : new Error(String(error)));
      return { outcome: 'still_booting' };
    }
  }
  const start = Date.now();
  do {
    const waitLeftMs = timeoutMs - (Date.now() - start);
    try {
      if (await isWorkerReady(Math.max(1, Math.min(HEALTH_CHECK_TIMEOUT_MS, waitLeftMs)))) return { outcome: 'ready' };
    } catch (error: unknown) {
      logger.debug('SYSTEM', 'Worker readiness check threw', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const remainingMs = timeoutMs - (Date.now() - start);
    if (remainingMs <= 0) break;
    await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, remainingMs)));
  } while (Date.now() - start < timeoutMs);
  return { outcome: 'still_booting', detail: 'legacy /api/readiness never reported ready' };
}

/**
 * `bounded` callers hold a hard deadline, so legacy polling after an
 * unsupported /api/ready answer gets only what the stream attempt left.
 */
async function waitForWorkerReadiness(
  timeoutMs: number = HOOK_READINESS_TIMEOUT_MS,
  bounded = false,
): Promise<WorkerReadyResult> {
  const startedAt = Date.now();
  const budgetMs = timeoutMs > 0 ? timeoutMs : HEALTH_CHECK_TIMEOUT_MS;
  const read = await readWorkerReadyStream(budgetMs);
  if (read.outcome === 'ready') clearNeverReadyRecycleRecord();
  if (read.outcome !== 'unsupported') return read;
  logger.debug('SYSTEM', 'Worker has no /api/ready stream; falling back to /api/readiness');
  if (!bounded) return pollLegacyWorkerReadiness(timeoutMs);
  const leftMs = budgetMs - (Date.now() - startedAt);
  if (leftMs < MIN_WORKER_BUDGET_MS) {
    return { outcome: 'still_booting', detail: 'budget spent before legacy /api/readiness polling' };
  }
  return pollLegacyWorkerReadiness(leftMs);
}

async function fetchWorkerHealthVersion(timeoutMs: number = HEALTH_CHECK_TIMEOUT_MS): Promise<string | null> {
  try {
    const response = await workerHttpRequest('/api/health', { timeoutMs });
    const body = await response.json() as { version?: unknown };
    return typeof body.version === 'string' ? body.version : null;
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.debug('SYSTEM', 'Worker health-version fetch failed', {}, err);
    return null;
  }
}

async function waitForWorkerPortReleased(timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return false;
    if ((await classifyPortOccupancy(getWorkerPort(), Math.min(1000, remainingMs))) === 'free') return true;
    const pauseMs = Math.min(200, deadline - Date.now());
    if (pauseMs > 0) await new Promise<void>(resolve => setTimeout(resolve, pauseMs));
  }
}

function workerBuildKey(script: WorkerScriptCandidate | null, expectedVersion: string): string | null {
  if (!script) return null;
  try {
    const stat = statSync(script.scriptPath);
    return JSON.stringify([script.scriptPath, expectedVersion, stat.size, stat.mtimeMs, stat.ctimeMs]);
  } catch {
    return null;
  }
}

function failedRecyclePath(): string {
  return path.join(resolveDataDir(), 'worker-version-recycle.json');
}

function alreadyRecycledBundle(buildKey: string | null, workerVersion: string | null): boolean {
  if (buildKey === null || workerVersion === null) return false;
  try {
    const previous = JSON.parse(readFileSync(failedRecyclePath(), 'utf-8'));
    return previous?.buildKey === buildKey && previous?.workerVersion === workerVersion;
  } catch {
    return false;
  }
}

async function warnIfVersionStillMismatched(
  expectedPluginVersion: string,
  buildKey: string | null = null,
  timeoutMs: number = HEALTH_CHECK_TIMEOUT_MS,
): Promise<void> {
  const observedVersion = await fetchWorkerHealthVersion(timeoutMs);
  if (observedVersion !== null && observedVersion !== expectedPluginVersion) {
    if (buildKey !== null) {
      try {
        writeJsonFileAtomic(failedRecyclePath(), { buildKey, workerVersion: observedVersion });
      } catch (error: unknown) {
        logger.warn('SYSTEM', 'Could not persist the failed worker version recycle', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    logger.warn('SYSTEM', 'Worker is ready but still reports a stale version; rebuild or reinstall the worker bundle before retrying', {
      pluginVersion: expectedPluginVersion,
      workerVersion: observedVersion,
    });
  }
}

const UNRESPONSIVE_WORKER_WEDGED_AFTER_MS = 30_000;

interface UnresponsiveWorkerRecord {
  pid: number;
  firstUnresponsiveAtEpochMs: number;
}

function unresponsiveWorkerRecordPath(): string {
  return path.join(resolveDataDir(), 'worker-unresponsive.json');
}

function readUnresponsiveWorkerRecord(): UnresponsiveWorkerRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(unresponsiveWorkerRecordPath(), 'utf-8')) as Partial<UnresponsiveWorkerRecord>;
    if (typeof parsed?.pid !== 'number' || typeof parsed?.firstUnresponsiveAtEpochMs !== 'number') return null;
    return { pid: parsed.pid, firstUnresponsiveAtEpochMs: parsed.firstUnresponsiveAtEpochMs };
  } catch {
    return null;
  }
}

function clearUnresponsiveWorkerRecord(): void {
  const recordPath = unresponsiveWorkerRecordPath();
  if (!existsSync(recordPath)) return;
  try {
    unlinkSync(recordPath);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Could not clear the unresponsive-worker record', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function unresponsiveWorkerIsWedged(nowEpochMs: number = Date.now()): boolean {
  const ownerPid = readOwnedWorkerPidInfo()?.pid ?? null;
  if (ownerPid === null) return false;
  const previous = readUnresponsiveWorkerRecord();
  if (previous !== null && previous.pid === ownerPid) {
    return nowEpochMs - previous.firstUnresponsiveAtEpochMs >= UNRESPONSIVE_WORKER_WEDGED_AFTER_MS;
  }
  try {
    writeJsonFileAtomic(unresponsiveWorkerRecordPath(), { pid: ownerPid, firstUnresponsiveAtEpochMs: nowEpochMs });
  } catch (error: unknown) {
    logger.warn('SYSTEM', 'Could not persist the unresponsive-worker record', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return false;
}

interface NeverReadyRecycleRecord {
  buildKey: string;
  failureMessage: string;
  refusalLogged?: boolean;
}

function neverReadyRecyclePath(): string {
  return path.join(resolveDataDir(), 'worker-never-ready-recycle.json');
}

function readNeverReadyRecycleRecord(): NeverReadyRecycleRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(neverReadyRecyclePath(), 'utf-8')) as Partial<NeverReadyRecycleRecord>;
    if (typeof parsed?.buildKey !== 'string' || typeof parsed?.failureMessage !== 'string') return null;
    return { buildKey: parsed.buildKey, failureMessage: parsed.failureMessage, refusalLogged: parsed.refusalLogged === true };
  } catch {
    return null;
  }
}

function writeNeverReadyRecycleRecord(record: NeverReadyRecycleRecord): void {
  try {
    writeJsonFileAtomic(neverReadyRecyclePath(), record);
  } catch (error: unknown) {
    logger.warn('SYSTEM', 'Could not persist the never-ready worker recycle', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function clearNeverReadyRecycleRecord(): void {
  const recordPath = neverReadyRecyclePath();
  if (!existsSync(recordPath)) return;
  try {
    unlinkSync(recordPath);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Could not clear the never-ready worker recycle record', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function neverReadyBuildKey(script: WorkerScriptCandidate | null): string {
  return workerBuildKey(script, script?.version ?? 'unknown') ?? 'unresolved-worker-bundle';
}

function neverReadyFailureMessage(readiness: WorkerReadyResult): string {
  return readiness.outcome === 'failed' ? (readiness.detail ?? 'unknown init failure') : readiness.outcome;
}

function neverReadyWorkerMayBeRecycled(readiness: WorkerReadyResult, buildKey: string): boolean {
  if (readiness.outcome === 'unresponsive' && !unresponsiveWorkerIsWedged()) {
    logger.warn('SYSTEM', 'Worker went silent on /api/ready; skipping this hook without killing it', {
      detail: readiness.detail,
      wedgedAfterMs: UNRESPONSIVE_WORKER_WEDGED_AFTER_MS,
    });
    return false;
  }
  const failureMessage = neverReadyFailureMessage(readiness);
  const previous = readNeverReadyRecycleRecord();
  if (previous !== null && previous.buildKey === buildKey && previous.failureMessage === failureMessage) {
    if (!previous.refusalLogged) {
      logger.error('SYSTEM', 'Worker keeps failing to start the same way after a recycle; not recycling again. Run `npx memindex doctor` and check the worker logs', {
        outcome: readiness.outcome,
        failureMessage,
        logsDir: path.join(resolveDataDir(), 'logs'),
      });
      writeNeverReadyRecycleRecord({ ...previous, refusalLogged: true });
    } else {
      logger.debug('SYSTEM', 'Never-ready worker recycle already refused for this bundle and failure', { failureMessage });
    }
    return false;
  }
  return true;
}

function recordNeverReadyRecycle(readiness: WorkerReadyResult, buildKey: string): void {
  writeNeverReadyRecycleRecord({ buildKey, failureMessage: neverReadyFailureMessage(readiness) });
  clearUnresponsiveWorkerRecord();
}

async function isWorkerPortAlive(deadline: number = Number.POSITIVE_INFINITY): Promise<boolean> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return false;
  let healthy: boolean;
  try {
    healthy = await isWorkerHealthy(Math.min(HEALTH_CHECK_TIMEOUT_MS, remainingMs));
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Worker health check threw', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
  return healthy;
}

async function killWorkerForRecycle(
  deadlineAt: number | null,
  outOfBudget: (step: string) => boolean,
): Promise<boolean> {
  const stalePidInfo = readOwnedWorkerPidInfo();
  if (stalePidInfo === null || stalePidInfo.port !== getWorkerPort()) {
    logger.error('SYSTEM', 'Stale worker is serving the port but the PID file does not identify it; kill the memindex worker process manually', {
      port: getWorkerPort(),
      pidFilePid: stalePidInfo?.pid ?? null,
      pidFilePort: stalePidInfo?.port ?? null,
    });
    return false;
  }
  if (outOfBudget('stale-worker recycle')) return false;
  try {
    await killProcessTree(stalePidInfo.pid, { signalMode: 'immediate' });
  } catch (error: unknown) {
    logger.error('SYSTEM', 'Could not kill stale worker', {
      pid: stalePidInfo.pid,
      port: stalePidInfo.port,
    }, error instanceof Error ? error : new Error(String(error)));
    return false;
  }
  if (!(await waitForWorkerPortReleased(boundedByBudget(5000, deadlineAt)))) {
    if (outOfBudget('stale port release')) return false;
    orphanedPortDiagnosis = getWorkerPort();
    logger.error('SYSTEM', 'Stale worker port still open after SIGKILL; skipping spawn this hook event', {
      pid: stalePidInfo.pid,
      port: getWorkerPort(),
      fix: ORPHANED_PORT_REMEDIATION,
    });
    return false;
  }
  return true;
}

type StandbyHandover = 'promoted' | 'old-stopped' | 'kept-old' | 'failed';

interface StandbyHealth {
  answered: boolean;
  version: string | null;
}

function standbyUrl(port: number, apiPath: string): string {
  return `http://127.0.0.1:${port}${apiPath}`;
}

async function probeStandby(record: WorkerStandbyRecord, timeoutMs: number): Promise<StandbyHealth> {
  if (timeoutMs <= 0) return { answered: false, version: null };
  try {
    const response = await fetchWithTimeout(standbyUrl(record.port, '/api/health'), {}, timeoutMs);
    const body = await response.json() as { pid?: unknown; standby?: unknown; version?: unknown };
    if (body.pid !== record.pid || body.standby !== true) return { answered: false, version: null };
    return { answered: true, version: typeof body.version === 'string' ? body.version : null };
  } catch {
    return { answered: false, version: null };
  }
}

function stopStandbyProcess(record: WorkerStandbyRecord): void {
  try {
    process.kill(record.pid, 'SIGKILL');
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Could not stop the standby worker', {
      pid: record.pid,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  clearStandbyRecord(record.pid);
}

type StandbySearch =
  | { kind: 'ready'; record: WorkerStandbyRecord }
  | { kind: 'failed'; reason: string }
  | { kind: 'out-of-budget' };

async function findOrStartStandby(
  scriptPath: string | null,
  expectedVersion: string,
  buildKey: string | null,
  deadlineAt: number | null,
): Promise<StandbySearch> {
  const search = await searchForStandby(scriptPath, expectedVersion, buildKey, deadlineAt);
  if (search.kind !== 'out-of-budget') clearStandbyAttempt();
  return search;
}

async function searchForStandby(
  scriptPath: string | null,
  expectedVersion: string,
  buildKey: string | null,
  deadlineAt: number | null,
): Promise<StandbySearch> {
  const existing = readStandbyRecord();
  const health = existing === null
    ? null
    : await probeStandby(existing, boundedByBudget(HEALTH_CHECK_TIMEOUT_MS, deadlineAt));
  if (existing !== null && health !== null) {
    if (health.answered && health.version === expectedVersion) {
      logger.info('SYSTEM', 'Found the updated worker already waiting to take over', { pid: existing.pid, port: existing.port });
      return { kind: 'ready', record: existing };
    }
  }

  const notAnswered: StandbySearch = {
    kind: 'failed',
    reason: `it did not answer its health check within ${Math.round(STANDBY_HEALTH_WAIT_MS / 1000)} seconds; the worker log has the reason`,
  };

  if (existing !== null && health !== null) {
    if (health.answered) {
      stopStandbyProcess(existing);
    } else {
      const startedAtMs = Date.parse(existing.startedAt);
      const ageMs = Number.isFinite(startedAtMs) ? Date.now() - startedAtMs : Number.POSITIVE_INFINITY;
      if (ageMs < STANDBY_SELF_EXIT_MS && isPidAlive(existing.pid)) {
        const ownDeadline = Math.min(
          startedAtMs + STANDBY_SELF_EXIT_MS,
          Math.max(startedAtMs + STANDBY_HEALTH_WAIT_MS, Date.now() + 2_000),
        );
        const waited = await waitForStandby(expectedVersion, ownDeadline, deadlineAt, notAnswered);
        if (waited.kind === 'failed') clearStandbyRecord(existing.pid);
        return waited;
      }
      clearStandbyRecord(existing.pid);
    }
  }

  const attempt = buildKey === null ? null : readStandbyAttempt();
  if (attempt !== null && attempt.buildKey === buildKey) {
    if (Date.now() - attempt.launchedAtMs >= STANDBY_HEALTH_WAIT_MS) return notAnswered;
    return waitForStandby(expectedVersion, attempt.launchedAtMs + STANDBY_HEALTH_WAIT_MS, deadlineAt, notAnswered);
  }

  const runtimePath = resolveWorkerRuntimePath();
  if (!runtimePath) {
    return { kind: 'failed', reason: 'Bun, which runs the worker, was not found' };
  }
  if (!scriptPath) {
    return { kind: 'failed', reason: 'the new worker program (worker-service.cjs) was not found' };
  }

  logger.info('SYSTEM', 'Starting the updated worker next to the running one', { runtimePath, scriptPath });
  let spawned: number | undefined;
  try {
    spawned = spawnDetachedWorkerDaemon(
      runtimePath,
      scriptPath,
      sanitizeEnv({
        ...process.env,
        MEMINDEX_WORKER_PORT: String(getWorkerPort()),
        [WORKER_STANDBY_ENV]: '1',
      }),
      process.platform,
    );
  } catch (error: unknown) {
    return { kind: 'failed', reason: `it could not be launched (${error instanceof Error ? error.message : String(error)})` };
  }
  if (spawned === undefined) {
    return { kind: 'failed', reason: 'it could not be launched' };
  }
  const launchedAtMs = Date.now();
  if (buildKey !== null) writeStandbyAttempt({ buildKey, launchedAtMs });
  return waitForStandby(expectedVersion, launchedAtMs + STANDBY_HEALTH_WAIT_MS, deadlineAt, notAnswered);
}

async function waitForStandby(
  expectedVersion: string,
  ownDeadline: number,
  deadlineAt: number | null,
  notAnswered: StandbySearch,
): Promise<StandbySearch> {
  const waitUntil = Math.min(ownDeadline, deadlineAt ?? Number.POSITIVE_INFINITY);
  while (Date.now() < waitUntil) {
    const record = readStandbyRecord();
    if (record !== null) {
      const health = await probeStandby(record, Math.min(1000, waitUntil - Date.now()));
      if (health.answered) {
        if (health.version === expectedVersion) return { kind: 'ready', record };
        stopStandbyProcess(record);
        return {
          kind: 'failed',
          reason: `it reports version ${health.version ?? 'unknown'} instead of ${expectedVersion}; the installed files are mislabelled`,
        };
      }
    }
    const pauseMs = Math.min(200, waitUntil - Date.now());
    if (pauseMs > 0) await new Promise<void>(resolve => setTimeout(resolve, pauseMs));
  }
  if (Date.now() < ownDeadline) return { kind: 'out-of-budget' };
  return notAnswered;
}

async function promoteStandby(record: WorkerStandbyRecord, timeoutMs: number): Promise<string | null> {
  try {
    if (!(await verifyWorkerIdentity(standbyUrl(record.port, ''), { timeoutMs, fetchImpl: workerFetch }))) {
      return 'the standby worker did not prove it holds this install\'s secret';
    }
    const response = await fetchWithTimeout(standbyUrl(record.port, '/api/admin/promote'), withWorkerAuth({ method: 'POST' }), timeoutMs);
    if (response.ok) return null;
    const body = await response.json().catch(() => ({})) as { message?: unknown };
    return typeof body.message === 'string' ? body.message : `HTTP ${response.status}`;
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function handOverToStandby(options: {
  scriptPath: string | null;
  pluginVersion: string;
  workerVersion: string | null;
  buildKey: string | null;
  deadlineAt: number | null;
  outOfBudget: (step: string) => boolean;
}): Promise<StandbyHandover> {
  const { scriptPath, pluginVersion, workerVersion, buildKey, deadlineAt, outOfBudget } = options;
  const runningVersion = workerVersion ?? 'unknown';

  const recentFailure = recentStandbyFailure(buildKey);
  if (recentFailure !== null) {
    logger.debug('SYSTEM', 'Keeping the running worker: this update failed to start a short while ago', {
      pluginVersion,
      workerVersion,
      failedAt: recentFailure.failedAt,
      reason: recentFailure.reason,
    });
    return 'kept-old';
  }

  const incumbent = readOwnedWorkerPidInfo();
  if (incumbent === null || incumbent.port !== getWorkerPort()) {
    workerFailureReason = 'worker_ownership_unverified';
    logger.error('SYSTEM', 'Stale worker is serving the port but the PID file does not identify it; kill the memindex worker process manually', {
      port: getWorkerPort(),
      pidFilePid: incumbent?.pid ?? null,
      pidFilePort: incumbent?.port ?? null,
    });
    return 'failed';
  }

  if (!acquireSpawnLock()) {
    logger.info('SYSTEM', 'Another launcher is starting the updated worker; the running worker keeps serving meanwhile');
    return 'kept-old';
  }
  let keepLock = false;
  try {
    const search = await findOrStartStandby(scriptPath, pluginVersion, buildKey, deadlineAt);
    if (search.kind === 'out-of-budget') {
      logger.info('SYSTEM', 'The updated worker is still starting; the running worker keeps serving until a later hook hands over', {
        pluginVersion,
        workerVersion,
      });
      return 'kept-old';
    }
    if (search.kind === 'failed') {
      if (buildKey !== null) recordStandbyFailure(buildKey, search.reason);
      logger.error(
        'SYSTEM',
        `The updated MemIndex worker (version ${pluginVersion}) did not start, so the running worker (version ${runningVersion}) keeps serving: ${search.reason}. MemIndex tries the update again in ${Math.round(STANDBY_FAILURE_BACKOFF_MS / 60_000)} minutes, or as soon as the plugin is reinstalled.`,
        { pluginVersion, workerVersion, scriptPath },
      );
      return 'kept-old';
    }

    if (outOfBudget('stale-worker recycle')) return 'kept-old';
    if (!(await killWorkerForRecycle(deadlineAt, outOfBudget))) return 'failed';

    keepLock = true;
    const promoteError = await promoteStandby(search.record, boundedByBudget(10_000, deadlineAt));
    if (promoteError === null) {
      clearStandbyFailure();
      logger.info('SYSTEM', 'The updated worker took over from the old one', {
        from: workerVersion,
        to: pluginVersion,
        pid: search.record.pid,
      });
      return 'promoted';
    }
    logger.warn('SYSTEM', 'The updated worker could not take over the worker port; starting a new worker the usual way', {
      pluginVersion,
      reason: promoteError,
    });
    return 'old-stopped';
  } finally {
    if (!keepLock) releaseSpawnLock();
  }
}

let keptNewerWorkerLogged = false;

export async function ensureWorkerRunning(timeoutMs?: number): Promise<boolean> {
  workerFailureReason = null;
  orphanedPortDiagnosis = null;
  unbindablePortDiagnosis = null;
  const deadlineAt = timeoutMs === undefined ? null : Date.now() + timeoutMs;
  const outOfBudget = (step: string): boolean => {
    if (!isBudgetExhausted(deadlineAt)) return false;
    workerFailureReason = 'recovery_budget_exhausted';
    logger.warn('SYSTEM', 'Worker check ran out of the hook budget; skipping the rest this hook event', {
      step,
      budgetMs: timeoutMs,
    });
    return true;
  };
  const probeTimeoutMs = (): number | undefined =>
    deadlineAt === null ? undefined : boundedByBudget(HEALTH_CHECK_TIMEOUT_MS, deadlineAt);
  const preSpawnDeadline = Math.min(Date.now() + 5000, deadlineAt ?? Number.POSITIVE_INFINITY);

  const resolvedScript = resolveWorkerScript();

  let expectedPluginVersion: string | null = null;
  let recycleBuildKey: string | null = null;
  let recycledStaleWorker = false;
  let spawnLockFromHandover = false;
  let promotedStandby = false;
  let neverReadyReadiness: WorkerReadyResult | null = null;
  let neverReadyRecycleBuildKey: string | null = null;
  const autostartDisabled = isWorkerAutostartDisabled(loadFromFileOnce());

  if (outOfBudget('health probe')) return false;
  if (await isWorkerPortAlive(preSpawnDeadline)) {
    if (outOfBudget('version probe')) return false;
    const { matches, pluginVersion, workerVersion } = await checkVersionMatch(
      getWorkerPort(),
      resolvedScript?.version ?? null,
      probeTimeoutMs(),
    );
    if (pluginVersion !== 'unknown') {
      expectedPluginVersion = pluginVersion;
    }
    if (matches) {
      if (outOfBudget('readiness wait')) return false;
      const readiness = await waitForWorkerReadiness(boundedByBudget(HOOK_READINESS_TIMEOUT_MS, deadlineAt));
      if (readiness.outcome === 'ready') {
        if (expectedPluginVersion !== null && !isBudgetExhausted(deadlineAt)) {
          await warnIfVersionStillMismatched(expectedPluginVersion, null, probeTimeoutMs());
        }
        return true;
      }

      if (readiness.outcome === 'still_booting' || readiness.outcome === 'not_running') {
        workerFailureReason = 'worker_not_ready';
        logger.warn('SYSTEM', 'Worker is healthy but not ready yet; skipping hook API call', {
          outcome: readiness.outcome,
          detail: readiness.detail,
        });
        return false;
      }

      if (autostartDisabled) {
        logger.warn('SYSTEM', 'Worker will never become ready; MEMINDEX_WORKER_AUTOSTART=false, so leaving it to whatever manages it', {
          outcome: readiness.outcome,
          detail: readiness.detail,
        });
        return false;
      }

      neverReadyRecycleBuildKey = neverReadyBuildKey(resolvedScript);
      if (!neverReadyWorkerMayBeRecycled(readiness, neverReadyRecycleBuildKey)) return false;
      neverReadyReadiness = readiness;

      logger.info('SYSTEM', 'Worker will never become ready — recycling wedged worker', {
        outcome: readiness.outcome,
        detail: readiness.detail,
        version: workerVersion,
      });
    } else {
      const change = workerVersion === null ? 'unreadable' : workerVersionChange(pluginVersion, workerVersion);
      if (change !== 'upgrade') {
        // Only a strictly newer plugin replaces the worker. An older session (one started before an
        // update) used to swap the newer worker back out, cutting off notes being written.
        if (!keptNewerWorkerLogged) {
          keptNewerWorkerLogged = true;
          logger.info('SYSTEM', change === 'plugin-older'
            ? 'This plugin is older than the running worker, so the running worker stays; update this session (npx memindex update) to use the newer one'
            : 'Could not tell which of the plugin and the running worker is newer, so the running worker stays', {
            pluginVersion,
            workerVersion,
          });
        }
        if (outOfBudget('readiness wait')) return false;
        return (await waitForWorkerReadiness(boundedByBudget(HOOK_READINESS_TIMEOUT_MS, deadlineAt))).outcome === 'ready';
      }
      if (autostartDisabled) {
        logger.warn('SYSTEM', 'Worker version differs from the installed plugin; MEMINDEX_WORKER_AUTOSTART=false, so using it as is', {
          pluginVersion,
          workerVersion,
        });
        if (outOfBudget('readiness wait')) return false;
        return (await waitForWorkerReadiness(boundedByBudget(HOOK_READINESS_TIMEOUT_MS, deadlineAt))).outcome === 'ready';
      }
      recycleBuildKey = workerBuildKey(resolvedScript, pluginVersion);
      if (alreadyRecycledBundle(recycleBuildKey, workerVersion)) {
        logger.warn('SYSTEM', 'Skipping repeated worker recycle: the unchanged bundle still reports a stale version; rebuild or reinstall it', {
          pluginVersion,
          workerVersion,
          scriptPath: resolvedScript?.scriptPath,
        });
        if (outOfBudget('readiness wait')) return false;
        return (await waitForWorkerReadiness(boundedByBudget(HOOK_READINESS_TIMEOUT_MS, deadlineAt))).outcome === 'ready';
      }

      logger.info('SYSTEM', 'Worker version changed — starting the new worker before stopping the old one', {
        pluginVersion,
        workerVersion,
      });
      const handover = await handOverToStandby({
        scriptPath: resolvedScript?.scriptPath ?? null,
        pluginVersion,
        workerVersion,
        buildKey: recycleBuildKey,
        deadlineAt,
        outOfBudget,
      });
      if (handover === 'failed') return false;
      if (handover === 'kept-old') {
        if (outOfBudget('readiness wait')) return false;
        return (await waitForWorkerReadiness(boundedByBudget(HOOK_READINESS_TIMEOUT_MS, deadlineAt))).outcome === 'ready';
      }
      spawnLockFromHandover = true;
      promotedStandby = handover === 'promoted';
    }
    if (!spawnLockFromHandover && !(await killWorkerForRecycle(deadlineAt, outOfBudget))) return false;
    if (neverReadyReadiness !== null && neverReadyRecycleBuildKey !== null) {
      recordNeverReadyRecycle(neverReadyReadiness, neverReadyRecycleBuildKey);
    }
    recycledStaleWorker = true;
  }

  if (autostartDisabled) {
    logger.debug('SYSTEM', 'Worker not running and MEMINDEX_WORKER_AUTOSTART=false — not lazy-spawning');
    return false;
  }

  const scriptPath = resolvedScript?.scriptPath ?? null;

  if (outOfBudget('lazy spawn')) {
    if (spawnLockFromHandover) releaseSpawnLock();
    return false;
  }
  const spawnLockHeld = spawnLockFromHandover || acquireSpawnLock();
  try {
    if (spawnLockHeld && !promotedStandby) {
      if (!recycledStaleWorker && !(await preSpawnPortIsFree(preSpawnDeadline, deadlineAt, scriptPath))) return false;
      const runtimePath = resolveWorkerRuntimePath();
      if (!runtimePath) {
        workerFailureReason = 'worker_spawn_failed';
        logger.warn('SYSTEM', 'Cannot lazy-spawn worker: Bun runtime not found (PATH, BUN / BUN_PATH / BUN_INSTALL, or ~/.bun/bin)');
        return false;
      }
      if (!scriptPath) {
        workerFailureReason = 'worker_spawn_failed';
        logger.warn('SYSTEM', 'Cannot lazy-spawn worker: worker-service.cjs not found in plugin/scripts');
        return false;
      }
      logger.info('SYSTEM', 'Worker not running — lazy-spawning', { runtimePath, scriptPath });

      try {
        const spawned = spawnDetachedWorkerDaemon(
          runtimePath,
          scriptPath,
          sanitizeEnv({
            ...process.env,
            MEMINDEX_WORKER_PORT: String(getWorkerPort()),
          }),
          process.platform,
        );
        if (spawned === undefined) {
          workerFailureReason = 'worker_spawn_failed';
          return false;
        }
      } catch (error: unknown) {
        workerFailureReason = 'worker_spawn_failed';
        if (error instanceof Error) {
          logger.error('SYSTEM', 'Lazy-spawn of worker failed', { runtimePath, scriptPath }, error);
        } else {
          logger.error('SYSTEM', 'Lazy-spawn of worker failed (non-Error)', {
            runtimePath, scriptPath, error: String(error),
          });
        }
        return false;
      }
    } else if (!spawnLockHeld) {
      logger.info('SYSTEM', 'Another launcher holds the spawn lock — skipping lazy-spawn and waiting for its worker');
    }

    const alive = await waitForWorkerPort({ attempts: 6, backoffMs: 500, deadlineAt });
    if (!alive) {
      if (outOfBudget('cold-boot port wait')) return false;
      logger.warn('SYSTEM', spawnLockHeld
        ? 'Worker port did not open after lazy-spawn within the cold-boot wait (~15s)'
        : 'Spawn-lock holder\'s worker port did not open within the cold-boot wait (~15s)');
      if (
        readOwnedWorkerPidInfo() === null
        && (await isPortInUse(getWorkerPort(), deadlineAt === null ? undefined : boundedByBudget(5000, deadlineAt)))
      ) {
        orphanedPortDiagnosis = getWorkerPort();
        logger.error('SYSTEM', 'Worker port is occupied but the listener does not answer health and its ownership could not be verified', {
          port: orphanedPortDiagnosis,
          fix: ORPHANED_PORT_REMEDIATION,
        });
      }
      return false;
    }
  } finally {
    if (spawnLockHeld) releaseSpawnLock();
  }
  if (outOfBudget('readiness wait')) return false;
  const readiness = await waitForWorkerReadiness(boundedByBudget(HOOK_READINESS_TIMEOUT_MS, deadlineAt));
  if (readiness.outcome !== 'ready') {
    workerFailureReason = 'worker_not_ready';
    logger.warn('SYSTEM', 'Worker lazy-spawned but did not become ready before hook readiness timeout', {
      outcome: readiness.outcome,
      detail: readiness.detail,
    });
    return false;
  }
  if (expectedPluginVersion !== null && !isBudgetExhausted(deadlineAt)) {
    await warnIfVersionStillMismatched(expectedPluginVersion, recycleBuildKey, probeTimeoutMs());
  }
  return true;
}

const ORPHANED_PORT_REMEDIATION =
  'Run `npx memindex doctor` and verify which process owns the port before stopping anything. Change MEMINDEX_WORKER_PORT only if another application needs this port';

let workerFailureReason: WorkerFailureReason | null = null;

function currentWorkerFailureReason(): WorkerFailureReason | null {
  if (unbindablePortDiagnosis !== null) return 'port_unbindable';
  if (orphanedPortDiagnosis !== null) return 'port_occupied_unknown';
  return workerFailureReason;
}

let orphanedPortDiagnosis: number | null = null;

let unbindablePortDiagnosis: number | null = null;

async function preSpawnPortIsFree(deadline: number, hookDeadlineAt: number | null, scriptPath: string | null): Promise<boolean> {
  let port = getWorkerPort();
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return false;

  const resolved = process.platform === 'win32'
    ? await resolveWorkerPortForBind(port, candidate => probePortBind(candidate, Math.max(1, deadline - Date.now())))
    : null;
  if (resolved) port = resolved.port;
  const occupancy = resolved?.bind.occupancy ?? await classifyPortOccupancy(port, remainingMs);
  if (occupancy === 'free') return true;
  if (occupancy === 'unbindable') {
    unbindablePortDiagnosis = port;
    try {
      writeFileSync(path.join(resolveDataDir(), 'CAPTURE_BROKEN'), `Worker port ${port} cannot be bound (${resolved?.bind.bindErrorCode ?? 'EACCES'}). ${UNBINDABLE_PORT_REMEDIATION}.\n`);
    } catch { }
    logger.error('SYSTEM', 'Worker port cannot be bound (EACCES or EADDRNOTAVAIL) — skipping lazy-spawn', {
      port,
      host: getWorkerHost(),
      fix: UNBINDABLE_PORT_REMEDIATION,
    });
    return false;
  }
  if (occupancy === 'indeterminate') {
    logger.warn('SYSTEM', 'Worker port state could not be determined in time — skipping lazy-spawn', { port });
    return false;
  }

  const reclaim = await reclaimGhostListeningPort(port, { deadlineAt: hookDeadlineAt });
  if (reclaim.reclaimed) {
    logger.info('SYSTEM', 'Reclaimed the worker port before lazy-spawn', { port, killedPids: reclaim.killedPids });
    return true;
  }
  if (reclaim.reason === 'out-of-budget' && hookDeadlineAt !== null) {
    workerFailureReason = 'recovery_budget_exhausted';
    handOffReclaimToDaemon(port, scriptPath);
  }
  if (readOwnedWorkerPidInfo() === null) {
    orphanedPortDiagnosis = port;
  }
  logger.warn('SYSTEM', 'Worker port is held by a listener that does not answer health — skipping lazy-spawn', {
    port,
    reclaimReason: reclaim.reason,
    ...(orphanedPortDiagnosis === port ? { fix: ORPHANED_PORT_REMEDIATION } : {}),
  });
  return false;
}

const RECLAIM_HANDOFF_MIN_SPACING_MS = 30_000;
const RECLAIM_HANDOFF_MAX_IN_FLIGHT_MS = 120_000;

function reclaimHandoffInFlight(markerPath: string): boolean {
  let ageMs: number;
  try { ageMs = Date.now() - statSync(markerPath).mtimeMs; } catch { return false; }
  if (ageMs < RECLAIM_HANDOFF_MIN_SPACING_MS) return true;
  if (ageMs >= RECLAIM_HANDOFF_MAX_IN_FLIGHT_MS) return false;
  try {
    const { daemonPid } = JSON.parse(readFileSync(markerPath, 'utf8'));
    // An unreadable or pid-less marker remains protected until the upper bound.
    return !Number.isInteger(daemonPid) || daemonPid <= 0 || isPidAlive(daemonPid);
  } catch { return true; }
}

function handOffReclaimToDaemon(port: number, scriptPath: string | null): void {
  const markerPath = path.join(resolveDataDir(), 'reclaim-handoff.json');
  if (reclaimHandoffInFlight(markerPath)) return;
  const runtimePath = resolveWorkerRuntimePath();
  if (!runtimePath || !scriptPath) return;
  const writeMarker = (daemonPid: number | null) => {
    writeJsonFileAtomic(markerPath, { hookPid: process.pid, daemonPid, port });
  };
  const clearMarker = () => {
    try { unlinkSync(markerPath); } catch { }
  };
  try {
    writeMarker(null);
  } catch (error: unknown) {
    logger.warn('SYSTEM', 'Could not record the reclaim handoff; skipping detached reclaim', { port },
      error instanceof Error ? error : new Error(String(error)));
    return;
  }
  // The existing daemon rechecks ownership and health without the hook's
  // deadline. The caller holds the spawn lock; the marker bounds later hooks.
  try {
    const daemonPid = spawnDetachedWorkerDaemon(runtimePath, scriptPath, sanitizeEnv({
      ...process.env,
      MEMINDEX_WORKER_PORT: String(port),
    }), process.platform);
    if (daemonPid === undefined) {
      clearMarker();
      return;
    }
    if (daemonPid > 0) {
      try { writeMarker(daemonPid); } catch { /* The pid-less marker stays bounded. */ }
    }
    logger.info('SYSTEM', 'Handed the port reclaim to a detached worker daemon', { port, daemonPid });
  } catch (error: unknown) {
    clearMarker();
    logger.warn('SYSTEM', 'Could not launch the detached reclaim daemon', { port },
      error instanceof Error ? error : new Error(String(error)));
  }
}

let aliveCache: boolean | null = null;
let foreignWorkerDataDir: string | null | undefined;

// The data folder of a worker on our port that writes somewhere else (a test's temporary
// home, say), or null when it is ours or too old to say.
async function readForeignWorkerDataDir(timeoutMs: number): Promise<string | null> {
  if (foreignWorkerDataDir !== undefined) return foreignWorkerDataDir;
  try {
    const challenge = newWorkerChallenge();
    const response = await fetchWithTimeout(healthUrlWithChallenge(buildWorkerUrl(''), challenge), { method: 'GET', redirect: 'error' }, timeoutMs);
    const body = await response.json() as { dataDir?: unknown; proof?: unknown };
    if (workerProofMatches(body.proof, challenge)) recordVerifiedWorker(buildWorkerUrl(''));
    foreignWorkerDataDir = matchWorkerDataDir(body.dataDir, resolveDataDir()) === 'foreign' ? String(body.dataDir) : null;
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Could not read the worker data folder; treating the worker as ours', {
      error: error instanceof Error ? error.message : String(error),
    });
    foreignWorkerDataDir = null;
  }
  if (foreignWorkerDataDir !== null) {
    logger.warn('SYSTEM', 'The worker on this port writes to another data folder; observations wait in the hook spool and prompts and context are not delivered until it is gone', {
      workerDataDir: foreignWorkerDataDir,
      dataDir: resolveDataDir(),
      port: getWorkerPort(),
    });
  }
  return foreignWorkerDataDir;
}

export async function ensureWorkerAliveOnce(timeoutMs?: number): Promise<boolean> {
  if (aliveCache !== null) return aliveCache;
  aliveCache = await ensureWorkerRunning(timeoutMs);
  return aliveCache;
}

async function ensureWorkerReadyWithin(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const remainingMs = () => deadline - Date.now();
  const outOfBudget = (step: string): boolean => {
    if (remainingMs() >= MIN_WORKER_BUDGET_MS) return false;
    logger.debug('SYSTEM', 'Bounded worker startup ran out of budget', { step, budgetMs: timeoutMs });
    return true;
  };

  const first = await waitForWorkerReadiness(Math.max(1, remainingMs()), true);
  if (first.outcome === 'ready') return true;
  if (first.outcome === 'still_booting') {
    logger.warn('SYSTEM', 'Worker is still booting; bounded startup budget spent, skipping this call', {
      detail: first.detail,
      budgetMs: timeoutMs,
    });
    return false;
  }

  const mayLaunch = !isWorkerAutostartDisabled(loadFromFileOnce());
  if (!mayLaunch) return waitForWorkerToListen(deadline);

  const runtimePath = resolveWorkerRuntimePath();
  const scriptPath = resolveWorkerScriptPath();
  if (!runtimePath || !scriptPath) return false;

  if (first.outcome === 'failed' || first.outcome === 'wedged' || first.outcome === 'unresponsive') {
    const buildKey = neverReadyBuildKey(resolveWorkerScript());
    if (!neverReadyWorkerMayBeRecycled(first, buildKey)) return false;
    logger.info('SYSTEM', 'Worker will never become ready — recycling wedged worker', {
      outcome: first.outcome,
      detail: first.detail,
    });
    if (!(await killWorkerForRecycle(deadline, outOfBudget))) return false;
    recordNeverReadyRecycle(first, buildKey);
  }

  const spawnLockHeld = acquireSpawnLock();
  try {
    if (spawnLockHeld) {
      if (process.platform === 'win32' && !(await preSpawnPortIsFree(deadline, deadline, scriptPath))) return false;
      const spawned = spawnDetachedWorkerDaemon(
        runtimePath,
        scriptPath,
        sanitizeEnv({
          ...process.env,
          MEMINDEX_WORKER_PORT: String(getWorkerPort()),
        }),
        process.platform,
      );
      if (spawned === undefined) return false;
    }
    return await waitForWorkerToListen(deadline);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Bounded worker startup failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  } finally {
    if (spawnLockHeld) releaseSpawnLock();
  }
}

async function waitForWorkerToListen(deadline: number): Promise<boolean> {
  while (deadline - Date.now() > 0) {
    const readiness = await waitForWorkerReadiness(Math.max(1, deadline - Date.now()), true);
    if (readiness.outcome === 'ready') return true;
    if (readiness.outcome !== 'not_running') {
      logger.debug('SYSTEM', 'Bounded worker startup did not reach ready', {
        outcome: readiness.outcome,
        detail: readiness.detail,
      });
      return false;
    }
    const waitMs = Math.min(100, deadline - Date.now());
    if (waitMs > 0) await new Promise<void>(resolve => setTimeout(resolve, waitMs));
  }
  return false;
}

type PortDiagnosis =
  | { kind: 'unbindable'; port: number }
  | { kind: 'orphaned'; port: number };

interface HookFailureState {
  consecutiveFailures: number;
  lastFailureAt: number;
  thresholdTripped: boolean;
  notifiedSessionIds?: string[];
  portDiagnosis?: PortDiagnosis;
}

function getCurrentPortDiagnosis(): PortDiagnosis | undefined {
  if (unbindablePortDiagnosis !== null) {
    return { kind: 'unbindable', port: unbindablePortDiagnosis };
  }
  if (orphanedPortDiagnosis !== null) {
    return { kind: 'orphaned', port: orphanedPortDiagnosis };
  }
  return undefined;
}

function parsePortDiagnosis(value: unknown): PortDiagnosis | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as { kind?: unknown; port?: unknown };
  if (
    (candidate.kind === 'unbindable' || candidate.kind === 'orphaned')
    && typeof candidate.port === 'number'
    && Number.isInteger(candidate.port)
    && candidate.port > 0
  ) {
    return { kind: candidate.kind, port: candidate.port };
  }
  return undefined;
}

const FAIL_LOUD_DEFAULT_THRESHOLD = 3;
const MAX_NOTIFIED_SESSION_IDS = 20;
const HOOK_FAILURE_LOCK_WAIT_MS = 1_000;
const HOOK_FAILURE_LOCK_RETRY_MS = 10;
const HOOK_FAILURE_LOCK_STALE_MS = 5_000;
// Under a hook deadline a busy lock is given up on quickly; the next hook updates the state instead.
const HOOK_FAILURE_BOUNDED_LOCK_WAIT_MS = 100;
const HOOK_FAILURE_RESET_LOCK_WAIT_MS = HOOK_FAILURE_LOCK_STALE_MS + HOOK_FAILURE_LOCK_WAIT_MS;

function getStateDir(): string {
  return path.join(resolveDataDir(), 'state');
}

function getHookFailuresPath(): string {
  return path.join(getStateDir(), 'hook-failures.json');
}

function getHookFailuresLockPath(): string {
  return path.join(getStateDir(), 'hook-failures.lock');
}

async function acquireHookFailureLock(waitMs = HOOK_FAILURE_LOCK_WAIT_MS): Promise<string | null> {
  const stateDir = getStateDir();
  const lockPath = getHookFailuresLockPath();
  const token = randomUUID();
  const payload = JSON.stringify({ pid: process.pid, token });
  const deadline = Date.now() + waitMs;

  while (Date.now() <= deadline) {
    try {
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(lockPath, payload, { flag: 'wx' });
      return token;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        logger.warn('SYSTEM', 'Hook-failure lock unavailable; skipping failure-state update', {
          lockPath,
          code,
        }, err);
        return null;
      }

      let mtimeMs: number;
      try {
        mtimeMs = statSync(lockPath).mtimeMs;
      } catch {
        continue;
      }

      if (Date.now() - mtimeMs > HOOK_FAILURE_LOCK_STALE_MS) {
        let recheckedMtimeMs: number;
        try {
          recheckedMtimeMs = statSync(lockPath).mtimeMs;
        } catch {
          continue;
        }
        if (recheckedMtimeMs === mtimeMs) {
          try {
            unlinkSync(lockPath);
            continue;
          } catch {
          }
        }
      }

      await new Promise(resolve => setTimeout(resolve, HOOK_FAILURE_LOCK_RETRY_MS));
    }
  }

  logger.warn('SYSTEM', 'Timed out waiting for hook-failure lock; skipping failure-state update', {
    lockPath,
    waitMs,
  });
  return null;
}

function releaseHookFailureLock(token: string): void {
  const lockPath = getHookFailuresLockPath();
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf-8')) as { token?: unknown };
    if (lock.token !== token) return;
    unlinkSync(lockPath);
  } catch {
  }
}

function parseHookFailureState(raw: string): HookFailureState {
  const parsed = JSON.parse(raw) as Partial<HookFailureState>;
  return {
    consecutiveFailures: typeof parsed.consecutiveFailures === 'number' && Number.isFinite(parsed.consecutiveFailures)
      ? Math.max(0, Math.floor(parsed.consecutiveFailures))
      : 0,
    lastFailureAt: typeof parsed.lastFailureAt === 'number' && Number.isFinite(parsed.lastFailureAt)
      ? parsed.lastFailureAt
      : 0,
    thresholdTripped: parsed.thresholdTripped === true,
    notifiedSessionIds: Array.isArray(parsed.notifiedSessionIds)
      ? parsed.notifiedSessionIds
        .filter((sessionId): sessionId is string => typeof sessionId === 'string')
        .slice(-MAX_NOTIFIED_SESSION_IDS)
      : undefined,
    portDiagnosis: parsePortDiagnosis(parsed.portDiagnosis),
  };
}

function readHookFailureState(): HookFailureState {
  try {
    return parseHookFailureState(readFileSync(getHookFailuresPath(), 'utf-8'));
  } catch {
    return { consecutiveFailures: 0, lastFailureAt: 0, thresholdTripped: false };
  }
}

function writeHookFailureStateAtomic(state: HookFailureState): boolean {
  const stateDir = getStateDir();
  const dest = getHookFailuresPath();
  const tmp = `${dest}.tmp`;
  try {
    if (!existsSync(stateDir)) {
      mkdirSync(stateDir, { recursive: true });
    }
    writeFileSync(tmp, JSON.stringify(state), 'utf-8');
    renameSync(tmp, dest);
    return true;
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Failed to persist hook-failure counter', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function getFailLoudThreshold(): number {
  try {
    const settings = loadFromFileOnce();
    const raw = settings.MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD;
    const parsed = parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 1) return parsed;
  } catch {
  }
  return FAIL_LOUD_DEFAULT_THRESHOLD;
}

const TELEMETRY_HOOK_TYPES = ['context', 'session-init', 'observation', 'summarize', 'session-end', 'file-context'] as const;
export type TelemetryHookType = (typeof TELEMETRY_HOOK_TYPES)[number];

let activeHookType: TelemetryHookType | null = null;

export function setActiveHookType(event: string): void {
  activeHookType = (TELEMETRY_HOOK_TYPES as readonly string[]).includes(event)
    ? (event as TelemetryHookType)
    : null;
}

export function getActiveHookType(): TelemetryHookType | null {
  return activeHookType;
}

function matchingPortDiagnosis(diagnosis?: PortDiagnosis): PortDiagnosis | undefined {
  if (!diagnosis) return undefined;
  try {
    return diagnosis.port === getWorkerPort() ? diagnosis : undefined;
  } catch {
    return undefined;
  }
}

function buildWorkerOutageNotice(consecutiveFailures: number, persistedDiagnosis?: PortDiagnosis): string {
  const diagnosis = getCurrentPortDiagnosis() ?? matchingPortDiagnosis(persistedDiagnosis);
  const recovery = diagnosis?.kind === 'unbindable'
    ? `The worker cannot bind port ${diagnosis.port} on ${getWorkerHost()}: the system refuses it (EACCES or EADDRNOTAVAIL). ${UNBINDABLE_PORT_REMEDIATION}.`
    : diagnosis?.kind === 'orphaned'
      ? `Port ${diagnosis.port} is occupied and the listener could not be verified. ${ORPHANED_PORT_REMEDIATION}.`
      : [
        'Run `npx memindex restart`; if it keeps failing, run `npx memindex doctor`.',
        '(Assistant: restart the worker yourself right now: run `npx memindex restart`, then `npx memindex status`',
        'to confirm it is running. At the start of your reply, tell the user memindex was down and you restarted it.',
        'If it is still down, run `npx memindex doctor` and report what it found.)',
      ].join('\n');
  return `memindex worker unreachable for ${consecutiveFailures} consecutive hooks — memory features are degraded, but your prompts are not blocked. ${recovery}`;
}

export function isWorkerUnavailableError(error: unknown): boolean {
  if (error instanceof WorkerIdentityError) return true;
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  const transportPatterns = [
    'econnrefused',
    'econnreset',
    'epipe',
    'etimedout',
    'enotfound',
    'econnaborted',
    'enetunreach',
    'ehostunreach',
    'fetch failed',
    'unable to connect',
    'socket hang up',
    'socket connection was closed',
    'connection closed',
  ];
  if (transportPatterns.some(p => lower.includes(p))) return true;

  if (lower.includes('timed out') || lower.includes('timeout')) return true;

  if (/failed:\s*5\d{2}/.test(message) || /status[:\s]+5\d{2}/.test(message)) return true;

  if (/failed:\s*429/.test(message) || /status[:\s]+429/.test(message)) return true;

  if (/failed:\s*4\d{2}/.test(message) || /status[:\s]+4\d{2}/.test(message)) return false;

  if (error instanceof TypeError || error instanceof ReferenceError || error instanceof SyntaxError) {
    return false;
  }

  return false;
}

let workerUnreachableScopeActive = false;
let workerUnreachableRecordedThisProcess = false;

export function resetWorkerUnreachableState(): void {
  workerUnreachableScopeActive = true;
  workerUnreachableRecordedThisProcess = false;
}

/**
 * `bounded` is for calls under a hard hook deadline: a busy failure lock is not
 * waited out, and the telemetry event is best effort because the hook may exit first.
 */
export async function recordWorkerUnreachable(options: { bounded?: boolean } = {}): Promise<number> {
  if (workerUnreachableScopeActive) {
    if (workerUnreachableRecordedThisProcess) {
      return readHookFailureState().consecutiveFailures;
    }
    workerUnreachableRecordedThisProcess = true;
  }

  const lockToken = await acquireHookFailureLock(options.bounded ? HOOK_FAILURE_BOUNDED_LOCK_WAIT_MS : undefined);
  if (lockToken === null) {
    return readHookFailureState().consecutiveFailures;
  }

  let next: HookFailureState;
  let shouldEscalate = false;
  try {
    const state = readHookFailureState();
    const portDiagnosis = getCurrentPortDiagnosis() ?? matchingPortDiagnosis(state.portDiagnosis);
    next = {
      consecutiveFailures: state.consecutiveFailures + 1,
      lastFailureAt: Date.now(),
      thresholdTripped: state.thresholdTripped,
      notifiedSessionIds: state.notifiedSessionIds,
      ...(portDiagnosis ? { portDiagnosis } : {}),
    };
    const threshold = getFailLoudThreshold();
    shouldEscalate = next.consecutiveFailures >= threshold && !next.thresholdTripped;
    if (shouldEscalate) next.thresholdTripped = true;
    const statePersisted = writeHookFailureStateAtomic(next);
    shouldEscalate = shouldEscalate && statePersisted;
  } finally {
    releaseHookFailureLock(lockToken);
  }

  if (shouldEscalate) {
    const reason = currentWorkerFailureReason();
    const properties = {
      ...(reason ? { worker_failure_reason: reason } : {}),
      ...(activeHookType !== null ? { hook_type: activeHookType } : {}),
      error_mode: 'worker_unavailable',
      consecutive_failures: next.consecutiveFailures,
      threshold_tripped: true,
    };
    if (options.bounded) void captureCliEvent('hook_failed', properties).catch(() => {});
    else await captureCliEvent('hook_failed', properties);
    emitDiagnostic(`${buildWorkerOutageNotice(next.consecutiveFailures, next.portDiagnosis)}\n`);
  }
  return next.consecutiveFailures;
}

export async function consumeWorkerOutageNotice(
  sessionId: string | undefined,
  options: { bounded?: boolean } = {},
): Promise<string | null> {
  if (!sessionId) return null;
  const lockToken = await acquireHookFailureLock(options.bounded ? HOOK_FAILURE_BOUNDED_LOCK_WAIT_MS : undefined);
  if (lockToken === null) return null;
  try {
    const state = readHookFailureState();
    const notifiedSessionIds = state.notifiedSessionIds ?? [];
    if (!state.thresholdTripped || notifiedSessionIds.includes(sessionId)) return null;
    const persisted = writeHookFailureStateAtomic({
      ...state,
      notifiedSessionIds: [...notifiedSessionIds, sessionId].slice(-MAX_NOTIFIED_SESSION_IDS),
    });
    return persisted ? buildWorkerOutageNotice(state.consecutiveFailures, state.portDiagnosis) : null;
  } finally {
    releaseHookFailureLock(lockToken);
  }
}

async function resetWorkerFailureCounter(bounded = false): Promise<void> {
  const lockToken = await acquireHookFailureLock(bounded ? HOOK_FAILURE_BOUNDED_LOCK_WAIT_MS : HOOK_FAILURE_RESET_LOCK_WAIT_MS);
  if (lockToken === null) return;
  try {
    const state = readHookFailureState();
    if (state.consecutiveFailures === 0 && !state.thresholdTripped && !state.portDiagnosis) return;
    writeHookFailureStateAtomic({ consecutiveFailures: 0, lastFailureAt: 0, thresholdTripped: false });
  } finally {
    releaseHookFailureLock(lockToken);
  }
}

export async function __resetWorkerFailureCounterForTesting(): Promise<void> {
  await resetWorkerFailureCounter();
}

const WORKER_FALLBACK_BRAND: unique symbol = Symbol.for('memindex/worker-fallback');

export type WorkerFallback =
  | { continue: true; [WORKER_FALLBACK_BRAND]: true }
  | { continue: true; reason: string; [WORKER_FALLBACK_BRAND]: true };

export type WorkerCallResult<T> = T | WorkerFallback;

export function isWorkerFallback<T>(result: WorkerCallResult<T>): result is WorkerFallback {
  return typeof result === 'object'
    && result !== null
    && (result as { [WORKER_FALLBACK_BRAND]?: unknown })[WORKER_FALLBACK_BRAND] === true;
}

export interface WorkerFallbackOptions {
  timeoutMs?: number;
  workerStartupTimeoutMs?: number;
  deadlineEpochMs?: number;
  /** A bounded call still counts a failed attempt toward the "memindex is down" notice. */
  reportOutage?: boolean;
}

export async function executeWithWorkerFallback<T = unknown>(
  url: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: unknown,
  options: WorkerFallbackOptions = {},
): Promise<WorkerCallResult<T>> {
  const startedAt = Date.now();
  const remaining = () => options.deadlineEpochMs === undefined ? Infinity : options.deadlineEpochMs - Date.now();
  const bounded = options.deadlineEpochMs !== undefined;
  const recordUnreachable = () => recordWorkerUnreachable({ bounded });
  const exhausted = (): WorkerFallback => ({ continue: true, reason: 'worker_budget_exhausted', [WORKER_FALLBACK_BRAND]: true });
  if (remaining() < MIN_WORKER_BUDGET_MS) {
    if (options.reportOutage) await recordUnreachable();
    return exhausted();
  }
  const boundedStartup = options.workerStartupTimeoutMs !== undefined;
  const recordOutage = !boundedStartup || options.reportOutage === true;
  const alive = boundedStartup
    ? await ensureWorkerReadyWithin(Math.min(options.workerStartupTimeoutMs!, remaining()))
    : await ensureWorkerAliveOnce(options.timeoutMs);
  if (!alive) {
    if (isWorkerAutostartDisabled(loadFromFileOnce())) {
      return { continue: true, reason: 'worker_autostart_disabled', [WORKER_FALLBACK_BRAND]: true };
    }
    if (recordOutage) {
      await recordUnreachable();
    }
    return { continue: true, reason: 'worker_unreachable', [WORKER_FALLBACK_BRAND]: true };
  }

  if (remaining() < MIN_WORKER_BUDGET_MS) {
    if (options.reportOutage) await recordUnreachable();
    return exhausted();
  }
  const identityTimeoutMs = options.timeoutMs === undefined
    ? HEALTH_CHECK_TIMEOUT_MS
    : Math.max(1, Math.min(HEALTH_CHECK_TIMEOUT_MS, options.timeoutMs - (Date.now() - startedAt)));
  if (await readForeignWorkerDataDir(Math.min(identityTimeoutMs, remaining())) !== null) {
    await recordUnreachable();
    return { continue: true, reason: 'worker_foreign_data_dir', [WORKER_FALLBACK_BRAND]: true };
  }

  const init: { method: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  if (options.timeoutMs !== undefined) {
    const requestTimeoutMs = Math.min(remaining(), boundedStartup
      ? options.timeoutMs
      : options.timeoutMs - (Date.now() - startedAt));
    if (requestTimeoutMs < MIN_WORKER_BUDGET_MS) {
      logger.debug('SYSTEM', 'Hook budget spent before the worker request; skipping it', { url });
      if (recordOutage) {
        await recordUnreachable();
      }
      return { continue: true, reason: 'worker_budget_exhausted', [WORKER_FALLBACK_BRAND]: true };
    }
    init.timeoutMs = requestTimeoutMs;
  }

  let response: Response;
  try {
    response = await workerHttpRequest(url, init);
  } catch (error) {
    if (error instanceof WorkerIdentityError) {
      await recordUnreachable();
      return { continue: true, reason: 'worker_unverified', [WORKER_FALLBACK_BRAND]: true };
    }
    if (!boundedStartup) throw error;
    logger.debug('SYSTEM', 'Worker unavailable for best-effort hook call', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (options.reportOutage) await recordUnreachable();
    return { continue: true, reason: 'worker_unreachable', [WORKER_FALLBACK_BRAND]: true };
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    await resetWorkerFailureCounter(bounded);
    if (response.status === 429 || response.status >= 500) {
      logger.warn('SYSTEM', `Worker API ${method} ${url} returned ${response.status}; skipping hook API call`, {
        body: text.substring(0, 200),
      });
      return {
        continue: true,
        reason: `worker_api_${response.status}`,
        [WORKER_FALLBACK_BRAND]: true,
      };
    }

    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { }
    return parsed as T;
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Worker response body could not be read; treating the worker as unreachable', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (recordOutage) {
      await recordUnreachable();
    }
    return { continue: true, reason: 'worker_body_read_failed', [WORKER_FALLBACK_BRAND]: true };
  }
  await resetWorkerFailureCounter(bounded);
  if (text.length === 0) return undefined as unknown as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}
