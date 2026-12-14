import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { paths } from './paths.js';
import { defaultWorkerPort, hasExplicitWorkerPort, isIsolatedHome } from './worker-isolation.js';
import { loadFromFileOnce } from './hook-settings.js';
import { viewerBaseUrl } from './viewer-url.js';
import { relayedLine, relayedLink } from './relayed-text.js';
import { logger } from '../utils/logger.js';
import { emitContextInvalidation } from './context-invalidation.js';

export interface ObserverHealthState {
  consecutiveFailures: number;
  failingSinceAt: number | null;
  lastErrorAt: number | null;
  lastErrorMessage: string | null;
  lastErrorProvider: string | null;
  lastSuccessAt: number | null;
  lastErrorCode?: string | null;
  lastErrorAction?: string | null;
  lastErrorUrl?: string | null;
  lastErrorRequestId?: string | null;
  lastErrorKind?: string | null;
  streakStartedAt?: number | null;
  quotaCooldown: ObserverQuotaCooldown | null;
}

export interface ObserverQuotaCooldown {
  active: boolean;
  provider: string;
  profile?: string;
  armedAt: number;
  until: number;
  window?: string;
  message?: string;
  servingProvider?: string;
  /** 'claude' only: the credential that is held ('api-key' | 'subscription'), when one is. */
  auth?: string;
  /** 'claude' only: non-reversible identity of the credential that armed the hold. */
  credentialKey?: string;
}

export interface ObserverFailureDetail {
  message: string;
  kind?: string;
  code?: string;
  action?: string;
  url?: string;
  requestId?: string;
}

export const OBSERVER_HEALTH_FILENAME = 'observer-health.json';

export const OBSERVER_UNHEALTHY_FAILURE_THRESHOLD = 3;

const MAX_ERROR_MESSAGE_LENGTH = 600;

const EMPTY_STATE: ObserverHealthState = {
  consecutiveFailures: 0,
  failingSinceAt: null,
  lastErrorAt: null,
  lastErrorMessage: null,
  lastErrorProvider: null,
  lastSuccessAt: null,
  lastErrorCode: null,
  lastErrorAction: null,
  lastErrorUrl: null,
  lastErrorRequestId: null,
  quotaCooldown: null,
};

function defaultHealthFilePath(): string {
  return join(paths.dataDir(), OBSERVER_HEALTH_FILENAME);
}

const CREDENTIAL_ASSIGNMENT_PATTERN =
  /(["']?\b(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|client[_-]?secret|secret[_-]?key|secret|password|passwd|pwd|authorization|auth|token|key)\b["']?\s*[=:]\s*)(["']?)([^\s"'&,;}\]]+)\2/gi;

export function scrubErrorMessage(message: string): string {
  return message
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-…')
    .replace(/\b(Bearer|Basic|Digest|Token)\s+[^\s"']+/gi, '$1 …')
    .replace(CREDENTIAL_ASSIGNMENT_PATTERN, (match, prefix: string, quote: string, value: string) =>
      /^\d+$/.test(value) ? match : `${prefix}${quote}…${quote}`)
    .slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

export function readObserverHealth(filePath: string = defaultHealthFilePath()): ObserverHealthState | null {
  try {
    if (!existsSync(filePath)) return null;
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    return { ...EMPTY_STATE, ...(parsed as Partial<ObserverHealthState>) };
  } catch (error) {
    logger.warn('SESSION', 'Failed to read observer-health file', { filePath },
      error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

function bannerMayChange(prior: ObserverHealthState, next: ObserverHealthState): boolean {
  return isObserverUnhealthy(prior) !== isObserverUnhealthy(next)
    || JSON.stringify(prior.quotaCooldown) !== JSON.stringify(next.quotaCooldown);
}

function writeObserverHealth(state: ObserverHealthState, filePath: string, prior: ObserverHealthState): void {
  try {
    const dir = join(filePath, '..');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(filePath, JSON.stringify(state, null, 2), { encoding: 'utf-8', mode: 0o600 });
    if (bannerMayChange(prior, state)) emitContextInvalidation('all', 'observer-health');
  } catch (error) {
    logger.warn('SESSION', 'Failed to write observer-health file', { filePath },
      error instanceof Error ? error : new Error(String(error)));
  }
}

const LEDGER_LOCK_STALE_MS = 5_000;
const LEDGER_LOCK_MAX_WAIT_MS = 2_000;
const LEDGER_LOCK_RETRY_MS = 10;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLedgerLock<T>(filePath: string, mutate: () => T): T {
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + LEDGER_LOCK_MAX_WAIT_MS;
  let held = false;

  while (!held && Date.now() < deadline) {
    try {
      mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
      writeFileSync(lockPath, String(process.pid), { flag: 'wx', mode: 0o600 });
      held = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        logger.warn('SESSION', 'Observer-health lock unavailable; updating unlocked', { lockPath, code },
          error instanceof Error ? error : new Error(String(error)));
        break;
      }
      let mtimeMs: number;
      try {
        mtimeMs = statSync(lockPath).mtimeMs;
      } catch {
        continue;
      }
      if (Date.now() - mtimeMs > LEDGER_LOCK_STALE_MS) {
        try {
          unlinkSync(lockPath);
        } catch {
        }
        continue;
      }
      sleepSync(LEDGER_LOCK_RETRY_MS);
    }
  }

  if (!held && Date.now() >= deadline) {
    logger.warn('SESSION', 'Timed out waiting for the observer-health lock; updating unlocked', { lockPath });
  }

  try {
    return mutate();
  } finally {
    if (held) {
      try {
        unlinkSync(lockPath);
      } catch {
      }
    }
  }
}

export function recordObserverFailure(
  provider: string,
  error: string | ObserverFailureDetail,
  filePath: string = defaultHealthFilePath(),
): void {
  const detail: ObserverFailureDetail = typeof error === 'string' ? { message: error } : error;
  const nextKind = detail.kind ?? null;
  withLedgerLock(filePath, () => {
    const prior = readObserverHealth(filePath) ?? EMPTY_STATE;
    const now = Date.now();
    writeObserverHealth({
      ...prior,
      consecutiveFailures: prior.consecutiveFailures + 1,
      failingSinceAt: prior.consecutiveFailures > 0 && (prior.lastErrorKind ?? null) === nextKind
        ? prior.failingSinceAt
        : now,
      streakStartedAt: prior.consecutiveFailures > 0
        ? prior.streakStartedAt ?? prior.failingSinceAt ?? now
        : now,
      lastErrorAt: now,
      lastErrorMessage: scrubErrorMessage(detail.message),
      lastErrorProvider: provider,
      lastErrorCode: detail.code ?? null,
      lastErrorKind: nextKind,
      lastErrorAction: detail.action ? scrubErrorMessage(detail.action) : null,
      lastErrorUrl: detail.url ?? null,
      lastErrorRequestId: detail.requestId ?? null,
    }, filePath, prior);
  });
}

export function recordObserverSuccess(filePath: string = defaultHealthFilePath()): void {
  withLedgerLock(filePath, () => {
    const prior = readObserverHealth(filePath) ?? EMPTY_STATE;
    writeObserverHealth({
      ...prior,
      consecutiveFailures: 0,
      failingSinceAt: null,
      streakStartedAt: null,
      lastSuccessAt: Date.now(),
    }, filePath, prior);
  });
}

export function recordObserverQuotaCooldown(
  cooldown: ObserverQuotaCooldown,
  filePath: string = defaultHealthFilePath(),
): void {
  withLedgerLock(filePath, () => {
    const prior = readObserverHealth(filePath) ?? EMPTY_STATE;
    writeObserverHealth({
      ...prior,
      quotaCooldown: {
        active: true,
        provider: cooldown.provider,
        ...(cooldown.profile ? { profile: cooldown.profile } : {}),
        armedAt: cooldown.armedAt,
        until: cooldown.until,
        ...(cooldown.window ? { window: cooldown.window } : {}),
        ...(cooldown.message ? { message: scrubErrorMessage(cooldown.message) } : {}),
        ...(cooldown.servingProvider ? { servingProvider: cooldown.servingProvider } : {}),
        ...(cooldown.auth ? { auth: cooldown.auth } : {}),
        ...(cooldown.credentialKey ? { credentialKey: cooldown.credentialKey } : {}),
      },
    }, filePath, prior);
  });
}

export function clearObserverQuotaCooldown(
  filePath: string = defaultHealthFilePath(),
): void {
  withLedgerLock(filePath, () => {
    const prior = readObserverHealth(filePath);
    if (!prior || prior.quotaCooldown === null) return;
    writeObserverHealth({ ...prior, quotaCooldown: null }, filePath, prior);
  });
}

export function isObserverUnhealthy(state: ObserverHealthState | null): state is ObserverHealthState {
  return state !== null
    && (state.consecutiveFailures >= OBSERVER_UNHEALTHY_FAILURE_THRESHOLD || isAuthFailure(state) || isSetupFailure(state))
    && (state.lastErrorAt ?? 0) > (state.lastSuccessAt ?? 0);
}

export function describeDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `about ${hours} hour${hours === 1 ? '' : 's'}`;
  return `about ${Math.round(hours / 24)} days`;
}

export function workerRestartUrl(): string {
  const settings = loadFromFileOnce();
  const port = process.platform === 'win32' && !isIsolatedHome() && !hasExplicitWorkerPort()
    ? defaultWorkerPort() : settings.MEMINDEX_WORKER_PORT;
  return `${viewerBaseUrl(port, settings.MEMINDEX_PUBLIC_URL)}/restart`;
}

export function readWorkerStartedAtMs(pidFilePath: string = paths.workerPid()): number | null {
  if (!existsSync(pidFilePath)) return null;
  try {
    const startedAt: unknown = JSON.parse(readFileSync(pidFilePath, 'utf-8'))?.startedAt;
    const startedAtMs = typeof startedAt === 'string' ? Date.parse(startedAt) : Number.NaN;
    return Number.isFinite(startedAtMs) ? startedAtMs : null;
  } catch (error: unknown) {
    logger.warn('SYSTEM', 'Could not read the worker start time from its PID file', { pidFilePath },
      error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

export function isQuotaFailure(state: ObserverHealthState): boolean {
  return state.lastErrorKind === 'quota_exhausted';
}

export function isQuotaGuardPause(state: ObserverHealthState): boolean {
  return state.lastErrorKind === 'quota_guard';
}

export const CLAUDE_LOGIN_UNREADABLE_CODE = 'claude_login_unreadable';

export const AMBIGUOUS_QUOTA_MESSAGE = 'Provider reported the inference allowance exhausted';

export function isAmbiguousQuotaRecord(state: ObserverHealthState): boolean {
  return isQuotaFailure(state) && state.lastErrorMessage === AMBIGUOUS_QUOTA_MESSAGE;
}

export function isAuthFailure(state: ObserverHealthState): boolean {
  return state.lastErrorKind === 'auth_invalid';
}

export function isSetupFailure(state: ObserverHealthState): boolean {
  return state.lastErrorKind === 'setup_required';
}

export const OBSERVER_QUOTA_FAILURE_STALE_AFTER_MS = 30 * 60_000;

function hasOutlivedRecheckWindow(state: ObserverHealthState, nowMs: number): boolean {
  const lastErrorAt = state.lastErrorAt;
  return lastErrorAt !== null && nowMs - lastErrorAt >= OBSERVER_QUOTA_FAILURE_STALE_AFTER_MS;
}

export function isQuotaFailureStale(
  state: ObserverHealthState,
  nowMs: number = Date.now(),
): boolean {
  return (isQuotaFailure(state) || isQuotaGuardPause(state)) && hasOutlivedRecheckWindow(state, nowMs);
}

export function isDeadlineFailureStale(
  state: ObserverHealthState,
  nowMs: number = Date.now(),
): boolean {
  return state.lastErrorCode === 'deadline_exceeded' && hasOutlivedRecheckWindow(state, nowMs);
}

export function isObserverQuotaCooldownActive(
  state: ObserverHealthState | null,
  nowMs: number = Date.now(),
): state is ObserverHealthState {
  const cooldown = state?.quotaCooldown;
  return cooldown != null
    && typeof cooldown.until === 'number'
    && cooldown.until > nowMs;
}

export function renderObserverQuotaCooldownNotice(
  state: ObserverHealthState,
  nowMs: number = Date.now(),
): string {
  const cooldown = state.quotaCooldown;
  const provider = cooldown?.provider ?? 'unknown provider';
  const until = cooldown?.until;
  const untilText = until
    ? `${new Date(until).toISOString()} (${describeDuration(Math.max(0, until - nowMs))} from now)`
    : 'the next probe window';
  const windowText = cooldown?.window ? ` (${cooldown.window})` : '';

  if (cooldown?.servingProvider === 'claude') {
    const why = cooldown.window === 'unavailable' ? 'is unavailable'
      : cooldown.window === 'rate_limit' ? 'is rate limited or over capacity'
        : `is in a quota cooldown${windowText}`;
    return `ℹ️ memindex's ${provider} provider ${why}; memory is running on your Anthropic plan (Claude) meanwhile, and switches back after ${untilText}.`;
  }
  if (cooldown?.servingProvider) {
    return `ℹ️ memindex's ${provider} provider is in a quota cooldown${windowText}; memory capture continues on ${cooldown.servingProvider} until it clears at ${untilText}.`;
  }

  const message = relayedProviderText(cooldown?.message) || null;
  const guard = isQuotaGuardPause(state);

  return [
    '⚠️ Heads up: memindex is paused while a provider quota cooldown is active.',
    '',
    guard
      ? `Memory capture is paused on ${provider}${windowText} to preserve your Claude allowance, until ${untilText}.`
      : `The memory observer is waiting out a quota cooldown on ${provider}${windowText} until ${untilText}.`,
    '',
    ...(message ? [`${guard ? 'Reason' : 'Latest signal'}: ${message}`, ''] : []),
    'This is not a failure. Incoming observations stay queued in memory and are written',
    'when the cooldown clears — the worker is intentionally not starting the generator',
    guard
      ? 'so interactive work keeps the remaining allowance.'
      : 'so it does not keep sending requests the provider is refusing.',
    '',
    'Restarting will NOT help here: it does not replenish the allowance or clear the',
    'persisted cooldown — so please leave the worker alone.',
    '',
    '(Assistant: tell the user that memory capture is paused for a quota cooldown',
    'at the very start of your first reply. Do NOT restart the worker and do NOT',
    'suggest restarting it.)',
  ].join('\n');
}

function relayedProviderText(text: string | null | undefined): string {
  return text ? relayedLine(scrubErrorMessage(text)) : '';
}

function renderFailureDetailLines(state: ObserverHealthState, action: string | null): string[] {
  const link = relayedLink(state.lastErrorUrl);
  const requestId = relayedLine(state.lastErrorRequestId);
  return [
    `Latest error: ${relayedProviderText(state.lastErrorMessage) || 'unknown'}`,
    ...(action ? [`What to do: ${action}`] : []),
    ...(link ? [`Link: ${link}`] : []),
    ...(requestId ? [`Request id: ${requestId}`] : []),
  ];
}

function renderLastKnownFailureNote(
  state: ObserverHealthState,
  nowMs: number,
  action: string | null,
  shape: { failedWith: string; remedyLabel: string; recovery: string },
): string {
  const provider = state.lastErrorProvider ?? 'unknown provider';
  const age = state.lastErrorAt ? describeDuration(nowMs - state.lastErrorAt) : 'an unknown time';
  const link = relayedLink(state.lastErrorUrl);
  return [
    `ℹ️ memindex: the memory observer last failed with ${shape.failedWith} on`,
    `${provider}, ${age} ago. Nothing has re-tested it since — the health ledger only`,
    'updates on the next successful save, which happens after this message is written.',
    '',
    `Last error: ${relayedProviderText(state.lastErrorMessage) || 'unknown'}`,
    ...(action ? [`${shape.remedyLabel}: ${action}`] : []),
    ...(link ? [`Link: ${link}`] : []),
    '',
    `${shape.recovery}, so memory capture may already be working. If it is`,
    'not, the next failed save brings the full warning back.',
    '',
    '(Assistant: do not open your reply with this. Mention it only if the user asks why',
    'something was not remembered, or if a later message reports a save failing.)',
  ].join('\n');
}

export function renderObserverHealthWarning(
  state: ObserverHealthState,
  nowMs: number = Date.now(),
  workerStartedAtMs: number | null = null,
): string {
  const since = state.failingSinceAt ?? state.lastErrorAt;
  const sinceText = since
    ? `for ${describeDuration(nowMs - since)} (since ${new Date(since).toISOString()})`
    : 'for an unknown amount of time';
  const provider = state.lastErrorProvider ?? 'unknown provider';
  const count = state.consecutiveFailures;
  const action = relayedProviderText(state.lastErrorAction) || null;

  if (isQuotaFailureStale(state, nowMs)) {
    const precautionary = isQuotaGuardPause(state) || isAmbiguousQuotaRecord(state);
    return renderLastKnownFailureNote(state, nowMs, action, precautionary
      ? {
        failedWith: 'a usage-related pause',
        remedyLabel: 'If it is still paused',
        recovery: 'Usage pauses release on their own',
      }
      : {
        failedWith: 'a spent allowance',
        remedyLabel: 'If it is still spent',
        recovery: 'Allowances reset on their own',
      });
  }
  if (isDeadlineFailureStale(state, nowMs)) {
    return renderLastKnownFailureNote(state, nowMs, action, {
      failedWith: 'requests running past their deadline',
      remedyLabel: 'If it is still slow',
      recovery: 'A slow backend usually recovers on its own',
    });
  }

  if (isQuotaGuardPause(state) || isAmbiguousQuotaRecord(state)) {
    const guard = isQuotaGuardPause(state);
    return [
      '⚠️ Heads up: memindex memory capture is paused.',
      '',
      guard
        ? `Memory capture is paused to preserve your Claude allowance (${sinceText}).`
        : `The memory observer has a usage-related pause on ${provider} (${sinceText}).`,
      '',
      guard
        ? `Reason: ${relayedProviderText(state.lastErrorMessage) || 'Precautionary usage guard'}`
        : 'This record cannot tell a precautionary pause from a provider rejection.',
      '',
      'Existing memories remain available; new memory generation is paused.',
      `After the ${OBSERVER_QUOTA_FAILURE_STALE_AFTER_MS / 60_000}-minute cooldown, the next activity can trigger one retry.`,
      'Capture resumes when usage is below the guard thresholds and the provider accepts requests.',
      provider === 'claude'
        ? 'Check Claude Settings → Usage for the current usage and reset time.'
        : `Check ${provider} usage settings for the current allowance and reset time.`,
      '',
      'Restarting does not replenish allowance or clear the persisted cooldown.',
      '',
      '(Assistant: tell the user about this pause at the start of your first reply.',
      'Relay the reason accurately; do not call a precautionary pause provider exhaustion.',
      'Do NOT restart the worker or change providers to bypass the pause.)',
    ].join('\n');
  }

  if (isQuotaFailure(state)) {
    return [
      "⚠️ Heads up: memindex can't save memories right now.",
      '',
      `The memory observer's allowance on ${provider} is used up (since ${sinceText.replace(/^for .*?\(since /, '').replace(/\)$/, '')}).`,
      '',
      ...renderFailureDetailLines(state, action),
      '',
      "Until the allowance resets or you add capacity, nothing from this session — or any",
      'other — will be remembered.',
      '',
      'Restarting will NOT help here: it does not replenish the allowance or clear the',
      'persisted cooldown — so please leave the worker alone.',
      ...(action ? [] : [
        'Switch the observer to another provider in ~/.memindex/settings.json if you need',
        'memory capture before the allowance resets.',
      ]),
      '',
      '(Assistant: tell the user about this outage at the very start of your first reply,',
      'quoting the error above. Do NOT restart the worker and do NOT suggest restarting it.)',
    ].join('\n');
  }

  if (state.lastErrorCode === 'model_unavailable') {
    return [
      "⚠️ Heads up: memindex can't save memories right now.",
      '',
      `The memory observer (provider: ${provider}) has failed ${count} time${count === 1 ? '' : 's'} in a row ${sinceText}: its configured model is no longer available.`,
      '',
      ...renderFailureDetailLines(state, action),
      '',
      "Until the model is changed, nothing from this session — or any other — will be remembered.",
      '',
      'Restarting will NOT help here: after a restart the observer asks for the same model',
      'and gets the same refusal.',
      '',
      '(Assistant: tell the user about this outage at the very start of your first reply,',
      'quoting the error and the "What to do" line above. Do NOT suggest restarting the worker.)',
    ].join('\n');
  }

  if (state.lastErrorCode === 'model_refusal') {
    return [
      "⚠️ Heads up: memindex can't save memories right now.",
      '',
      `The memory observer (provider: ${provider}) has had its model refuse ${count} request${count === 1 ? '' : 's'} in a row ${sinceText}. The model answered, but declined to write a note.`,
      '',
      ...renderFailureDetailLines(state, action),
      '',
      'Restarting will NOT help here: the model is working and chose not to answer.',
      'Pick a different note-writing model or provider in ~/.memindex/settings.json.',
      '',
      '(Assistant: tell the user about this at the start of your first reply, quoting the error above.',
      'Call it a refusal, not an outage. Do NOT suggest restarting the worker.)',
    ].join('\n');
  }

  if (isAuthFailure(state)) {
    const readFromExitText = state.lastErrorCode === 'codex_auth_from_exit_text';
    const loginUnreadable = state.lastErrorCode === CLAUDE_LOGIN_UNREADABLE_CODE;
    return [
      "⚠️ Heads up: memindex can't save memories right now.",
      '',
      readFromExitText
        ? `The memory observer has been paused ${sinceText}: the ${provider} process exited with output that looks like a refused login.`
        : loginUnreadable
          ? `The memory observer has been signed out ${sinceText}: MemIndex could not read your Claude Code login.`
          : `The memory observer's credentials have been refused by ${provider} ${sinceText}.`,
      '',
      ...renderFailureDetailLines(state, action),
      '',
      "Until that's fixed, nothing from this session — or any other — will be remembered.",
      '',
      ...(readFromExitText ? [
        'This comes from the exited process output, not a reply from the provider, so it may be wrong.',
        'Run `codex login status` to check. If the login is fine, new activity can retry after the cooldown ends.',
      ] : loginUnreadable ? [
        'Restarting will NOT help here: the worker reads the same credential store again.',
      ] : [
        'Restarting will NOT help here: the provider refused the credentials, so nothing is broken to restart.',
      ]),
      ...(action || readFromExitText ? [] : [
        "Check the observer provider's API key in ~/.memindex/settings.json, or switch the",
        'observer to another provider there.',
      ]),
      '',
      '(Assistant: tell the user about this outage at the very start of your first reply,',
      'quoting the error above. Do NOT restart the worker and do NOT suggest restarting it.)',
    ].join('\n');
  }

  const outageStartedAt = state.streakStartedAt ?? since;
  const restartedDuringOutageAtMs = workerStartedAtMs !== null && outageStartedAt !== null && workerStartedAtMs > outageStartedAt
    ? workerStartedAtMs
    : null;
  const failedSinceRestart = restartedDuringOutageAtMs !== null && (state.lastErrorAt ?? 0) > restartedDuringOutageAtMs;
  const settingsRemedyLines = action ? [] : [
    "If doctor comes back clean, check the observer provider's API key, spend limit, and base",
    'URL in ~/.memindex/settings.json. The error above may include a management link.',
  ];
  const lines = [
    "⚠️ Heads up: memindex can't save memories right now.",
    '',
    `The memory observer (provider: ${provider}) has failed ${count} time${count === 1 ? '' : 's'} in a row ${sinceText}.`,
    '',
    ...renderFailureDetailLines(state, action),
    '',
    ...(restartedDuringOutageAtMs !== null && !failedSinceRestart ? [] : [
      "Until it's fixed, nothing from this session — or any other — will be remembered.",
      '',
    ]),
    ...(restartedDuringOutageAtMs !== null && failedSinceRestart ? [
      `The memory worker was restarted at ${new Date(restartedDuringOutageAtMs).toISOString()} and it is still failing,`,
      'so another restart will not clear it. Run: npx memindex doctor',
      ...settingsRemedyLines,
      '',
      '(Assistant: do NOT restart the worker again. Run `npx memindex doctor` yourself, then',
      'at the very start of your first reply tell the user about this outage, quoting the',
      'error above and what doctor found.)',
    ] : restartedDuringOutageAtMs !== null ? [
      `The memory worker was restarted at ${new Date(restartedDuringOutageAtMs).toISOString()}, and the observer has not`,
      'failed since. Memory resumes with the next save if the restart cleared it.',
      'If the next save fails too, run: npx memindex doctor',
      '',
      '(Assistant: do NOT restart the worker again; it was already restarted during this outage.',
      'At the very start of your first reply, tell the user about this outage, quoting the error',
      'above, and say the worker was already restarted and memory should resume with the next save.)',
    ] : [
      'Restarting the memory worker clears almost every outage. Do one of these:',
      `  Click to restart:  ${workerRestartUrl()}`,
      '  Or in a terminal:  npx memindex restart',
      '',
      'Still failing after the restart? Run: npx memindex doctor',
      ...settingsRemedyLines,
      '',
      '(Assistant: restart the memory worker yourself right now: run `npx memindex restart`,',
      'then `npx memindex status` to confirm it is running. At the very start of your first',
      'reply, tell the user about this outage, quoting the error above, and say you restarted',
      'the worker. If the restart fails, run `npx memindex doctor` and report what it found.)',
    ]),
  ];
  return lines.join('\n');
}
