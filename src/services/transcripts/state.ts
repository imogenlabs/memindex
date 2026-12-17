import { existsSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { logger } from '../../utils/logger.js';
import { readJsonFileWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';

export interface IdleSegmentState {
  baseSessionId: string;
  segmentStartMs: number;
  lastEventMs: number;
  lastReceivedMs?: number;
  ended?: boolean;
}

export interface TranscriptWatchState {
  offsets: Record<string, number>;
  fileIdentities?: Record<string, string>;
  checkpointFingerprints?: Record<string, string>;
  pendingTools?: Record<string, Record<string, Record<string, { toolName: string; toolInput?: unknown }>>>;
  partials?: Record<string, string>;
  partialBytes?: Record<string, string>;
  frameLines?: Record<string, number>;
  cwds?: Record<string, string>;
  segments?: Record<string, IdleSegmentState>;
}

function normalizeMap<T>(value: unknown, valid: (value: unknown) => value is T): Record<string, T> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, T] => valid(entry[1])));
}

export function loadWatchState(statePath: string): TranscriptWatchState {
  try {
    if (!existsSync(statePath)) {
      return { offsets: {} };
    }
    const parsed = readJsonFileWithBom<TranscriptWatchState>(statePath);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { offsets: {} };
    const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    const text = (value: unknown): value is string => typeof value === 'string';
    const state: TranscriptWatchState = { offsets: normalizeMap(parsed.offsets, integer) };
    const continuation = <T>(map: Record<string, T>): Record<string, T> => Object.fromEntries(
      Object.entries(map).filter(([file]) => Object.hasOwn(state.offsets, file))
    );
    if (parsed.partials !== undefined) state.partials = continuation(normalizeMap(parsed.partials, text));
    if (parsed.partialBytes !== undefined) state.partialBytes = continuation(normalizeMap(parsed.partialBytes,
      (value): value is string => typeof value === 'string' && value.length > 0
        && Buffer.from(value, 'base64').toString('base64') === value));
    if (parsed.frameLines !== undefined) state.frameLines = continuation(normalizeMap(parsed.frameLines, integer));
    if (parsed.fileIdentities !== undefined) state.fileIdentities = continuation(normalizeMap(parsed.fileIdentities, text));
    if (parsed.checkpointFingerprints !== undefined) state.checkpointFingerprints = continuation(normalizeMap(parsed.checkpointFingerprints, text));
    if (parsed.pendingTools !== undefined) {
      const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
      const tool = (value: unknown): value is { toolName: string; toolInput?: unknown } =>
        record(value) && typeof value.toolName === 'string' && value.toolName.length > 0;
      state.pendingTools = Object.fromEntries(
        Object.entries(continuation(normalizeMap(parsed.pendingTools, record))).map(([file, sessions]) => [
          file, Object.fromEntries(Object.entries(normalizeMap(sessions, record)).map(([session, tools]) => [
            session, normalizeMap(tools, tool),
          ])),
        ]),
      );
    }
    if (parsed.cwds !== undefined) state.cwds = normalizeMap(parsed.cwds, text);
    if (parsed.segments !== undefined) {
      const record = (value: unknown): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null && !Array.isArray(value);
      const finitePositive = (value: unknown): value is number =>
        typeof value === 'number' && Number.isFinite(value) && value > 0;
      const segment = (value: unknown): value is IdleSegmentState =>
        record(value)
        && typeof value.baseSessionId === 'string' && value.baseSessionId.length > 0
        && finitePositive(value.segmentStartMs)
        && finitePositive(value.lastEventMs)
        && (value.lastReceivedMs === undefined || finitePositive(value.lastReceivedMs))
        && (value.ended === undefined || typeof value.ended === 'boolean');
      state.segments = continuation(normalizeMap(parsed.segments, segment));
    }
    return state;
  } catch (error) {
    logger.warn('TRANSCRIPT', 'Failed to load watch state, starting fresh', {
      statePath,
      error: error instanceof Error ? error.message : String(error)
    });
    return { offsets: {} };
  }
}

const MAX_SAVED_TOOL_INPUT_BYTES = 64 * 1024;

type PendingToolCall = { toolName: string; toolInput?: unknown };
const savedToolCalls = new WeakMap<PendingToolCall, PendingToolCall>();

function savedToolCall(tool: PendingToolCall): PendingToolCall {
  let saved = savedToolCalls.get(tool);
  if (!saved) {
    const inputBytes = tool.toolInput === undefined ? 0 : Buffer.byteLength(JSON.stringify(tool.toolInput) ?? '');
    saved = inputBytes <= MAX_SAVED_TOOL_INPUT_BYTES ? tool : { toolName: tool.toolName };
    savedToolCalls.set(tool, saved);
  }
  return saved;
}

function savedPendingTools(pendingTools: NonNullable<TranscriptWatchState['pendingTools']>): NonNullable<TranscriptWatchState['pendingTools']> {
  const saved: NonNullable<TranscriptWatchState['pendingTools']> = {};
  for (const [file, sessions] of Object.entries(pendingTools)) {
    saved[file] = {};
    for (const [session, tools] of Object.entries(sessions)) {
      saved[file][session] = {};
      for (const [id, tool] of Object.entries(tools)) saved[file][session][id] = savedToolCall(tool);
    }
  }
  return saved;
}

export function saveWatchState(statePath: string, state: TranscriptWatchState): void {
  try {
    const dir = dirname(statePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const saved = state.pendingTools ? { ...state, pendingTools: savedPendingTools(state.pendingTools) } : state;
    writeJsonFileAtomic(statePath, saved, { mode: 0o600 });
  } catch (error) {
    logger.warn('TRANSCRIPT', 'Failed to save watch state', {
      statePath,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}
