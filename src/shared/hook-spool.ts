import { readdir, readFile, rename, unlink } from 'fs/promises';
import { createHash, randomUUID } from 'crypto';
import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { WINDOWS_RENAME_RETRY_CODES } from './atomic-json.js';
import { ensurePrivateSpoolDirectory, preparePrivateSpool, writePrivateSpoolJson } from './spool-privacy.js';
import { resolveDataDir } from './paths.js';
import { normalizePlatformSource } from './platform-source.js';
import { logger } from '../utils/logger.js';
import { removeTree } from './safe-remove.js';

export const HOOK_SPOOL_KINDS = ['observation', 'file_edit', 'summarize', 'session_end', 'advisor_calls'] as const;
export type HookSpoolKind = typeof HOOK_SPOOL_KINDS[number];

export interface SpooledObservationPayload {
  contentSessionId: string;
  platformSource: string;
  toolName: string;
  nativeToolName?: string;
  toolInput: unknown;
  toolResponse: unknown;
  cwd?: string;
  agentId?: string;
  agentType?: string;
  toolUseId?: string;
}

export interface SpooledSummarizePayload {
  contentSessionId: string;
  platformSource: string;
  lastAssistantMessage: string;
  turnId?: string;
  observedModel?: string;
  observedBilling?: string;
  cwd?: string;
}

export interface SpooledSessionEndPayload {
  contentSessionId: string;
  platformSource: string;
}

export interface SpooledAdvisorCall {
  toolUseId: string;
  advice: string;
  advisorModel?: string | null;
  occurredAtEpoch: number;
  lastUserMessage?: string | null;
  transcriptByteOffset?: number | null;
}

export interface SpooledAdvisorCallsPayload {
  contentSessionId: string;
  platformSource: string;
  cwd?: string;
  transcriptPath?: string;
  calls: SpooledAdvisorCall[];
}

export interface HookSpoolPayloadByKind {
  observation: SpooledObservationPayload;
  file_edit: SpooledObservationPayload;
  summarize: SpooledSummarizePayload;
  session_end: SpooledSessionEndPayload;
  advisor_calls: SpooledAdvisorCallsPayload;
}

export type HookSpoolEntry = {
  [K in HookSpoolKind]: {
    kind: K;
    payload: HookSpoolPayloadByKind[K];
    enqueuedAtEpochMs: number;
  }
}[HookSpoolKind];

export interface HookSpoolConsumedMarkers {
  isConsumed(entryKey: string): boolean;
  markConsumed(entryKey: string, consumedAtEpochMs: number): void;
  clearConsumed(entryKey: string): void;
  pruneConsumedBefore(epochMs: number): void;
}

export interface HookSpoolDrainResult {
  drained: number;
  retained: number;
  quarantined: number;
  expired: number;
}

const ENTRY_FILENAME = /^[a-z_]+-[A-Za-z0-9_-]+\.json$/;
const FILENAME_SAFE_TOOL_USE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CORRUPT_DIRNAME = 'corrupt';
const EXPIRED_DIRNAME = 'expired';
const DRAIN_READ_BATCH_SIZE = 64;
const reportedTransientQuarantineFailures = new Set<string>();

export const HOOK_SPOOL_RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export const HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS = 5 * 60 * 1000;
const LEGACY_SESSION_END_REPLAY_DIRNAME = 'session-end-replay';

export function resolveHookSpoolDirectory(): string {
  return join(resolveDataDir(), 'state', 'hook-spool');
}

export function resolveLegacySessionEndReplayDirectory(): string {
  return join(resolveDataDir(), 'state', LEGACY_SESSION_END_REPLAY_DIRNAME);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function hookSpoolKeyFor<K extends HookSpoolKind>(kind: K, payload: HookSpoolPayloadByKind[K]): string {
  if (kind === 'summarize' && (payload as SpooledSummarizePayload).turnId) {
    const summary = payload as SpooledSummarizePayload;
    return createHash('sha256').update(canonicalJson({
      contentSessionId: summary.contentSessionId,
      platformSource: normalizePlatformSource(summary.platformSource),
      turnId: summary.turnId,
      lastAssistantMessage: summary.lastAssistantMessage,
    })).digest('hex');
  }
  const toolUseId = (payload as { toolUseId?: unknown }).toolUseId;
  if (typeof toolUseId === 'string' && FILENAME_SAFE_TOOL_USE_ID.test(toolUseId)) {
    const sessionKey = createHash('sha256')
      .update(payload.contentSessionId)
      .update('\0')
      .update(normalizePlatformSource(payload.platformSource))
      .digest('hex');
    return `${sessionKey}-${toolUseId}`;
  }
  return createHash('sha256')
    .update(kind)
    .update('\0')
    .update(payload.contentSessionId)
    .update('\0')
    .update(canonicalJson(payload))
    .digest('hex');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function parseHookSpoolEntry(raw: string): HookSpoolEntry | { corruptReason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { corruptReason: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (parsed === null || typeof parsed !== 'object') return { corruptReason: 'not an object' };
  const candidate = parsed as { kind?: unknown; payload?: unknown; enqueuedAtEpochMs?: unknown };
  if (!HOOK_SPOOL_KINDS.includes(candidate.kind as HookSpoolKind)) {
    return { corruptReason: `unknown kind ${JSON.stringify(candidate.kind)}` };
  }
  if (typeof candidate.enqueuedAtEpochMs !== 'number' || !Number.isFinite(candidate.enqueuedAtEpochMs)) {
    return { corruptReason: 'missing enqueuedAtEpochMs' };
  }
  const payload = candidate.payload as Record<string, unknown> | null;
  if (payload === null || typeof payload !== 'object' || !isNonEmptyString(payload.contentSessionId)) {
    return { corruptReason: 'payload missing contentSessionId' };
  }
  const kind = candidate.kind as HookSpoolKind;
  if ((kind === 'observation' || kind === 'file_edit') && !isNonEmptyString(payload.toolName)) {
    return { corruptReason: 'observation payload missing toolName' };
  }
  if (kind === 'summarize' && typeof payload.lastAssistantMessage !== 'string') {
    return { corruptReason: 'summarize payload missing lastAssistantMessage' };
  }
  if (kind === 'advisor_calls' && (!Array.isArray(payload.calls) || payload.calls.length === 0)) {
    return { corruptReason: 'advisor_calls payload has no calls' };
  }
  return {
    kind,
    payload: { ...payload, platformSource: normalizePlatformSource(payload.platformSource as string | undefined) },
    enqueuedAtEpochMs: candidate.enqueuedAtEpochMs,
  } as HookSpoolEntry;
}

interface HookSpoolFile {
  entry: HookSpoolEntry;
  path: string;
  filename: string;
}

let lastEnqueuedAtEpochMs = 0;

/** Now, but never before an entry this process already queued: entries are read back in time order. */
export function monotonicNowEpochMs(): number {
  lastEnqueuedAtEpochMs = Math.max(Date.now(), lastEnqueuedAtEpochMs + 1);
  return lastEnqueuedAtEpochMs;
}

/** Oldest first; the filename breaks ties between same-millisecond enqueues. */
function compareSpoolFiles(a: HookSpoolFile, b: HookSpoolFile): number {
  return a.entry.enqueuedAtEpochMs - b.entry.enqueuedAtEpochMs || a.filename.localeCompare(b.filename);
}

/**
 * Sort the collected entries and keep only the oldest `maxEntries`, returning
 * how many were dropped. The reader calls it as each entry is collected, so a
 * bounded drain never holds more than `maxEntries` parsed payloads even when the
 * spool holds thousands of files.
 */
export function retainOldestEntries(files: HookSpoolFile[], maxEntries: number): number {
  files.sort(compareSpoolFiles);
  if (files.length <= maxEntries) return 0;
  const omitted = files.length - maxEntries;
  files.length = maxEntries;
  return omitted;
}

export class HookSpool {
  constructor(readonly directory: string = resolveHookSpoolDirectory()) {
    preparePrivateSpool(directory);
  }

  get corruptDirectory(): string {
    return join(this.directory, CORRUPT_DIRNAME);
  }

  get expiredDirectory(): string {
    return join(this.directory, EXPIRED_DIRNAME);
  }

  enqueue<K extends HookSpoolKind>(
    kind: K,
    payload: HookSpoolPayloadByKind[K],
    requestedAtEpochMs?: number,
  ): string {
    return writePrivateSpoolJson(entry => {
      const normalizedPayload = entry.payload;
      // Gemini supplies no call ID. Each live delivery is distinct, even if its
      // arguments/result match an earlier call; retain identity only in the spool filename.
      const liveGeminiEvent = normalizedPayload.platformSource === 'gemini'
        && kind === 'observation' && !('toolUseId' in normalizedPayload && normalizedPayload.toolUseId);
      const deliverySuffix = liveGeminiEvent ? `-${randomUUID()}` : '';
      let entryPath = join(this.directory, `${kind}-${hookSpoolKeyFor(kind, normalizedPayload)}${deliverySuffix}.json`);
      const toolUseId = (normalizedPayload as { toolUseId?: unknown }).toolUseId;
      if (typeof toolUseId === 'string' && FILENAME_SAFE_TOOL_USE_ID.test(toolUseId)) {
        const legacyPath = join(this.directory, `${kind}-${toolUseId}.json`);
        try {
          const legacy = parseHookSpoolEntry(readFileSync(legacyPath, 'utf8'));
          if (!('corruptReason' in legacy) && legacy.kind === kind
            && legacy.payload.contentSessionId === normalizedPayload.contentSessionId
            && legacy.payload.platformSource === normalizedPayload.platformSource) {
            entryPath = legacyPath;
          }
        } catch {
        }
      }
      entry.enqueuedAtEpochMs = this.existingEnqueuedAt(entryPath) ?? entry.enqueuedAtEpochMs;
      return entryPath;
    }, {
      kind,
      payload: { ...payload, platformSource: normalizePlatformSource(payload.platformSource) },
      enqueuedAtEpochMs: requestedAtEpochMs ?? monotonicNowEpochMs(),
    });
  }

  entries(): HookSpoolEntry[] {
    return this.readEntries().files.map(file => file.entry);
  }

  async drain(
    accept: (entry: HookSpoolEntry, markHandedOff: () => void) => boolean | 'expired' | Promise<boolean | 'expired'>,
    consumedMarkers?: HookSpoolConsumedMarkers,
    options: { maxEntries?: number } = {},
  ): Promise<HookSpoolDrainResult> {
    const { files, quarantined, omitted } = await this.readEntriesAsync(options.maxEntries);
    let drained = 0;
    let retained = omitted;
    let expired = 0;

    consumedMarkers?.pruneConsumedBefore(Date.now() - HOOK_SPOOL_RETRY_WINDOW_MS);

    const sessionsWithRetainedObservations = new Set<string>();
    for (const file of files) {
      const entryKey = file.filename.replace(/\.json$/, '');
      const keepMarker = file.entry.kind === 'summarize' && !!file.entry.payload.turnId;
      if (consumedMarkers?.isConsumed(entryKey)) {
        logger.info('HOOK', 'Hook spool entry was already handed to ingest before a restart; removing it without ingesting again', {
          kind: file.entry.kind,
          contentSessionId: file.entry.payload.contentSessionId,
          file: file.filename,
        });
        if (await this.unlinkEntry(file)) {
          if (!keepMarker) consumedMarkers.clearConsumed(entryKey);
          drained++;
        } else {
          retained++;
        }
        continue;
      }

      const sessionKey = JSON.stringify([file.entry.payload.contentSessionId, file.entry.payload.platformSource]);
      if ((file.entry.kind === 'summarize' || file.entry.kind === 'session_end') && sessionsWithRetainedObservations.has(sessionKey)) {
        retained++;
        continue;
      }

      let handedOff = false;
      const markHandedOff = (): void => {
        if (handedOff) return;
        handedOff = true;
        try {
          consumedMarkers?.markConsumed(entryKey, Date.now());
        } catch (error) {
          logger.error('HOOK', 'Could not record a hook spool hand-off marker; a crash before the file is removed would ingest it twice', {
            kind: file.entry.kind,
            contentSessionId: file.entry.payload.contentSessionId,
            file: file.filename,
          }, error instanceof Error ? error : new Error(String(error)));
        }
      };
      let accepted: boolean | 'expired';
      try {
        accepted = await accept(file.entry, markHandedOff);
      } catch (error) {
        logger.warn('HOOK', handedOff
          ? 'Hook spool entry failed after ingest accepted it; removing it (a retry would send it twice)'
          : 'Hook spool entry failed to ingest; keeping it for the next drain', {
          kind: file.entry.kind,
          contentSessionId: file.entry.payload.contentSessionId,
          file: file.filename,
        }, error instanceof Error ? error : new Error(String(error)));
        accepted = false;
      }
      if (handedOff) accepted = true;

      if (accepted === 'expired') {
        // Ingest's verdict: this entry can never succeed (it was not handed
        // off — no marker was written). Retire it the way the retry window
        // does (to expired/), except a session_end, which carries nothing
        // worth keeping and is deleted with a debug log.
        if (file.entry.kind === 'session_end') {
          // A session_end holds only the session id and platform: nothing
          // worth keeping once the init race is over.
          if (await this.dropStaleSessionEnd(file)) expired++;
          else retained++;
          continue;
        }
        if (await this.expireIfPastWindow(file, HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS, 'unknown-session grace window')) {
          expired++;
        } else {
          retained++;
        }
        continue;
      }

      if (!accepted) {
        if (await this.expireIfPastWindow(file, HOOK_SPOOL_RETRY_WINDOW_MS, 'retry window')) {
          expired++;
        } else {
          if (file.entry.kind === 'observation' || file.entry.kind === 'file_edit') sessionsWithRetainedObservations.add(sessionKey);
          retained++;
        }
        continue;
      }

      if (await this.unlinkEntry(file)) {
        if (!keepMarker) consumedMarkers?.clearConsumed(entryKey);
        drained++;
      } else {
        retained++;
      }
    }

    return { drained, retained, quarantined, expired };
  }

  private async unlinkEntry(file: HookSpoolFile): Promise<boolean> {
    try {
      await unlink(file.path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      logger.warn('HOOK', 'Hook spool entry was ingested but could not be removed', {
        kind: file.entry.kind,
        file: file.filename,
      }, error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  /**
   * Deletes a `session_end` for a never-registered session once past the
   * unknown-session grace window, with a debug log. True when the file is gone.
   */
  private async dropStaleSessionEnd(file: HookSpoolFile): Promise<boolean> {
    const ageMs = Date.now() - file.entry.enqueuedAtEpochMs;
    if (ageMs <= HOOK_SPOOL_SESSION_END_UNKNOWN_GRACE_MS) return false;
    try {
      await unlink(file.path);
    } catch (error) {
      // ENOENT: a concurrent drain (another worker process) already removed it.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      logger.warn('HOOK', 'Stale session_end for an unknown session could not be removed; keeping it', { file: file.filename },
        error instanceof Error ? error : new Error(String(error)));
      return false;
    }
    logger.debug('HOOK', 'Dropped session_end for a session that never started', {
      contentSessionId: file.entry.payload.contentSessionId,
      ageMinutes: Math.round(ageMs / 60_000),
      file: file.filename,
    });
    return true;
  }

  private async expireIfPastWindow(file: HookSpoolFile, windowMs: number, windowDescription: string): Promise<boolean> {
    const ageMs = Date.now() - file.entry.enqueuedAtEpochMs;
    if (ageMs <= windowMs) return false;

    const details = {
      kind: file.entry.kind,
      contentSessionId: file.entry.payload.contentSessionId,
      ageMinutes: Math.round(ageMs / 60_000),
      ageHours: Math.round(ageMs / 3_600_000),
      file: file.filename,
      expiredDirectory: this.expiredDirectory,
    };
    try {
      ensurePrivateSpoolDirectory(this.expiredDirectory);
      await rename(file.path, join(this.expiredDirectory, file.filename));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      logger.error('HOOK', `Hook spool entry is past its ${windowDescription} but could not be moved to expired/; keeping it`, details,
        error instanceof Error ? error : new Error(String(error)));
      return false;
    }
    logger.error('HOOK', `Hook spool entry was never accepted within its ${windowDescription}; moved to expired/`, details);
    return true;
  }

  private existingEnqueuedAt(entryPath: string): number | null {
    if (!existsSync(entryPath)) return null;
    try {
      const existing = parseHookSpoolEntry(readFileSync(entryPath, 'utf-8'));
      return 'corruptReason' in existing ? null : existing.enqueuedAtEpochMs;
    } catch (error) {
      logger.debug('HOOK', 'Could not read existing hook spool entry; writing a fresh one', { entryPath },
        error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  }

  private quarantineSync(filename: string, reason: string): boolean {
    const source = join(this.directory, filename);
    try {
      ensurePrivateSpoolDirectory(this.corruptDirectory);
      renameSync(source, join(this.corruptDirectory, filename));
      reportedTransientQuarantineFailures.delete(source);
      logger.error('HOOK', 'Quarantined corrupt hook spool entry', {
        file: filename,
        reason,
        corruptDirectory: this.corruptDirectory,
      });
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') {
        reportedTransientQuarantineFailures.delete(source);
        return true;
      }
      if (WINDOWS_RENAME_RETRY_CODES.has(code)) {
        if (!reportedTransientQuarantineFailures.has(source)) {
          reportedTransientQuarantineFailures.add(source);
          logger.warn('HOOK', 'Corrupt hook spool entry is locked; leaving it in place and retrying on a later drain', {
            file: filename, reason,
          }, error instanceof Error ? error : new Error(String(error)));
        }
        return false;
      }
      logger.error('HOOK', 'Corrupt hook spool entry could not be quarantined; leaving it in place', {
        file: filename,
        reason,
      }, error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  private async quarantine(filename: string, reason: string): Promise<boolean> {
    const source = join(this.directory, filename);
    try {
      ensurePrivateSpoolDirectory(this.corruptDirectory);
      await rename(source, join(this.corruptDirectory, filename));
      reportedTransientQuarantineFailures.delete(source);
      logger.error('HOOK', 'Quarantined corrupt hook spool entry', {
        file: filename,
        reason,
        corruptDirectory: this.corruptDirectory,
      });
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') {
        reportedTransientQuarantineFailures.delete(source);
        return true;
      }
      if (WINDOWS_RENAME_RETRY_CODES.has(code)) {
        if (!reportedTransientQuarantineFailures.has(source)) {
          reportedTransientQuarantineFailures.add(source);
          logger.warn('HOOK', 'Corrupt hook spool entry is locked; leaving it in place and retrying on a later drain', {
            file: filename, reason,
          }, error instanceof Error ? error : new Error(String(error)));
        }
        return false;
      }
      logger.error('HOOK', 'Corrupt hook spool entry could not be quarantined; leaving it in place', {
        file: filename,
        reason,
      }, error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  /** A reported locked file that has left the spool no longer needs suppressing. */
  private forgetReportedQuarantineFailuresNotIn(filenames: readonly string[]): void {
    if (reportedTransientQuarantineFailures.size === 0) return;
    const spoolDirectory = resolve(this.directory);
    const listedPaths = new Set(filenames.map(filename => join(this.directory, filename)));
    for (const reportedPath of reportedTransientQuarantineFailures) {
      if (resolve(dirname(reportedPath)) === spoolDirectory && !listedPaths.has(reportedPath)) {
        reportedTransientQuarantineFailures.delete(reportedPath);
      }
    }
  }

  private readEntries(): { files: HookSpoolFile[]; quarantined: number } {
    if (!existsSync(this.directory)) return { files: [], quarantined: 0 };

    let filenames: string[];
    try {
      filenames = readdirSync(this.directory).filter(filename => ENTRY_FILENAME.test(filename));
    } catch (error) {
      logger.warn('HOOK', 'Could not list hook spool entries', { directory: this.directory },
        error instanceof Error ? error : new Error(String(error)));
      return { files: [], quarantined: 0 };
    }

    this.forgetReportedQuarantineFailuresNotIn(filenames);
    const files: HookSpoolFile[] = [];
    let quarantined = 0;
    for (const filename of filenames) {
      const entryPath = join(this.directory, filename);
      let raw: string;
      try {
        raw = readFileSync(entryPath, 'utf-8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.warn('HOOK', 'Could not read hook spool entry; will retry', { file: filename },
            error instanceof Error ? error : new Error(String(error)));
        }
        continue;
      }
      const parsed = parseHookSpoolEntry(raw);
      if ('corruptReason' in parsed) {
        if (this.quarantineSync(filename, parsed.corruptReason)) quarantined++;
        continue;
      }
      reportedTransientQuarantineFailures.delete(entryPath);
      files.push({ entry: parsed, path: entryPath, filename });
    }

    files.sort((a, b) => a.entry.enqueuedAtEpochMs - b.entry.enqueuedAtEpochMs || a.filename.localeCompare(b.filename));
    return { files, quarantined };
  }

  private async readEntriesAsync(maxEntries: number = Number.POSITIVE_INFINITY): Promise<{ files: HookSpoolFile[]; quarantined: number; omitted: number }> {
    if (!existsSync(this.directory)) return { files: [], quarantined: 0, omitted: 0 };

    let filenames: string[];
    try {
      filenames = (await readdir(this.directory)).filter(filename => ENTRY_FILENAME.test(filename));
    } catch (error) {
      logger.warn('HOOK', 'Could not list hook spool entries', { directory: this.directory },
        error instanceof Error ? error : new Error(String(error)));
      return { files: [], quarantined: 0, omitted: 0 };
    }
    this.forgetReportedQuarantineFailuresNotIn(filenames);

    const files: HookSpoolFile[] = [];
    let quarantined = 0;
    let omitted = 0;
    // Parse inside each read so a batch never holds more than one batch of raw
    // payloads at once; a bounded drain keeps at most `maxEntries` parsed
    // entries, so the batch shrinks with the caller's limit instead of
    // dominating it.
    const batchSize = Math.max(1, Math.min(DRAIN_READ_BATCH_SIZE, maxEntries));
    for (let start = 0; start < filenames.length; start += batchSize) {
      const batch = filenames.slice(start, start + batchSize);
      const reads = await Promise.all(batch.map(async (filename): Promise<{ file: HookSpoolFile } | { corrupt: string; filename: string } | null> => {
        const entryPath = join(this.directory, filename);
        let raw: string;
        try {
          raw = await readFile(entryPath, 'utf-8');
        } catch (error) {
          // ENOENT: drained by a concurrent pass after the listing. Anything
          // else is retried on the next pass.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            logger.warn('HOOK', 'Could not read hook spool entry; will retry', { file: filename },
              error instanceof Error ? error : new Error(String(error)));
          }
          return null;
        }
        const parsed = parseHookSpoolEntry(raw);
        if ('corruptReason' in parsed) return { corrupt: parsed.corruptReason, filename };
        return { file: { entry: parsed, path: entryPath, filename } };
      }));

      for (const read of reads) {
        if (read === null) continue;
        if ('corrupt' in read) {
          if (await this.quarantine(read.filename, read.corrupt)) quarantined++;
          continue;
        }
        // Rewritten with a valid entry: a later corrupt write here is a new failure to report.
        reportedTransientQuarantineFailures.delete(read.file.path);
        files.push(read.file);
        if (files.length > maxEntries) omitted += retainOldestEntries(files, maxEntries);
      }
    }

    files.sort(compareSpoolFiles);
    return { files, quarantined, omitted };
  }
}

export function migrateLegacySessionEndReplay(
  spool: HookSpool,
  legacyDirectory: string = resolveLegacySessionEndReplayDirectory(),
): number {
  if (!existsSync(legacyDirectory)) return 0;

  let migrated = 0;
  for (const filename of readdirSync(legacyDirectory)) {
    if (!filename.endsWith('.json') || filename.startsWith('.')) continue;
    const legacyPath = join(legacyDirectory, filename);
    let raw: string | undefined;
    let entry: { contentSessionId?: unknown; platformSource?: unknown; requestedAtEpoch?: unknown } | null = null;
    try {
      raw = readFileSync(legacyPath, 'utf-8');
      entry = JSON.parse(raw);
    } catch (error) {
      logger.error('HOOK', 'Legacy SessionEnd replay entry is unreadable', { file: legacyPath });
    }
    if (entry && isNonEmptyString(entry.contentSessionId)) {
      spool.enqueue('session_end', {
        contentSessionId: entry.contentSessionId,
        platformSource: normalizePlatformSource(typeof entry.platformSource === 'string' ? entry.platformSource : undefined),
      }, typeof entry.requestedAtEpoch === 'number' && Number.isFinite(entry.requestedAtEpoch) ? entry.requestedAtEpoch : Date.now());
      unlinkSync(legacyPath);
      migrated++;
      continue;
    }
    ensurePrivateSpoolDirectory(spool.corruptDirectory);
    // Malformed legacy data must pass the same disk boundary as new captures.
    writePrivateSpoolJson(join(spool.corruptDirectory, `legacy-session-end-${filename}`), entry ?? raw ?? 'Unreadable capture removed');
    unlinkSync(legacyPath);
    logger.error('HOOK', 'Quarantined malformed legacy SessionEnd replay entry', {
      file: filename,
      corruptDirectory: spool.corruptDirectory,
    });
  }

  removeTree(legacyDirectory, dirname(legacyDirectory));
  if (migrated > 0) {
    logger.info('HOOK', 'Migrated legacy SessionEnd replay entries into the hook spool', { count: migrated });
  }
  return migrated;
}
