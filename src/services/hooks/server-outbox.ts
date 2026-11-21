import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync } from 'fs';
import { join } from 'path';
import { ensurePrivateSpoolDirectory, preparePrivateSpool, sanitizeSpoolValue, writePrivateSpoolJson } from '../../shared/spool-privacy.js';
import { resolveDataDir } from '../../shared/paths.js';
import { HOOK_TIMEOUTS } from '../../shared/hook-constants.js';
import { logger } from '../../utils/logger.js';
import {
  isServerClientError,
  type ServerClient,
  type ServerClientError,
  type ServerRecordEventRequest,
  type ServerRequestOptions,
  type ServerStartSessionRequest,
} from './server-client.js';

// Captures made in server mode while the hosted server cannot be reached are
// held here and sent by the next hook that reaches it. The server keys every
// event on its session, type, time and payload, so sending one twice is safe.
// Each server and project has its own folder, so a capture is only ever sent
// to the server it was meant for.

export interface ServerDestination {
  serverBaseUrl: string;
  projectId: string;
}

export interface ServerSummaryRequest {
  projectId: string;
  contentSessionId: string;
  platformSource: string;
  lastAssistantMessage: string;
  occurredAtEpoch: number;
  /** Set once a replay has started the session, so a later hook resumes from there. */
  serverSessionId?: string;
  eventRecorded?: boolean;
}

export type ServerOutboxEntry =
  | { op: 'event'; request: ServerRecordEventRequest }
  | { op: 'session_start'; request: ServerStartSessionRequest }
  | { op: 'summarize'; request: ServerSummaryRequest };

interface StoredEntry {
  version: 1;
  heldAtEpochMs: number;
  entry: ServerOutboxEntry;
}

export interface ServerOutboxDrainResult {
  delivered: number;
  remaining: number;
  rejected: number;
}

const SENDING_SUFFIX = '.sending';
const REJECTED_DIRNAME = 'rejected';
const STALE_CLAIM_MS = 2 * 60 * 1000;
const MAX_NOTIFIED_SESSION_IDS = 50;
export const SERVER_OUTBOX_DRAIN_MAX_ENTRIES = 20;
export const SERVER_OUTBOX_DRAIN_BUDGET_MS = 1_500;

function normalizeServerUrl(serverBaseUrl: string): string {
  const trimmed = serverBaseUrl.trim().replace(/\/+$/, '');
  try {
    // Scheme and host are case-insensitive; the path is not, so it is kept as written.
    const url = new URL(trimmed);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}`;
  } catch {
    return trimmed;
  }
}

export function serverOutboxFor(destination: ServerDestination): string {
  const key = createHash('sha256')
    .update(normalizeServerUrl(destination.serverBaseUrl))
    .update('\0')
    .update(destination.projectId)
    .digest('hex')
    .slice(0, 16);
  const root = join(resolveDataDir(), 'state', 'server-outbox');
  // Include destinations that are no longer selected on this install.
  preparePrivateSpool(root);
  return join(root, key);
}

function resolveOutageStatePath(directory: string): string {
  return join(directory, 'outage.json');
}

/** Errors that mean the request never got a real answer, so it can be sent again later. */
export function shouldHoldForServer(error: unknown): error is ServerClientError {
  return isServerClientError(error) && error.isFallbackEligible() && error.kind !== 'missing_api_key';
}

let lastHeldAtEpochMs = 0;

function nextHeldAtEpochMs(): number {
  lastHeldAtEpochMs = Math.max(Date.now(), lastHeldAtEpochMs + 1);
  return lastHeldAtEpochMs;
}

function entryFilename(heldAtEpochMs: number, entry: ServerOutboxEntry): string {
  const digest = createHash('sha256').update(JSON.stringify(entry)).digest('hex').slice(0, 16);
  return `${String(heldAtEpochMs).padStart(15, '0')}-${entry.op}-${digest}.json`;
}

export function holdForServer(entry: ServerOutboxEntry, directory: string): string {
  preparePrivateSpool(directory);
  const cleaned = sanitizeSpoolValue(entry);
  const heldAtEpochMs = nextHeldAtEpochMs();
  const path = join(directory, entryFilename(heldAtEpochMs, cleaned));
  const stored: StoredEntry = { version: 1, heldAtEpochMs, entry: cleaned };
  writePrivateSpoolJson(path, stored);
  logger.warn('HOOK', 'Hosted server unreachable; capture held on this computer until it is back', { op: entry.op, path });
  return path;
}

function listHeld(directory: string): string[] {
  if (!existsSync(directory)) return [];
  preparePrivateSpool(directory);
  return readdirSync(directory)
    .filter(name => name.endsWith('.json') && name !== 'outage.json')
    .sort();
}

export function countHeldForServer(directory: string): number {
  try {
    return listHeld(directory).length;
  } catch {
    return 0;
  }
}

function releaseStaleClaims(directory: string): void {
  for (const name of readdirSync(directory)) {
    if (!name.endsWith(`.json${SENDING_SUFFIX}`)) continue;
    const claimed = join(directory, name);
    try {
      if (Date.now() - statSync(claimed).mtimeMs < STALE_CLAIM_MS) continue;
      renameSync(claimed, claimed.slice(0, -SENDING_SUFFIX.length));
    } catch {
      // Another hook released or finished it.
    }
  }
}

export async function sendSummaryToServer(
  client: ServerClient,
  request: ServerSummaryRequest,
  requestOptions: () => ServerRequestOptions = () => ({}),
  onProgress: (progress: ServerSummaryRequest) => void = () => {},
): Promise<void> {
  let progress = request;
  if (!progress.serverSessionId) {
    const started = await client.startSession({
      projectId: request.projectId,
      externalSessionId: request.contentSessionId,
      contentSessionId: request.contentSessionId,
      platformSource: request.platformSource,
    }, requestOptions());
    progress = { ...progress, serverSessionId: started.session.id };
    onProgress(progress);
  }
  const serverSessionId = progress.serverSessionId!;
  if (!progress.eventRecorded) {
    await client.recordEvent({
      projectId: request.projectId,
      serverSessionId,
      contentSessionId: request.contentSessionId,
      platformSource: request.platformSource,
      sourceType: 'hook',
      eventType: 'assistant_message',
      occurredAtEpoch: request.occurredAtEpoch,
      payload: {
        last_assistant_message: request.lastAssistantMessage,
        platformSource: request.platformSource,
      },
    }, requestOptions());
    progress = { ...progress, eventRecorded: true };
    onProgress(progress);
  }
  await client.endSession({ sessionId: serverSessionId }, requestOptions());
}

async function send(
  client: ServerClient,
  entry: ServerOutboxEntry,
  deadline: number,
  saveSummaryProgress: (progress: ServerSummaryRequest) => void,
): Promise<void> {
  // Every request gets only what is left of the drain budget, so one stalled
  // replay cannot hold the hook for the client's full timeout.
  const remaining = (): ServerRequestOptions => ({ timeoutMs: Math.max(1, deadline - Date.now()) });
  if (entry.op === 'event') {
    await client.recordEvent(entry.request, remaining());
  } else if (entry.op === 'session_start') {
    await client.startSession(entry.request, remaining());
  } else {
    await sendSummaryToServer(client, entry.request, remaining, saveSummaryProgress);
  }
}

function moveToRejected(directory: string, claimed: string, name: string): void {
  try {
    ensurePrivateSpoolDirectory(join(directory, REJECTED_DIRNAME));
    renameSync(claimed, join(directory, REJECTED_DIRNAME, name));
  } catch (error) {
    logger.error('HOOK', 'Could not move a rejected held capture aside', { name },
      error instanceof Error ? error : new Error(String(error)));
  }
}

/**
 * Sends held captures, oldest first. Stops at the first sign the server is
 * still unreachable and leaves the rest for the next hook. Never throws.
 */
export async function drainServerOutbox(
  client: ServerClient,
  directory: string,
  options: { maxEntries?: number; budgetMs?: number } = {},
): Promise<ServerOutboxDrainResult> {
  const maxEntries = options.maxEntries ?? SERVER_OUTBOX_DRAIN_MAX_ENTRIES;
  const deadline = Date.now() + (options.budgetMs ?? SERVER_OUTBOX_DRAIN_BUDGET_MS);
  const result: ServerOutboxDrainResult = { delivered: 0, remaining: 0, rejected: 0 };

  try {
    if (!existsSync(directory)) return result;
    preparePrivateSpool(directory);
    releaseStaleClaims(directory);
    const names = listHeld(directory);
    let attempted = 0;
    for (const name of names) {
      if (attempted >= maxEntries || Date.now() >= deadline) break;
      const path = join(directory, name);
      const claimed = `${path}${SENDING_SUFFIX}`;
      try {
        renameSync(path, claimed);
      } catch {
        continue; // another hook took it
      }
      try {
        // The claim's age is what marks it stale, not the capture's.
        const now = new Date();
        utimesSync(claimed, now, now);
      } catch {
        // A claim that keeps its old time is released early, at worst sent twice; the server keeps one.
      }
      attempted++;

      let stored: StoredEntry;
      try {
        stored = JSON.parse(readFileSync(claimed, 'utf-8')) as StoredEntry;
        if (stored?.version !== 1 || !stored.entry?.op) throw new Error('unrecognised held capture');
      } catch (error) {
        logger.error('HOOK', 'Held capture is unreadable; moved aside', { name },
          error instanceof Error ? error : new Error(String(error)));
        moveToRejected(directory, claimed, name);
        result.rejected++;
        continue;
      }

      try {
        // A summary is three requests; each finished step is written back so a
        // slow server cannot make every hook start the same summary over.
        const saveSummaryProgress = (progress: ServerSummaryRequest): void => {
          try {
            writePrivateSpoolJson(claimed, { ...stored, entry: { op: 'summarize', request: progress } });
          } catch {
            // Losing the note of progress only means the next hook repeats a step the server keeps once.
          }
        };
        // Drain only runs right after a live request reached the server, so the
        // first held request gets the time a live one gets; a server that is up
        // but slow still moves forward. The rest share the drain budget.
        const entryDeadline = attempted === 1
          ? Math.max(deadline, Date.now() + HOOK_TIMEOUTS.API_REQUEST)
          : deadline;
        await send(client, stored.entry, entryDeadline, saveSummaryProgress);
        unlinkSync(claimed);
        result.delivered++;
      } catch (error) {
        if (shouldHoldForServer(error)) {
          renameSync(claimed, path);
          break;
        }
        logger.error('HOOK', 'Hosted server refused a held capture; moved aside', {
          name,
          op: stored.entry.op,
          status: isServerClientError(error) ? error.status : null,
        }, error instanceof Error ? error : new Error(String(error)));
        moveToRejected(directory, claimed, name);
        result.rejected++;
      }
    }
    result.remaining = countHeldForServer(directory);
    if (result.delivered > 0) {
      logger.info('HOOK', 'Sent held captures to the hosted server', { ...result });
    }
    if (result.remaining === 0) clearServerOutage(directory);
  } catch (error) {
    logger.warn('HOOK', 'Could not send held captures; they stay on this computer', {},
      error instanceof Error ? error : new Error(String(error)));
    result.remaining = countHeldForServer(directory);
  }
  return result;
}

interface OutageState {
  notifiedSessionIds: string[];
}

function readOutageState(directory: string): OutageState {
  try {
    const parsed = JSON.parse(readFileSync(resolveOutageStatePath(directory), 'utf-8')) as Partial<OutageState>;
    return { notifiedSessionIds: Array.isArray(parsed.notifiedSessionIds) ? parsed.notifiedSessionIds : [] };
  } catch {
    return { notifiedSessionIds: [] };
  }
}

function clearServerOutage(directory: string): void {
  try {
    unlinkSync(resolveOutageStatePath(directory));
  } catch {
    // Nothing recorded.
  }
}

export function buildServerOutageNotice(held: number): string {
  const captures = held === 1 ? '1 capture from this computer is' : `${held} captures from this computer are`;
  return `MemIndex can't reach your hosted memory server. ${captures} saved and will be sent automatically when it's back. Recall from hosted memory is paused until then.`;
}

/** The outage notice, once per session, while anything is held. */
export function consumeServerOutageNotice(
  sessionId: string | undefined,
  directory: string,
): string | null {
  if (!sessionId) return null;
  const held = countHeldForServer(directory);
  if (held === 0) return null;
  const state = readOutageState(directory);
  if (state.notifiedSessionIds.includes(sessionId)) return null;
  try {
    writePrivateSpoolJson(resolveOutageStatePath(directory), {
      notifiedSessionIds: [...state.notifiedSessionIds, sessionId].slice(-MAX_NOTIFIED_SESSION_IDS),
    });
  } catch {
    // Telling the user matters more than remembering that we did.
  }
  return buildServerOutageNotice(held);
}
