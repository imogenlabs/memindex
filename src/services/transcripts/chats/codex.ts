import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { basename, join } from 'path';
import { compareReleaseVersions } from '../../../shared/version-order.js';
import type { ClaudeCodeSession, SessionFiles, TranscriptEvent, TranscriptToolEvent } from '../claude-code-transcript.js';
import { decompressZstdFrameBytes, isZstdSupported, scanZstdFramesInFile } from '../zstd-frames.js';
import { asData, findFiles, isRecord, parseTime, textOf } from './walk.js';

export const CODEX_SESSIONS_DIR = (): string => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');

const ROLLOUT = /^rollout-.*\.jsonl(?:\.zst)?$/;
const SESSION_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i;

export function findCodexSessions(root: string): SessionFiles[] {
  // Codex archives by moving a rollout beside sessions, retaining its identity.
  const directories = basename(root) === 'sessions' ? [root, join(root, '..', 'archived_sessions')] : [root];
  return directories.flatMap(directory => findFiles(directory, ROLLOUT, 5))
    // The plain sibling remains authoritative while Codex compresses a rollout.
    .filter(file => !file.path.endsWith('.zst') || !existsSync(file.path.slice(0, -4)))
    .map(file => ({
      sessionId: SESSION_ID.exec(file.path)?.[1] ?? basename(file.path).replace(/\.jsonl(?:\.zst)?$/, ''),
      transcriptPath: file.path,
      subagentPaths: [],
      lastModifiedMs: file.mtimeMs,
    }));
}

// What Codex puts in the conversation as a "user" turn that no person typed.
const INJECTED = ['# AGENTS.md instructions', '<environment_context>', '<user_instructions>', '<INSTRUCTIONS>', '<permissions', '<skills_instructions>', '<turn_aborted>', '<user_action>', '<subagent_notification>'];
const EXTERNAL_IMPORT = '<EXTERNAL SESSION IMPORTED>';

const isInjected = (text: string): boolean => {
  const head = text.trimStart();
  return INJECTED.some(prefix => head.startsWith(prefix));
};

const withoutScheme = (cwd: unknown): string | null =>
  typeof cwd === 'string' && cwd ? cwd.replace(/^file:\/\//, '') : null;

function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  return textOf(output) || JSON.stringify(output ?? '');
}

interface Turn {
  at: number | null;
  text: string;
  id: string;
}

function forkThreadId(meta: Record<string, unknown>): string | null {
  const version = meta.cli_version;
  const order = typeof version === 'string' && !version.split('+')[0].includes('-')
    ? compareReleaseVersions(version, '0.154.0') : null;
  return typeof meta.id === 'string' && meta.id
    && typeof meta.forked_from_id === 'string' && meta.forked_from_id
    && order !== null && order >= 0 ? meta.id : null;
}

/**
 * Reads one Codex CLI rollout file. Codex has written the same conversation in more than
 * one shape over its versions; turns are taken from completed items, plain events and the raw
 * conversation records, and a turn that appears in more than one shape is counted once.
 */
export function parseCodexRollout(text: string, fallbackSessionId: string, transcriptPath: string): ClaudeCodeSession {
  let sessionId = fallbackSessionId;
  let cwd: string | null = null;
  const users: Record<'item' | 'event' | 'record', Turn[]> = { item: [], event: [], record: [] };
  const assistants: Record<'item' | 'event' | 'record', Turn[]> = { item: [], event: [], record: [] };
  const calls = new Map<string, TranscriptToolEvent>();
  const finished: TranscriptToolEvent[] = [];
  let order = 0;
  let sawSessionMeta = false;
  let awaitingThreadId: string | null = null;
  let importedTurnId: string | null = null;

  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let line: unknown;
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isRecord(line) || !isRecord(line.payload)) continue;
    const payload = line.payload;
    const at = parseTime(line.timestamp);
    const kind = payload.type;

    if (line.type === 'session_meta') {
      if (!sawSessionMeta) {
        sawSessionMeta = true;
        const id = payload.id ?? payload.session_id;
        if (typeof id === 'string' && id) sessionId = id;
        cwd ??= withoutScheme(payload.cwd);
        awaitingThreadId = forkThreadId(payload);
      }
      continue;
    }
    // Verified fork creators write child settings after the copied history.
    // Older creators retain their historical interpretation on resume/upgrade.
    if (awaitingThreadId !== null) {
      if (line.type === 'event_msg' && kind === 'thread_settings_applied'
        && payload.thread_id === awaitingThreadId) awaitingThreadId = null;
      continue;
    }
    if (line.type === 'event_msg' && (kind === 'task_started' || kind === 'task_complete')
      && typeof payload.turn_id === 'string') {
      if (kind === 'task_started') {
        importedTurnId = payload.turn_id.startsWith('external-import-turn-') ? payload.turn_id : null;
      } else if (payload.turn_id === importedTurnId) {
        importedTurnId = null;
      }
      continue;
    }
    // Desktop copies other agents' turns with import-time timestamps.
    if (importedTurnId !== null) continue;
    if (line.type === 'turn_context') {
      cwd ??= withoutScheme(payload.cwd);
      continue;
    }

    if (line.type === 'event_msg' && kind === 'item_completed' && isRecord(payload.item)) {
      const item = payload.item;
      const id = typeof item.id === 'string' ? item.id : `item-${order}`;
      if (item.type === 'UserMessage') users.item.push({ at, text: textOf(item.content), id });
      else if (item.type === 'AgentMessage') assistants.item.push({ at, text: textOf(item.content), id });
      else if (item.type === 'CommandExecution') {
        const command = Array.isArray(item.command) ? item.command.join(' ') : String(item.command ?? '');
        const failed = typeof item.exit_code === 'number' && item.exit_code !== 0;
        finished.push({
          kind: 'tool', timestampMs: at, toolUseId: id, toolName: 'shell', toolInput: { command, cwd: withoutScheme(item.cwd) },
          toolResponse: item.aggregated_output ?? item.stdout ?? '', failed, error: failed ? String(item.stderr ?? '') : undefined, interrupted: false,
        });
      } else if (item.type === 'FileChange') {
        finished.push({ kind: 'tool', timestampMs: at, toolUseId: id, toolName: 'apply_patch', toolInput: { changes: item.changes }, toolResponse: item.stdout ?? '', failed: item.status === 'failed', interrupted: false });
      } else if (item.type === 'McpToolCall') {
        const failed = item.status === 'failed';
        finished.push({ kind: 'tool', timestampMs: at, toolUseId: id, toolName: `${item.server ?? 'mcp'}__${item.tool ?? 'tool'}`, toolInput: item.arguments ?? {}, toolResponse: item.result, failed, error: failed ? outputText(item.result) : undefined, interrupted: false });
      }
      order++;
      continue;
    }
    if (line.type === 'event_msg' && kind === 'user_message' && typeof payload.message === 'string') {
      users.event.push({ at, text: payload.message, id: `event-${order++}` });
      continue;
    }
    if (line.type === 'event_msg' && kind === 'agent_message' && typeof payload.message === 'string') {
      assistants.event.push({ at, text: payload.message, id: `event-${order++}` });
      continue;
    }

    if (line.type !== 'response_item') continue;
    if (kind === 'message') {
      const body = textOf(payload.content);
      const id = typeof payload.id === 'string' ? payload.id : `record-${order}`;
      if (payload.role === 'user' && !isInjected(body)) users.record.push({ at, text: body, id });
      else if (payload.role === 'assistant') assistants.record.push({ at, text: body, id });
      order++;
    } else if (kind === 'function_call' || kind === 'custom_tool_call') {
      const callId = typeof payload.call_id === 'string' ? payload.call_id : `call-${order}`;
      calls.set(callId, {
        kind: 'tool', timestampMs: at, toolUseId: callId, toolName: String(payload.name ?? 'tool'),
        toolInput: asData(kind === 'function_call' ? payload.arguments : payload.input), failed: false, interrupted: false,
      });
      order++;
    } else if (kind === 'function_call_output' || kind === 'custom_tool_call_output') {
      const call = typeof payload.call_id === 'string' ? calls.get(payload.call_id) : undefined;
      if (call) {
        call.toolResponse = outputText(payload.output);
        if (/^aborted by user/i.test(String(call.toolResponse))) call.interrupted = true;
      }
    }
  }

  // A resumed session can hold turns in more than one shape, so take them all, richest shape first, and drop a turn whose text is already there.
  const pick = (by: Record<'item' | 'event' | 'record', Turn[]>): Turn[] => {
    const seen = new Set<string>();
    const merged: Turn[] = [];
    for (const turn of [...by.item, ...by.event, ...by.record]) {
      const key = turn.text.trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(turn);
    }
    return merged;
  };
  const events: TranscriptEvent[] = [];
  for (const turn of pick(users)) {
    // Named by its text, so a prompt keeps its name however the rest of the file grows.
    const uuid = `${sessionId}:${createHash('sha1').update(turn.text.trim()).digest('hex').slice(0, 12)}`;
    events.push({ kind: 'prompt', timestampMs: turn.at, uuid, text: turn.text });
  }
  for (const turn of pick(assistants)) {
    if (turn.text.trim() && turn.text.trim() !== EXTERNAL_IMPORT) events.push({ kind: 'assistant', timestampMs: turn.at, messageId: turn.id, text: turn.text });
  }
  // A call with no output yet is still running; it is picked up whole by a later import.
  const tools = calls.size > 0 ? [...calls.values()].filter(call => call.toolResponse !== undefined) : finished;
  events.push(...tools);

  let lastTime = Number.NEGATIVE_INFINITY;
  const keyed = events.map((event, index) => {
    if (event.timestampMs !== null) lastTime = event.timestampMs;
    return { event, index, sortTime: event.timestampMs ?? lastTime };
  });
  keyed.sort((a, b) => a.sortTime - b.sortTime || a.index - b.index);
  return { sessionId, transcriptPath, projectDir: cwd, events: keyed.map(item => item.event) };
}

export async function readCodexSession(files: SessionFiles): Promise<ClaudeCodeSession> {
  let text: string;
  if (files.transcriptPath.endsWith('.jsonl.zst')) {
    if (!isZstdSupported()) throw new Error('this runtime cannot decode compressed Codex history (zlib.zstdDecompressSync is missing)');
    const bytes = readFileSync(files.transcriptPath);
    // Some decoders accept a truncated frame; reject it before importing any turns.
    const scan = scanZstdFramesInFile(files.transcriptPath, 0, bytes.length);
    if (scan.tornStart !== null || scan.frames.length === 0) {
      throw new Error('incomplete Zstandard frame in compressed Codex history');
    }
    text = Buffer.concat(scan.frames.map(frame => decompressZstdFrameBytes(bytes, frame))).toString('utf8');
  } else {
    text = readFileSync(files.transcriptPath, 'utf8');
  }
  return parseCodexRollout(text, files.sessionId, files.transcriptPath);
}
