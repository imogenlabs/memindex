import { createHash } from 'crypto';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync, watch as fsWatch } from 'fs';
import { open, stat as statAsync } from 'fs/promises';
import { basename, join, resolve as resolvePath, sep as pathSep } from 'path';
import { logger } from '../../utils/logger.js';
import { stripUtf8Bom } from '../../shared/atomic-json.js';
import { expandHomePath } from './config.js';
import { matchesRule } from './field-utils.js';
import { loadWatchState, saveWatchState, type TranscriptWatchState, type IdleSegmentState } from './state.js';
import type { TranscriptCheckpointGate, TranscriptWatchConfig, TranscriptSchema, WatchTarget } from './types.js';
import {
  TranscriptAnchorError,
  TranscriptEventProcessor,
  TranscriptObservationError,
  TranscriptSummaryError,
  TranscriptSpoolError,
  type TranscriptFileContext,
  type TranscriptObservationTransport,
} from './processor.js';
import { decompressZstdFrameBytes, isZstdSupported, scanZstdFramesInFile, ZstdFrameTooLargeError, type ZstdScanResult } from './zstd-frames.js';

interface TailState {
  offset: number;
  readOffset: number;
  partial: string;
}

const WRITTEN_SINCE_STARTUP_SLACK_MS = 2000;

const MISSING_TRANSCRIPT_GRACE_MS = 1000;
const HELD_CHECKPOINT_POLL_MS = 2000;

const NEW_TRANSCRIPT_REPLAY_MAX_BYTES = 256 * 1024;

const MAX_BYTES_PER_PASS = 4 * 1024 * 1024;
// Keep real large turns (observed up to 44.17 MiB upstream) while bounding
// unfinished JSONL records across read passes. Oversized records are skipped whole.
export const MAX_RECORD_BYTES = 64 * 1024 * 1024;

const RESUME_SCAN_BYTES_PER_STEP = 16 * 1024 * 1024;

const WATCH_ROOT_SETTLE_MS = 100;
// Catch open-file appends within seconds even when the platform misses fs.watch.
const TAILED_APPEND_POLL_MS = 3000;

const YIELD_EVERY_N_LINES = 100;

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>(resolve => setImmediate(resolve));
}

const ZSTD_TRANSCRIPT_SUFFIX = '.jsonl.zstd';

async function zstdResumeOffset(filePath: string, size: number): Promise<number> {
  try {
    let position = 0;
    while (position < size) {
      const scan = scanZstdFramesInFile(filePath, position, size, RESUME_SCAN_BYTES_PER_STEP);
      if (scan.tornStart !== null) return scan.tornStart;
      if (scan.frames.length === 0) break;
      position = scan.frames[scan.frames.length - 1].end;
      await yieldToEventLoop();
    }
    return position;
  } catch {
    return size;
  }
}

const FIRST_LINE_MAX_BYTES = 1024 * 1024;

async function readFirstLine(filePath: string, isZstd: boolean, limit: number): Promise<string | null> {
  if (isZstd) {
    const parts: Buffer[] = [];
    const end = Math.min(limit, FIRST_LINE_MAX_BYTES);
    for (let offset = 0; offset < end;) {
      const { frames } = scanZstdFramesInFile(filePath, offset, end, 1);
      if (frames.length === 0) return null;
      const frame = frames[0];
      const compressed = await readByteRange(filePath, frame.start, frame.end - frame.start);
      let bytes: Buffer;
      try {
        bytes = decompressZstdFrameBytes(compressed, { start: 0, end: compressed.length, contentSize: frame.contentSize });
      } catch (error: unknown) {
        // A first line this large cannot be read from the frames the caller
        // allowed anyway; the watcher logs the frame it skipped and reads the
        // rest of the transcript from the next frame boundary.
        if (error instanceof ZstdFrameTooLargeError) return null;
        throw error;
      }
      const newline = bytes.indexOf(0x0a);
      parts.push(newline < 0 ? bytes : bytes.subarray(0, newline));
      // Decode only after the line is complete: a frame can also split UTF-8.
      if (newline >= 0) return stripUtf8Bom(Buffer.concat(parts).toString('utf8'));
      offset = frame.end;
    }
    return null;
  }
  const text = (await readByteRange(filePath, 0, Math.min(limit, FIRST_LINE_MAX_BYTES))).toString('utf8');
  const newline = text.indexOf('\n');
  return newline < 0 ? null : stripUtf8Bom(text.slice(0, newline));
}

const IDLE_SPLIT_END_MAX_RETRIES = 6;
const IDLE_SPLIT_END_RETRY_BASE_MS = 60_000;
const IDLE_SPLIT_END_RETRY_MAX_MS = 30 * 60_000;

function parseRecordTimestampMs(record: unknown): number | null {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const obj = record as Record<string, unknown>;
  for (const key of ['created_at', 'timestamp', 'time', 'createdAt']) {
    const value = obj[key];
    const ms = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value)
      : typeof value === 'string' ? Date.parse(value)
        : Number.NaN;
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return null;
}

export function formatIdleSegmentSessionId(baseSessionId: string, segmentStartMs: number): string {
  const marker = new Date(segmentStartMs)
    .toISOString()
    .replace(/\.000Z$/, 'Z')
    .replace(/[:.]/g, '-');
  return `${baseSessionId}-${marker}`;
}

function extractHeaderBaseSessionId(record: unknown): string | null {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const obj = record as Record<string, unknown>;
  if (obj.type !== 'session_header') return null;
  for (const key of ['session_id', 'agent_id']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

function fallbackBaseSessionIdFromPath(filePath: string, uuidFromPath: string | null): string {
  if (uuidFromPath) return uuidFromPath;
  const name = basename(filePath).replace(/\.jsonl(?:\.zstd)?$/i, '').trim();
  return name || 'session';
}

async function firstRecordTimeMs(filePath: string, isZstd: boolean, size: number): Promise<number | null> {
  try {
    const line = await readFirstLine(filePath, isZstd, size);
    if (line === null) return null;
    const record = JSON.parse(line) as Record<string, unknown> | null;
    return parseRecordTimestampMs(record);
  } catch {
    return null;
  }
}

function fileIdentityOf(stat: { dev: number; ino: number }): string {
  return `${stat.dev}:${stat.ino}`;
}

function isMissingPath(filePath: string): boolean {
  try {
    statSync(filePath);
    return false;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  }
}

const CHECKPOINT_FINGERPRINT_BYTES = 4096;

function fingerprintBeforeOffset(filePath: string, offset: number, identity: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    if (fileIdentityOf(fstatSync(fd)) !== identity) return null;
    const start = Math.max(0, offset - CHECKPOINT_FINGERPRINT_BYTES);
    const window = Buffer.alloc(offset - start);
    if (readSync(fd, window, 0, window.length, start) < window.length) return null;
    return createHash('sha256').update(window).digest('hex');
  } catch (error: unknown) {
    logger.debug('TRANSCRIPT', 'Could not fingerprint a transcript checkpoint', { file: filePath }, error instanceof Error ? error : undefined);
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function keepsCheckpointBytes(filePath: string, identity: string, size: number, offset: number, fingerprint: string | undefined): boolean {
  if (size < offset) return false;
  if (fingerprint === undefined) return true;
  return fingerprintBeforeOffset(filePath, offset, identity) === fingerprint;
}

async function readByteRange(filePath: string, start: number, length: number): Promise<Buffer> {
  const file = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

class FileTailer {
  private watcher: ReturnType<typeof fsWatch> | null = null;
  private tailState: TailState;
  private readTask: Promise<void> | null = null;
  private readPending = false;
  private closed = false;
  private readonly isZstd: boolean;
  private pendingRecordParts: Buffer[] = [];
  private pendingRecordBytes = 0;
  private frameLinesDone: number;
  private zstdPartialBytes?: Buffer;
  private fileIdentity?: string;
  private checkpointFingerprint?: string;
  checkpointEachLine = false;

  constructor(
    private filePath: string,
    initialOffset: number,
    private onLine: (line: string) => Promise<void>,
    private onOffset: (
      offset: number,
      partial: string,
      frameLinesDone: number,
      fileIdentity?: string,
      checkpointFingerprint?: string,
      partialBytes?: string,
      recoveryPointOnly?: boolean
    ) => void,
    initialPartial = '',
    initialFrameLinesDone = 0,
    initialFileIdentity?: string,
    initialCheckpointFingerprint?: string,
    private onReset?: () => void,
    initialPartialBytes?: string
  ) {
    this.fileIdentity = initialFileIdentity;
    this.checkpointFingerprint = initialCheckpointFingerprint;
    this.isZstd = filePath.endsWith(ZSTD_TRANSCRIPT_SUFFIX);
    this.zstdPartialBytes = this.isZstd && initialPartialBytes ? Buffer.from(initialPartialBytes, 'base64') : undefined;
    this.tailState = { offset: initialOffset, readOffset: initialOffset, partial: this.isZstd ? initialPartial : '' };
    this.frameLinesDone = this.isZstd ? initialFrameLinesDone : 0;
  }

  start(): void {
    this.requestRead();
    try {
      this.watcher = fsWatch(this.filePath, { persistent: true }, () => {
        this.requestRead();
      });
    } catch (error: unknown) {
      logger.debug('WORKER', 'Failed to watch transcript file', { file: this.filePath }, error instanceof Error ? error : undefined);
      this.watcher = null;
    }
  }

  close(): void {
    this.closed = true;
    this.watcher?.close();
    this.watcher = null;
  }

  poke(): void {
    this.requestRead();
  }

  /** Resolves when the read that is running, if any, is done. */
  async settled(): Promise<void> {
    while (this.readTask) await this.readTask;
  }

  /** Poll for appends, truncation and replacement when filesystem events are lost. */
  async hasBytesPastReadOffset(): Promise<boolean> {
    try {
      const stat = await statAsync(this.filePath);
      return stat.size !== this.tailState.readOffset || fileIdentityOf(stat) !== this.fileIdentity;
    } catch {
      return false;
    }
  }

  private requestRead(): void {
    if (this.closed) return;
    if (this.readTask) {
      this.readPending = true;
      return;
    }

    this.readTask = this.drainReads().finally(() => {
      this.readTask = null;
      if (this.readPending) this.requestRead();
    });
  }

  private async drainReads(): Promise<void> {
    do {
      this.readPending = false;
      await this.readNewData().catch(() => undefined);
      if (this.readPending) await yieldToEventLoop();
    } while (this.readPending && !this.closed);
  }

  private async readNewData(): Promise<void> {
    if (!existsSync(this.filePath)) return;

    let size = 0;
    let identity: string;
    try {
      const stat = statSync(this.filePath);
      size = stat.size;
      identity = fileIdentityOf(stat);
    } catch (error: unknown) {
      logger.debug('WORKER', 'Failed to stat transcript file', { file: this.filePath }, error instanceof Error ? error : undefined);
      return;
    }

    const identityChanged = identity !== this.fileIdentity;
    let replaced = false;
    if (identityChanged && this.fileIdentity !== undefined) {
      if (keepsCheckpointBytes(this.filePath, identity, size, this.tailState.offset, this.checkpointFingerprint)) {
        this.tailState.readOffset = this.tailState.offset;
        this.pendingRecordParts = [];
        this.pendingRecordBytes = 0;
      } else {
        replaced = true;
      }
    }
    this.fileIdentity = identity;

    const reset = replaced || size < this.tailState.readOffset;
    if (reset) {
      this.onReset?.();
      this.tailState.offset = 0;
      this.tailState.readOffset = 0;
      this.tailState.partial = '';
      this.zstdPartialBytes = undefined;
      this.pendingRecordParts = [];
      this.pendingRecordBytes = 0;
      this.frameLinesDone = 0;
    }

    if (size === this.tailState.readOffset) {
      if (identityChanged || reset) this.checkpoint(this.tailState.offset, this.tailState.partial);
      return;
    }

    if (this.isZstd) {
      await this.readNewZstdFrames(size);
    } else {
      await this.readNewJsonl(size);
    }
  }

  private checkpoint(offset: number, partial = '', partialBytes = this.zstdPartialBytes, recoveryPointOnly = false): void {
    this.zstdPartialBytes = partialBytes;
    this.tailState.offset = offset;
    this.tailState.partial = partial;
    this.checkpointFingerprint = this.fileIdentity === undefined
      ? undefined
      : fingerprintBeforeOffset(this.filePath, offset, this.fileIdentity) ?? undefined;
    this.onOffset(offset, partial, this.frameLinesDone, this.fileIdentity, this.checkpointFingerprint, this.zstdPartialBytes?.toString('base64'), recoveryPointOnly);
  }

  private async readNewJsonl(size: number): Promise<void> {
    const readFrom = this.tailState.readOffset;
    let chunk: Buffer;
    try {
      chunk = await readByteRange(this.filePath, readFrom, Math.min(size - readFrom, MAX_BYTES_PER_PASS));
    } catch (error: unknown) {
      logger.debug('WORKER', 'Failed to read transcript file', { file: this.filePath }, error instanceof Error ? error : undefined);
      return;
    }
    if (chunk.length === 0) return;
    this.tailState.readOffset = readFrom + chunk.length;

    let lineStart = 0;
    let dispatched = 0;
    for (let newline = chunk.indexOf(0x0a); newline !== -1; newline = chunk.indexOf(0x0a, lineStart)) {
      if (this.closed) {
        this.checkpoint(this.tailState.offset);
        return;
      }
      const recordStartOffset = this.tailState.offset;
      const recordBytes = readFrom + newline - recordStartOffset;
      let line: string | null = null;
      if (recordBytes > MAX_RECORD_BYTES) {
        logger.warn('TRANSCRIPT', 'Skipped a transcript record larger than the record cap', {
          file: this.filePath, capBytes: MAX_RECORD_BYTES, recordStartOffset, skippedBytes: recordBytes,
        });
      } else {
        const tail = chunk.subarray(lineStart, newline);
        const bytes = this.pendingRecordParts.length
          ? Buffer.concat([...this.pendingRecordParts, tail], this.pendingRecordBytes + tail.length) : tail;
        line = bytes.toString('utf8').trim() || null;
      }
      this.pendingRecordParts = [];
      this.pendingRecordBytes = 0;
      if (line) {
        try {
          await this.onLine(line);
        } catch {
          this.pendingRecordParts = [];
          this.pendingRecordBytes = 0;
          this.tailState.readOffset = this.tailState.offset;
          this.checkpoint(this.tailState.offset);
          return;
        }
      }
      lineStart = newline + 1;
      this.tailState.offset = readFrom + lineStart;
      if (line && ++dispatched % YIELD_EVERY_N_LINES === 0) {
        this.checkpoint(this.tailState.offset);
        await yieldToEventLoop();
      } else if (line && this.checkpointEachLine) {
        this.checkpoint(this.tailState.offset, '', undefined, true);
      }
    }

    if (lineStart < chunk.length) {
      const recordStartOffset = this.tailState.offset;
      const heldBytes = this.tailState.readOffset - recordStartOffset;
      if (heldBytes <= MAX_RECORD_BYTES) {
        const tail = lineStart === 0 ? chunk : Buffer.from(chunk.subarray(lineStart));
        this.pendingRecordParts.push(tail);
        this.pendingRecordBytes += tail.length;
      } else if (readFrom - recordStartOffset <= MAX_RECORD_BYTES) {
        this.pendingRecordParts = [];
        this.pendingRecordBytes = 0;
        logger.warn('TRANSCRIPT', 'Transcript record passed the record cap; it will be skipped when it ends', {
          file: this.filePath, capBytes: MAX_RECORD_BYTES, recordStartOffset, heldBytes,
        });
      }
    }
    this.checkpoint(this.tailState.offset);
    if (this.tailState.readOffset < size) this.readPending = true;
  }

  private async readNewZstdFrames(size: number): Promise<void> {
    const start = this.tailState.offset;
    let scan: ZstdScanResult;
    let bytes: Buffer;
    try {
      scan = scanZstdFramesInFile(this.filePath, start, size, MAX_BYTES_PER_PASS);
      if (scan.frames.length === 0) return;
      const end = scan.frames[scan.frames.length - 1].end;
      bytes = await readByteRange(this.filePath, start, end - start);
      if (bytes.length < end - start) return;
    } catch (error: unknown) {
      logger.warn('TRANSCRIPT', 'Failed to read zstd transcript frames', {
        file: this.filePath,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    let dispatched = 0;
    for (const frame of scan.frames) {
      let plain: Buffer;
      try {
        plain = decompressZstdFrameBytes(bytes, { start: frame.start - start, end: frame.end - start, contentSize: frame.contentSize });
      } catch (error) {
        if (error instanceof ZstdFrameTooLargeError) {
          // Skip the frame rather than park the cursor on it: the JSONL path
          // skips a record past MAX_RECORD_BYTES the same way, and a frame that
          // is over the cap every time would otherwise be retried on every
          // change event and never make progress. Unlike that path, one frame can
          // hold several records, and every one of them is lost here, along with
          // the carried prefix its first line would have completed.
          logger.warn('TRANSCRIPT', 'zstd frame decodes past the output cap; skipping the frame', {
            file: this.filePath,
            frameStart: frame.start,
            frameEnd: frame.end,
            declaredBytes: error.declaredBytes,
            capBytes: error.limitBytes,
          });
          this.frameLinesDone = 0;
          this.tailState.offset = frame.end;
          this.tailState.readOffset = frame.end;
          this.tailState.partial = '';
          this.zstdPartialBytes = undefined;
          continue;
        }
        this.checkpoint(this.tailState.offset, this.tailState.partial);
        return;
      }

      const partialBefore = this.tailState.partial;
      const partialBytesBefore = this.zstdPartialBytes;
      const combined = Buffer.concat([partialBytesBefore ?? Buffer.from(partialBefore, 'utf8'), plain]);
      const lines: string[] = [];
      let lineStart = 0;
      for (let newline = combined.indexOf(10); newline !== -1; newline = combined.indexOf(10, lineStart)) {
        lines.push(combined.toString('utf8', lineStart, newline));
        lineStart = newline + 1;
      }
      const remaining = combined.subarray(lineStart);
      const partialAfter = remaining.toString('utf8');
      const partialBytesAfter = Buffer.from(partialAfter, 'utf8').equals(remaining) ? undefined : Buffer.from(remaining);
      for (let index = this.frameLinesDone; index < lines.length; index++) {
        if (this.closed) {
          this.frameLinesDone = index;
          this.checkpoint(frame.start, partialBefore, partialBytesBefore);
          return;
        }
        const line = lines[index].trim();
        if (!line) continue;
        try {
          await this.onLine(line);
        } catch {
          this.frameLinesDone = index;
          this.tailState.readOffset = frame.start;
          this.checkpoint(frame.start, partialBefore, partialBytesBefore);
          return;
        }
        if (++dispatched % YIELD_EVERY_N_LINES === 0) await yieldToEventLoop();
      }

      this.frameLinesDone = 0;
      this.tailState.offset = frame.end;
      this.tailState.readOffset = frame.end;
      this.tailState.partial = partialBytesAfter ? '' : partialAfter;
      this.zstdPartialBytes = partialBytesAfter;
    }

    this.checkpoint(this.tailState.offset, this.tailState.partial);
    if (scan.tornStart === null && this.tailState.offset < size) this.readPending = true;
  }
}

export class TranscriptWatcher {
  private processor: TranscriptEventProcessor;
  private tailers = new Map<string, FileTailer>();
  private state: TranscriptWatchState;
  private fileContexts = new Map<string, TranscriptFileContext>();
  private retirementCandidates = new Set<string>();
  private retirementTimer: ReturnType<typeof setTimeout> | null = null;
  private heldCheckpoints = new Map<string, Array<{ sequence: number; apply: () => void; consumeTools: Array<() => void> }>>();
  private consumedToolCalls = new WeakSet<object>();
  private heldCheckpointTimer: ReturnType<typeof setInterval> | null = null;
  private missingTranscriptGraceMs = MISSING_TRANSCRIPT_GRACE_MS;
  private rootWatchers: Array<ReturnType<typeof fsWatch>> = [];
  private rootWatchSettleTimers = new Set<ReturnType<typeof setTimeout>>();
  private startedAtMs = 0;
  private warnedZstdUnsupported = false;
  private startingTailers = new Set<string>();
  private stopped = false;
  private appendPollTimer: ReturnType<typeof setInterval> | null = null;
  private appendPollInFlight = false;
  private idleSplitBaseIds = new Map<string, string>();
  /**
   * The segment each file is in now. `state.segments` holds the one that belongs to the saved offset, which can lag
   * behind while accepted work is pending, so a restart replays those lines into the session they came from.
   */
  private liveSegments = new Map<string, IdleSegmentState>();
  private idleSplitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private idleSplitEndChains = new Map<string, Promise<void>>();
  private idleSplitEndAttempts = new Map<string, number>();

  constructor(
    private config: TranscriptWatchConfig,
    private statePath: string,
    observationTransport: TranscriptObservationTransport = 'in-process',
    private checkpointGate?: TranscriptCheckpointGate,
    private appendPollIntervalMs = TAILED_APPEND_POLL_MS,
  ) {
    this.processor = new TranscriptEventProcessor(observationTransport);
    this.state = loadWatchState(statePath);
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.startedAtMs = Date.now();
    for (const watch of this.config.watches) {
      await this.setupWatch(watch);
    }
    if (this.stopped) return;
    for (const file of Object.keys(this.state.pendingTools ?? {})) {
      if (!this.tailers.has(file)) this.scheduleRetirementCheck(file);
    }
    this.startAppendPoll();
  }

  stop(): void {
    this.stopped = true;
    for (const tailer of this.tailers.values()) {
      tailer.close();
    }
    this.tailers.clear();
    for (const watcher of this.rootWatchers) {
      watcher.close();
    }
    this.rootWatchers = [];
    for (const timer of this.rootWatchSettleTimers) clearTimeout(timer);
    this.rootWatchSettleTimers.clear();
    if (this.retirementTimer) clearTimeout(this.retirementTimer);
    this.retirementTimer = null;
    this.retirementCandidates.clear();
    if (this.heldCheckpointTimer) clearInterval(this.heldCheckpointTimer);
    this.heldCheckpointTimer = null;
    this.heldCheckpoints.clear();
    if (this.appendPollTimer) clearInterval(this.appendPollTimer);
    this.appendPollTimer = null;
    for (const timer of this.idleSplitTimers.values()) clearTimeout(timer);
    this.idleSplitTimers.clear();
    this.idleSplitBaseIds.clear();
    this.liveSegments.clear();
  }

  private startAppendPoll(): void {
    if (this.appendPollTimer !== null || this.appendPollIntervalMs <= 0) return;
    this.appendPollTimer = setInterval(() => {
      void this.pollTailedAppends();
    }, this.appendPollIntervalMs);
    this.appendPollTimer.unref?.();
  }

  /**
   * Already-tailed files only. Stats are awaited one at a time, so a user with
   * thousands of historical rollouts never blocks hook or HTTP handling on a
   * synchronous stat loop, and the poll holds at most one stat in flight. A
   * tick still running when the next one fires makes that one a no-op. stop()
   * ends the tick at the next file, and a tailer removed meanwhile is skipped.
   */
  private async pollTailedAppends(): Promise<void> {
    if (this.stopped || this.appendPollInFlight) return;
    this.appendPollInFlight = true;
    try {
      for (const [file, tailer] of [...this.tailers]) {
        if (this.stopped) return;
        const unread = await tailer.hasBytesPastReadOffset();
        if (this.stopped) return;
        if (unread && this.tailers.get(file) === tailer) tailer.poke();
      }
    } finally {
      this.appendPollInFlight = false;
    }
  }

  private commitHeldCheckpoints(): void {
    const gate = this.checkpointGate;
    if (!gate) return;
    let changed = false;
    try {
      for (const [file, held] of this.heldCheckpoints) {
        const sessions = this.fileContexts.get(file)?.sessions ?? new Map<string, string>();
        let lo = 0;
        let hi = held.length - 1;
        let newest = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (gate.drainedThrough(sessions, held[mid].sequence)) {
            newest = mid;
            lo = mid + 1;
          } else hi = mid - 1;
        }
        if (newest < 0) continue;
        held[newest].apply();
        for (let index = 0; index <= newest; index++) {
          for (const consume of held[index].consumeTools) consume();
        }
        held.splice(0, newest + 1);
        if (held.length === 0) this.heldCheckpoints.delete(file);
        changed = true;
      }
    } catch (error) {
      logger.warn('TRANSCRIPT', 'Could not check buffered work for held checkpoints', {}, error instanceof Error ? error : undefined);
    }
    if (changed) saveWatchState(this.statePath, this.state);
    if (this.heldCheckpoints.size === 0 && this.heldCheckpointTimer) {
      clearInterval(this.heldCheckpointTimer);
      this.heldCheckpointTimer = null;
    }
  }

  private holdCheckpoint(file: string, apply: () => void, commitNow: boolean, consumeTools: Array<() => void>): void {
    const sequence = this.checkpointGate!.sequence();
    const held = this.heldCheckpoints.get(file) ?? [];
    const previous = held.at(-1);
    if (previous?.sequence === sequence) {
      previous.apply = apply;
      previous.consumeTools.push(...consumeTools);
    } else held.push({ sequence, apply, consumeTools });
    this.heldCheckpoints.set(file, held);
    if (commitNow) this.commitHeldCheckpoints();
    if (this.heldCheckpoints.size > 0 && !this.heldCheckpointTimer) {
      this.heldCheckpointTimer = setInterval(() => this.commitHeldCheckpoints(), HELD_CHECKPOINT_POLL_MS);
      this.heldCheckpointTimer.unref?.();
    }
  }

  private async setupWatch(watch: WatchTarget): Promise<void> {
    const schema = this.resolveSchema(watch);
    if (!schema) {
      logger.warn('TRANSCRIPT', 'Missing schema for watch', { watch: watch.name });
      return;
    }

    const resolvedPath = expandHomePath(watch.path);
    const files = this.resolveWatchFiles(resolvedPath);

    for (const filePath of files) this.getFileContext(filePath);
    const initialScan = { stateChanged: false };
    for (const filePath of files) {
      await this.addTailer(filePath, watch, schema, false, initialScan);
      await yieldToEventLoop();
    }
    if (initialScan.stateChanged) saveWatchState(this.statePath, this.state);

    this.watchTranscriptRoot(resolvedPath, watch, schema);
  }

  private watchTranscriptRoot(resolvedPath: string, watch: WatchTarget, schema: TranscriptSchema, moved = false): void {
    const target = this.selectWatchRoot(resolvedPath);
    if (!target) {
      logger.debug('TRANSCRIPT', 'Watch root does not exist, skipping fs.watch', { watch: watch.name, path: resolvedPath });
      return;
    }

    const { root, recursive } = target;
    try {
      const watcher: ReturnType<typeof fsWatch> = fsWatch(root, { recursive, persistent: true }, (_event, name) => {
        if (recursive) {
          this.handleRootWatchEvent(root, resolvedPath, watch, schema, name);
        } else {
          this.handleAncestorWatchEvent(watcher, root, resolvedPath, watch, schema, name);
        }
      });
      this.rootWatchers.push(watcher);
      if (moved || !recursive) this.settleRootWatch(watcher, root, recursive, resolvedPath, watch, schema);
      logger.info('TRANSCRIPT', recursive
        ? 'Watching transcript root recursively'
        : 'Transcript root does not exist yet; watching its closest existing directory', { watch: watch.name, watchRoot: root });
    } catch (error) {
      logger.warn('TRANSCRIPT', 'Failed to start fs.watch on transcript root', {
        watch: watch.name,
        watchRoot: root,
      }, error instanceof Error ? error : undefined);
    }
  }

  private isTranscriptFilePath(filePath: string): boolean {
    return filePath.endsWith('.jsonl') || filePath.endsWith(ZSTD_TRANSCRIPT_SUFFIX);
  }

  private queueDiscoveredTailer(filePath: string, watch: WatchTarget, schema: TranscriptSchema): void {
    if (this.tailers.has(filePath) || this.startingTailers.has(filePath)) return;
    void this.addTailer(filePath, watch, schema, true).catch(error => {
      logger.debug('TRANSCRIPT', 'Failed to add transcript tailer', { file: filePath, watch: watch.name }, error instanceof Error ? error : undefined);
    });
  }

  private handleRootWatchEvent(
    watchRoot: string,
    resolvedPath: string,
    watch: WatchTarget,
    schema: TranscriptSchema,
    name: string | null
  ): void {
    if (!name) return;
    // resolvePath returns an absolute path, so expandHomePath leaves it as is;
    // the forward-slash form is still the one older tailer-map keys use.
    const slashChanged = resolvePath(watchRoot, name).replace(/\\/g, '/');
    const nativeChanged = expandHomePath(resolvePath(watchRoot, name));
    // Literal relative targets retain their checkpoint key from startup.
    const literalKey = expandHomePath(resolvedPath);
    const matchesLiteral = !this.hasGlob(resolvedPath) && resolvePath(literalKey) === nativeChanged;
    const changed = this.tailers.has(nativeChanged)
      ? nativeChanged
      : this.tailers.has(slashChanged)
        ? slashChanged
        : matchesLiteral && this.tailers.has(literalKey)
          ? literalKey
        : nativeChanged;
    const existingTailer = this.tailers.get(changed);
    if (existingTailer) {
      if (!existsSync(changed)) {
        existingTailer.close();
        this.tailers.delete(changed);
        this.scheduleRetirementCheck(changed);
        return;
      }
      existingTailer.poke();
      return;
    }
    if (this.startingTailers.has(nativeChanged) || this.startingTailers.has(slashChanged)
      || (matchesLiteral && this.startingTailers.has(literalKey))) return;
    if (!this.touchesLiteralPrefix(nativeChanged, resolvedPath)) return;

    if (!this.hasGlob(resolvedPath)) {
      const resolvedTarget = expandHomePath(resolvePath(resolvedPath));
      if (nativeChanged === resolvedTarget || this.isTranscriptFilePath(nativeChanged)) {
        try {
          if (statSync(nativeChanged).isFile()) {
            this.queueDiscoveredTailer(nativeChanged, watch, schema);
          }
        } catch {
          // Path vanished before statSync; nothing to tail.
        }
        return;
      }
      try {
        if (statSync(nativeChanged).isDirectory()) {
          for (const entry of readdirSync(nativeChanged, { recursive: true, encoding: 'utf8' })) {
            const candidate = expandHomePath(join(nativeChanged, entry));
            if (candidate !== resolvedTarget && !this.isTranscriptFilePath(entry)) continue;
            if (!this.touchesLiteralPrefix(candidate, resolvedPath)) continue;
            try {
              if (statSync(candidate).isFile()) {
                this.queueDiscoveredTailer(candidate, watch, schema);
              }
            } catch {
              // Entry vanished before statSync.
            }
          }
        }
      } catch {
        // Path vanished or is unreadable.
      }
      return;
    }

    this.addDiscoveredTailers(resolvedPath, watch, schema);
  }

  private handleAncestorWatchEvent(
    ancestorWatcher: ReturnType<typeof fsWatch>,
    ancestor: string,
    resolvedPath: string,
    watch: WatchTarget,
    schema: TranscriptSchema,
    name: string | null
  ): void {
    if (this.stopped || !this.rootWatchers.includes(ancestorWatcher)) return;
    if (name && !this.touchesLiteralPrefix(resolvePath(ancestor, name), resolvedPath)) return;
    const next = this.selectWatchRoot(resolvedPath);
    if (next && next.root === ancestor && !next.recursive) return;

    ancestorWatcher.close();
    this.rootWatchers = this.rootWatchers.filter(watcher => watcher !== ancestorWatcher);
    this.watchTranscriptRoot(resolvedPath, watch, schema, true);
    this.addDiscoveredTailers(resolvedPath, watch, schema);
  }

  private settleRootWatch(
    watcher: ReturnType<typeof fsWatch>,
    root: string,
    recursive: boolean,
    resolvedPath: string,
    watch: WatchTarget,
    schema: TranscriptSchema
  ): void {
    const timer = setTimeout(() => {
      this.rootWatchSettleTimers.delete(timer);
      if (this.stopped || !this.rootWatchers.includes(watcher)) return;
      if (recursive) {
        this.addDiscoveredTailers(resolvedPath, watch, schema);
      } else {
        this.handleAncestorWatchEvent(watcher, root, resolvedPath, watch, schema, null);
      }
    }, WATCH_ROOT_SETTLE_MS);
    this.rootWatchSettleTimers.add(timer);
  }

  private getFileContext(file: string): TranscriptFileContext {
    let context = this.fileContexts.get(file);
    if (!context) {
      const pendingTools = this.state.pendingTools?.[file];
      context = {
        cwd: this.state.cwds?.[file],
        pendingTools: pendingTools
          ? Object.fromEntries(Object.entries(pendingTools).map(([key, tools]) => [key, { ...tools }]))
          : undefined,
        isCurrent: () => this.isCheckpointedFile(file),
      };
      this.fileContexts.set(file, context);
    }
    this.processor.registerFileContext(context);
    return context;
  }

  private isCheckpointedFile(file: string): boolean {
    try {
      const stat = statSync(file);
      return fileIdentityOf(stat) === this.state.fileIdentities?.[file] && stat.size >= (this.state.offsets[file] ?? 0);
    } catch {
      return false;
    }
  }

  private scheduleRetirementCheck(file: string): void {
    this.retirementCandidates.add(file);
    this.retirementTimer ??= setTimeout(() => this.retireMissingTranscripts(), this.missingTranscriptGraceMs);
  }

  private retireMissingTranscripts(): void {
    this.retirementTimer = null;
    const candidates = [...this.retirementCandidates];
    this.retirementCandidates.clear();
    if (this.stopped) return;
    let retired = false;
    for (const file of candidates) {
      if (this.tailers.has(file) || !isMissingPath(file)) continue;
      const context = this.fileContexts.get(file);
      if (context) this.processor.retireFileContext(context);
      this.fileContexts.delete(file);
      this.heldCheckpoints.delete(file);
      if (this.state.pendingTools?.[file]) {
        delete this.state.pendingTools[file];
        retired = true;
      }
      this.clearIdleSplitState(file);
      if (this.state.segments?.[file]) {
        delete this.state.segments[file];
        retired = true;
      }
    }
    if (retired) saveWatchState(this.statePath, this.state);
  }

  private forgetReplacedTranscript(filePath: string, fileContext: TranscriptFileContext): void {
    this.heldCheckpoints.delete(filePath);
    this.processor.resetFileContext(fileContext);
    delete this.state.pendingTools?.[filePath];
    delete this.state.cwds?.[filePath];
    this.clearIdleSplitState(filePath);
    delete this.state.segments?.[filePath];
  }

  private clearIdleSplitState(filePath: string): void {
    const timer = this.idleSplitTimers.get(filePath);
    if (timer) clearTimeout(timer);
    this.idleSplitTimers.delete(filePath);
    this.idleSplitBaseIds.delete(filePath);
    this.liveSegments.delete(filePath);
    this.idleSplitEndAttempts.delete(filePath);
  }

  private scheduleIdleSegmentEnd(
    filePath: string,
    watch: WatchTarget,
    fileContext: TranscriptFileContext,
    delayMs: number,
  ): void {
    const existing = this.idleSplitTimers.get(filePath);
    if (existing) clearTimeout(existing);
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.idleSplitTimers.delete(filePath);
      void this.flushIdleSegmentEnd(filePath, watch, fileContext);
    }, Math.max(0, delayMs));
    timer.unref?.();
    this.idleSplitTimers.set(filePath, timer);
  }

  private async flushIdleSegmentEnd(
    filePath: string,
    watch: WatchTarget,
    fileContext: TranscriptFileContext,
  ): Promise<void> {
    if (this.stopped) return;
    const segment = this.liveSegments.get(filePath);
    if (!segment || segment.ended) return;
    const sessionId = formatIdleSegmentSessionId(segment.baseSessionId, segment.segmentStartMs);
    const run = (this.idleSplitEndChains.get(filePath) ?? Promise.resolve()).then(async () => {
      if (this.stopped) return;
      const current = this.liveSegments.get(filePath);
      if (!current || current.ended) return;
      if (formatIdleSegmentSessionId(current.baseSessionId, current.segmentStartMs) !== sessionId) return;
      try {
        await this.processor.endSession(watch, sessionId, fileContext);
        current.ended = true;
        this.idleSplitEndAttempts.delete(filePath);
        this.saveEndedSegment(filePath, { ...current });
      } catch (error: unknown) {
        // Retry the same segment with a bounded backoff; the identity check above stops a retry
        // from ending a newer segment.
        const attempt = (this.idleSplitEndAttempts.get(filePath) ?? 0) + 1;
        this.idleSplitEndAttempts.set(filePath, attempt);
        const retry = attempt <= IDLE_SPLIT_END_MAX_RETRIES;
        logger.warn('TRANSCRIPT', 'Failed to end idle transcript session segment', {
          watch: watch.name,
          file: basename(filePath),
          sessionId,
          attempt,
          retry,
        }, error instanceof Error ? error : undefined);
        if (retry && !this.stopped && !this.idleSplitTimers.has(filePath)) {
          this.scheduleIdleSegmentEnd(filePath, watch, fileContext,
            Math.min(IDLE_SPLIT_END_RETRY_BASE_MS * 2 ** (attempt - 1), IDLE_SPLIT_END_RETRY_MAX_MS));
        }
      }
    });
    this.idleSplitEndChains.set(filePath, run);
    await run;
  }

  /** Saves that a segment ended, after any lines of the file whose work is still pending. */
  private saveEndedSegment(filePath: string, segment: IdleSegmentState): void {
    const save = () => { (this.state.segments ??= {})[filePath] = segment; };
    const pending = this.heldCheckpoints.get(filePath)?.at(-1)?.apply;
    if (this.checkpointGate) {
      // Only the newest held checkpoint is applied, so this one carries the one before it.
      this.holdCheckpoint(filePath, () => { pending?.(); save(); }, true, []);
      return;
    }
    save();
    saveWatchState(this.statePath, this.state);
  }

  private addDiscoveredTailers(resolvedPath: string, watch: WatchTarget, schema: TranscriptSchema): void {
    for (const filePath of this.resolveWatchFiles(resolvedPath)) {
      this.queueDiscoveredTailer(filePath, watch, schema);
    }
  }

  private touchesLiteralPrefix(changedPath: string, resolvedPath: string): boolean {
    const changed = changedPath.replace(/\\/g, '/');
    const prefix = resolvePath(this.literalWatchPrefix(resolvedPath)).replace(/\\/g, '/');
    const isInside = (path: string, directory: string) => path.startsWith(directory.endsWith('/') ? directory : directory + '/');
    return changed === prefix || isInside(changed, prefix) || isInside(prefix, changed);
  }

  private literalWatchPrefix(inputPath: string): string {
    let candidate = inputPath;
    if (this.hasGlob(inputPath)) {
      const segments = inputPath.split(/[/\\]/);
      const literalSegments: string[] = [];
      for (const segment of segments) {
        if (/[*?[\]{}()]/.test(segment)) break;
        literalSegments.push(segment);
      }
      if (literalSegments.length === 0 || (literalSegments.length === 1 && literalSegments[0] === '')) return '';
      candidate = literalSegments.join(pathSep);
    }
    return candidate;
  }

  private selectWatchRoot(inputPath: string): { root: string; recursive: boolean } | null {
    const literalPrefix = this.literalWatchPrefix(inputPath);
    if (!literalPrefix) return null;
    const prefix = resolvePath(literalPrefix);
    try {
      return { root: statSync(prefix).isDirectory() ? prefix : resolvePath(prefix, '..'), recursive: true };
    } catch {
    }
    for (let candidate = resolvePath(prefix, '..'); resolvePath(candidate, '..') !== candidate; candidate = resolvePath(candidate, '..')) {
      try {
        if (statSync(candidate).isDirectory()) return { root: candidate, recursive: false };
      } catch {
      }
    }
    return null;
  }

  private resolveSchema(watch: WatchTarget): TranscriptSchema | null {
    if (typeof watch.schema === 'string') {
      return this.config.schemas?.[watch.schema] ?? null;
    }
    return watch.schema;
  }

  private resolveWatchFiles(inputPath: string): string[] {
    if (this.hasGlob(inputPath)) {
      return this.scanGlob(this.normalizeGlobPattern(inputPath));
    }

    if (existsSync(inputPath)) {
      try {
        const stat = statSync(inputPath);
        if (stat.isDirectory()) {
          return [
            ...this.scanGlob(this.normalizeGlobPattern(join(inputPath, '**', '*.jsonl'))),
            ...this.scanGlob(this.normalizeGlobPattern(join(inputPath, '**', `*${ZSTD_TRANSCRIPT_SUFFIX}`))),
          ];
        }
        return [inputPath];
      } catch (error: unknown) {
        logger.debug('WORKER', 'Failed to stat watch path', { path: inputPath }, error instanceof Error ? error : undefined);
        return [];
      }
    }

    return [];
  }

  private scanGlob(pattern: string): string[] {
    try {
      return Array.from(new Bun.Glob(pattern).scanSync({ absolute: true, onlyFiles: true, dot: true }));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];
      throw error;
    }
  }

  private normalizeGlobPattern(inputPath: string): string {
    return inputPath.replace(/\\/g, '/');
  }

  private hasGlob(inputPath: string): boolean {
    return /[*?[\]{}()]/.test(inputPath);
  }

  private async addTailer(
    filePath: string,
    watch: WatchTarget,
    schema: TranscriptSchema,
    discoveredAfterStartup: boolean = false,
    initialScan?: { stateChanged: boolean }
  ): Promise<void> {
    filePath = expandHomePath(filePath);
    if (this.tailers.has(filePath) || this.startingTailers.has(filePath)) return;
    this.startingTailers.add(filePath);
    try {
      await this.startTailer(filePath, watch, schema, discoveredAfterStartup, initialScan);
    } finally {
      this.startingTailers.delete(filePath);
    }
  }

  private async startTailer(
    filePath: string,
    watch: WatchTarget,
    schema: TranscriptSchema,
    discoveredAfterStartup: boolean,
    initialScan?: { stateChanged: boolean }
  ): Promise<void> {
    const isZstd = filePath.endsWith(ZSTD_TRANSCRIPT_SUFFIX);
    if (isZstd && !isZstdSupported()) {
      if (!this.warnedZstdUnsupported) {
        this.warnedZstdUnsupported = true;
        logger.warn('TRANSCRIPT', 'Skipping zstd transcripts: this runtime has no zlib.zstdDecompressSync (update Bun or Node)', {
          file: filePath,
        });
      }
      return;
    }

    const sessionIdOverride = this.extractSessionIdFromPath(filePath);
    const fileContext = this.getFileContext(filePath);

    const savedOffset = this.state.offsets[filePath];
    let offset = savedOffset ?? 0;
    let stateChanged = false;
    if (savedOffset === undefined && watch.startAtEnd) {
      try {
        const stat = statSync(filePath);
        const writtenSinceStartup =
          discoveredAfterStartup && stat.mtimeMs >= this.startedAtMs - WRITTEN_SINCE_STARTUP_SLACK_MS;
        const replayFromStart = writtenSinceStartup && await this.startedAfterThisWatcher(filePath, isZstd, stat.size);
        if (!replayFromStart) offset = isZstd ? await zstdResumeOffset(filePath, stat.size) : stat.size;
        if (this.stopped) return;
        this.state.offsets[filePath] = offset;
        stateChanged = true;
      } catch (error: unknown) {
        logger.debug('WORKER', 'Failed to stat file for startAtEnd offset', { file: filePath }, error instanceof Error ? error : undefined);
        offset = 0;
      }
    }

    try {
      const stat = statSync(filePath);
      const identity = fileIdentityOf(stat);
      const savedIdentity = this.state.fileIdentities?.[filePath];
      const replaced = savedOffset !== undefined && savedIdentity !== undefined &&
        !keepsCheckpointBytes(filePath, identity, stat.size, savedOffset, this.state.checkpointFingerprints?.[filePath]);
      if (replaced) {
        offset = 0;
        this.state.offsets[filePath] = 0;
        delete this.state.partials?.[filePath];
        delete this.state.partialBytes?.[filePath];
        delete this.state.frameLines?.[filePath];
        this.forgetReplacedTranscript(filePath, fileContext);
      }
      if (replaced || identity !== savedIdentity) {
        (this.state.fileIdentities ??= {})[filePath] = identity;
        const fingerprint = fingerprintBeforeOffset(filePath, offset, identity);
        if (fingerprint !== null) {
          (this.state.checkpointFingerprints ??= {})[filePath] = fingerprint;
        } else {
          delete this.state.checkpointFingerprints?.[filePath];
        }
        stateChanged = true;
      }
    } catch (error: unknown) {
      logger.debug('WORKER', 'Failed to stat transcript file for its identity', { file: filePath }, error instanceof Error ? error : undefined);
    }
    if (stateChanged) {
      if (discoveredAfterStartup) saveWatchState(this.statePath, this.state);
      else if (initialScan) initialScan.stateChanged = true;
    }

    let primeFirstLine = offset > 0 && (
      Boolean(schema.sessionIdPath)
      || Boolean(watch.subagentSource)
      || Boolean(watch.idleSplitMinutes)
      || !fileContext.cwd
    );
    if (watch.idleSplitMinutes) {
      const savedSegment = this.state.segments?.[filePath];
      if (savedSegment) {
        this.idleSplitBaseIds.set(filePath, savedSegment.baseSessionId);
        this.liveSegments.set(filePath, { ...savedSegment });
      }
    }
    const tailer = new FileTailer(
      filePath,
      offset,
      async (line: string) => {
        try {
          if (primeFirstLine) {
            primeFirstLine = false;
            await this.primeFromFirstLine(filePath, offset, watch, schema, sessionIdOverride, fileContext);
          }
          await this.handleLine(line, watch, schema, filePath, sessionIdOverride, fileContext);
        } finally {
          if (fileContext.pendingTools && !this.checkpointGate) {
            (this.state.pendingTools ??= {})[filePath] = fileContext.pendingTools;
          }
          if (fileContext.cwd && fileContext.cwd !== this.state.cwds?.[filePath]) {
            (this.state.cwds ??= {})[filePath] = fileContext.cwd;
          }
        }
      },
      (newOffset: number, partial: string, frameLinesDone: number, fileIdentity?: string, checkpointFingerprint?: string, partialBytes?: string, recoveryPointOnly = false) => {
        const pendingTools = this.checkpointGate && fileContext.pendingTools
          ? Object.fromEntries(Object.entries(fileContext.pendingTools).map(([key, tools]) => [key, { ...tools }]))
          : undefined;
        const consumeTools = (fileContext.toolConsumptions?.splice(0) ?? []).flatMap(({ owner, sessionKey, toolId, tool }) => {
          const ownerFile = [...this.fileContexts].find(([, context]) => context === owner)?.[0];
          if (!ownerFile) return [];
          return [() => {
            this.consumedToolCalls.add(tool);
            const savedTools = this.state.pendingTools?.[ownerFile]?.[sessionKey];
            if (savedTools?.[toolId] === tool) delete savedTools[toolId];
          }];
        });
        const liveSegment = this.liveSegments.get(filePath);
        const segment = liveSegment ? { ...liveSegment } : undefined;
        const apply = () => {
          if (segment) (this.state.segments ??= {})[filePath] = segment;
          if (pendingTools) {
            for (const [sessionKey, tools] of Object.entries(pendingTools)) {
              for (const [toolId, tool] of Object.entries(tools)) {
                if (this.consumedToolCalls.has(tool)) delete tools[toolId];
              }
              if (Object.keys(tools).length === 0) delete pendingTools[sessionKey];
            }
            (this.state.pendingTools ??= {})[filePath] = pendingTools;
          }
          if (fileIdentity !== undefined) (this.state.fileIdentities ??= {})[filePath] = fileIdentity;
          if (checkpointFingerprint !== undefined) {
            (this.state.checkpointFingerprints ??= {})[filePath] = checkpointFingerprint;
          } else if (this.state.checkpointFingerprints) {
            delete this.state.checkpointFingerprints[filePath];
          }
          this.state.offsets[filePath] = newOffset;
          if (partial) {
            (this.state.partials ??= {})[filePath] = partial;
          } else if (this.state.partials) {
            delete this.state.partials[filePath];
          }
          if (partialBytes) (this.state.partialBytes ??= {})[filePath] = partialBytes;
          else if (this.state.partialBytes) delete this.state.partialBytes[filePath];
          if (frameLinesDone > 0) {
            (this.state.frameLines ??= {})[filePath] = frameLinesDone;
          } else if (this.state.frameLines) {
            delete this.state.frameLines[filePath];
          }
        };
        if (this.checkpointGate) {
          this.holdCheckpoint(filePath, apply, !recoveryPointOnly, consumeTools);
          return;
        }
        apply();
        for (const consume of consumeTools) consume();
        saveWatchState(this.statePath, this.state);
      },
      this.state.partials?.[filePath] ?? '',
      this.state.frameLines?.[filePath] ?? 0,
      this.state.fileIdentities?.[filePath],
      this.state.checkpointFingerprints?.[filePath],
      () => this.forgetReplacedTranscript(filePath, fileContext),
      this.state.partialBytes?.[filePath]
    );

    tailer.checkpointEachLine = Boolean(this.checkpointGate);
    tailer.start();
    this.tailers.set(filePath, tailer);
    const restored = this.liveSegments.get(filePath);
    if (watch.idleSplitMinutes && restored && !restored.ended) {
      const gapMs = watch.idleSplitMinutes * 60 * 1000;
      // Lines still waiting in the file belong to this segment, so read them before it can time out.
      void tailer.settled().then(() => {
        const segment = this.liveSegments.get(filePath);
        if (this.tailers.get(filePath) !== tailer || !segment || segment.ended || this.idleSplitTimers.has(filePath)) return;
        const elapsedMs = segment.lastReceivedMs ? Math.max(0, Date.now() - segment.lastReceivedMs) : 0;
        this.scheduleIdleSegmentEnd(filePath, watch, fileContext, Math.max(0, gapMs - elapsedMs));
      });
    }
    logger.info('TRANSCRIPT', 'Watching transcript file', {
      file: filePath,
      watch: watch.name,
      schema: schema.name
    });
  }

  private async startedAfterThisWatcher(filePath: string, isZstd: boolean, size: number): Promise<boolean> {
    const firstRecordAt = await firstRecordTimeMs(filePath, isZstd, size);
    if (firstRecordAt !== null) return firstRecordAt >= this.startedAtMs - WRITTEN_SINCE_STARTUP_SLACK_MS;
    return size <= NEW_TRANSCRIPT_REPLAY_MAX_BYTES;
  }

  private async primeFromFirstLine(
    filePath: string,
    resumedAt: number,
    watch: WatchTarget,
    schema: TranscriptSchema,
    sessionIdOverride: string | null,
    fileContext: TranscriptFileContext
  ): Promise<void> {
    try {
      const firstLine = await readFirstLine(filePath, filePath.endsWith(ZSTD_TRANSCRIPT_SUFFIX), resumedAt);
      if (firstLine === null) return;
      const parsed = JSON.parse(firstLine);
      const headerId = extractHeaderBaseSessionId(parsed);
      if (headerId) this.idleSplitBaseIds.set(filePath, headerId);
      await this.processor.primeSessionContext(parsed, watch, schema, sessionIdOverride, fileContext);
    } catch (error: unknown) {
      logger.debug('TRANSCRIPT', 'Could not read the first line of a resumed transcript', {
        watch: watch.name,
        file: basename(filePath),
      }, error instanceof Error ? error : undefined);
    }
  }

  private async handleLine(
    line: string,
    watch: WatchTarget,
    schema: TranscriptSchema,
    filePath: string,
    sessionIdOverride: string | null,
    fileContext: TranscriptFileContext
  ): Promise<void> {
    try {
      const entry = JSON.parse(line);
      if (watch.idleSplitMinutes) {
        const pendingEnd = this.idleSplitEndChains.get(filePath);
        if (pendingEnd) await pendingEnd;

        const headerId = extractHeaderBaseSessionId(entry);
        if (headerId) this.idleSplitBaseIds.set(filePath, headerId);

        const matchesAnyEvent = schema.events.some(event => matchesRule(entry, event.match, schema));
        if (!matchesAnyEvent) return;

        // A new turn: the old idle deadline must not end this segment while the line is processed.
        const pendingTimer = this.idleSplitTimers.get(filePath);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          this.idleSplitTimers.delete(filePath);
        }
        this.idleSplitEndAttempts.delete(filePath);

        const gapMs = watch.idleSplitMinutes * 60 * 1000;
        const lineMs = parseRecordTimestampMs(entry);
        const nowMs = Date.now();
        let segment = this.liveSegments.get(filePath);
        const baseSessionId = this.idleSplitBaseIds.get(filePath)
          ?? segment?.baseSessionId
          ?? fallbackBaseSessionIdFromPath(filePath, sessionIdOverride);

        if (!segment || segment.ended) {
          const segmentStartMs = lineMs ?? nowMs;
          segment = {
            baseSessionId,
            segmentStartMs,
            lastEventMs: segmentStartMs,
            lastReceivedMs: nowMs,
            ended: false,
          };
          this.liveSegments.set(filePath, segment);
        } else if (lineMs !== null && lineMs - segment.lastEventMs >= gapMs) {
          const existingTimer = this.idleSplitTimers.get(filePath);
          if (existingTimer) {
            clearTimeout(existingTimer);
            this.idleSplitTimers.delete(filePath);
          }
          const previousSessionId = formatIdleSegmentSessionId(segment.baseSessionId, segment.segmentStartMs);
          await this.processor.endSession(watch, previousSessionId, fileContext);
          segment = {
            baseSessionId,
            segmentStartMs: lineMs,
            lastEventMs: lineMs,
            lastReceivedMs: nowMs,
            ended: false,
          };
          this.liveSegments.set(filePath, segment);
        } else {
          if (lineMs !== null && lineMs > segment.lastEventMs) segment.lastEventMs = lineMs;
          segment.lastReceivedMs = nowMs;
        }

        const effectiveSessionId = formatIdleSegmentSessionId(segment.baseSessionId, segment.segmentStartMs);
        fileContext.sessionId = effectiveSessionId;
        fileContext.segmentSessionId = effectiveSessionId;
        await this.processor.processEntry(entry, watch, schema, effectiveSessionId, fileContext);
        this.scheduleIdleSegmentEnd(filePath, watch, fileContext, gapMs);
        return;
      }
      await this.processor.processEntry(entry, watch, schema, sessionIdOverride ?? undefined, fileContext);
    } catch (error: unknown) {
      if (error instanceof TranscriptAnchorError || error instanceof TranscriptObservationError || error instanceof TranscriptSummaryError || error instanceof TranscriptSpoolError) {
        logger.warn('TRANSCRIPT', 'Transcript event not accepted; it is retried from its own line', {
          watch: watch.name,
          file: basename(filePath),
          error: error.message,
        });
        throw error;
      }
      if (error instanceof Error) {
        logger.debug('TRANSCRIPT', 'Failed to parse transcript line', {
          watch: watch.name,
          file: basename(filePath)
        }, error);
      } else {
        logger.warn('TRANSCRIPT', 'Failed to parse transcript line (non-Error thrown)', {
          watch: watch.name,
          file: basename(filePath),
          error: String(error)
        });
      }
    }
  }

  private extractSessionIdFromPath(filePath: string): string | null {
    const match = filePath.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    return match ? match[0] : null;
  }
}
