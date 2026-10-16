/**
 * `memindex transcript import`: replays Claude Code transcripts into MemIndex
 * through the path the live hooks take, so the worker writes observations and
 * summaries as if the sessions had been captured as they happened.
 *
 * Each event becomes the hook payload Claude Code would have sent, read by the
 * Claude Code adapter and handed to the hook's own handler: a prompt goes to
 * session init (an HTTP call the worker answers), a tool use and a turn's end
 * go to the durable hook spool the worker drains. Nothing here writes the
 * database.
 *
 * Re-running sends nothing twice. Before a session is replayed, its prompts
 * and tool uses are read back from the worker (GET /api/prompts and
 * GET /api/tool-uses): a prompt already recorded is not sent again, nor is a
 * tool use whose id is already stored. Which turns an import sent, and which of
 * those turns' summaries it requested, is kept in a small ledger beside the
 * hook spool, so an import that stopped part-way still owes the summaries it
 * had not requested, and a turn captured live is never summarized twice.
 *
 * A tool use or summary replayed for a turn whose prompt memory already holds
 * is spooled at that prompt's time, so ingest files it under that prompt and
 * not under whatever prompt is newest.
 */
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { claudeCodeAdapter } from '../../cli/adapters/claude-code.js';
import { recordSessionPrompt, SessionPromptNotRecordedError } from '../../cli/handlers/session-init.js';
import { observationHandler } from '../../cli/handlers/observation.js';
import { summarizeHandler } from '../../cli/handlers/summarize.js';
import type { NormalizedHookInput } from '../../cli/types.js';
import { resolveHookSpoolDirectory } from '../../shared/hook-spool.js';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { resolveDataDir } from '../../shared/paths.js';
import { USER_PROMPT_DEDUPE_WINDOW_MS } from '../../shared/user-prompts.js';
import { resolveRuntimeContext } from '../hooks/runtime-selector.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { isToolSkipped } from '../../shared/is-tool-skipped.js';
import { isRecursiveMemoryTool } from '../../shared/memory-retrieval-tools.js';
import { CLAUDE_CONFIG_DIR } from '../../shared/paths.js';
import { shouldSkipAgentObservation } from '../../shared/should-skip-agent-observation.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { ensureWorkerRunning, workerHttpRequest } from '../../shared/worker-utils.js';
import { isInternalProtocolPayload, stripMemoryTags } from '../../utils/tag-stripping.js';
import { MEDIA_PROMPT_PLACEHOLDER, normalizeStoredPromptText } from '../sqlite/prompt-storage.js';
import { getProjectContext } from '../../utils/project-name.js';
import {
  findClaudeCodeSessions,
  readClaudeCodeSession,
  type ClaudeCodeSession,
  type TranscriptPromptEvent,
  type TranscriptToolEvent,
} from './claude-code-transcript.js';

export const CLAUDE_CODE_PLATFORM = 'claude-code';

export interface TranscriptImportOptions {
  sinceMs: number | null;
  untilMs: number | null;
  /** One project folder, or the projects folder itself. */
  projectDir: string;
  dryRun: boolean;
}

export interface RecordedPrompt {
  text: string;
  /** When the worker saved it; ingest files a spooled event under the newest prompt saved at or before the spool time. */
  createdAtEpochMs: number;
}

/** What the worker already holds for a session. */
export interface RecordedSession {
  /** Oldest first. */
  prompts: RecordedPrompt[];
  toolUseIds: Set<string>;
  /** The session has stored observations. */
  hasObservations: boolean;
}

/** What earlier imports did for a session, by transcript prompt line id. */
export interface ImportLedger {
  /** Turns whose prompt an import sent (written before the send). */
  prompts: string[];
  /** Turns whose summary an import requested. */
  summaries: string[];
}

export interface TranscriptImportDeps {
  /** Records the prompt (session init). Throws SessionPromptNotRecordedError when the worker did not. */
  sendPrompt(input: NormalizedHookInput): Promise<void>;
  sendToolUse(input: NormalizedHookInput): Promise<void>;
  sendSummary(input: NormalizedHookInput): Promise<void>;
  /** Null when the worker cannot be asked. */
  readRecorded(sessionId: string): Promise<RecordedSession | null>;
  readLedger(sessionId: string): ImportLedger;
  saveLedger(sessionId: string, ledger: ImportLedger): void;
  /** Hooks configured for the hosted server: this import reads back only from the local worker. */
  usesServerRuntime(): boolean;
  now(): number;
  /** Spool entries of this session the worker has not taken yet. */
  pendingSpoolFor(sessionId: string): number;
  /** Work the worker has not finished yet: its queue plus the spool. Null when unknown. */
  backlog(): Promise<number | null>;
  /** Only for a real run: start the worker if it is not running. */
  ensureWorker(): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
  /** Same project key the hooks and the worker derive from a directory. */
  projectOf(dir: string): string;
  shouldTrack(dir: string): boolean;
  /** The worker would drop this tool use before storing it (settings, memory tools, subagents). */
  isDropped(event: TranscriptToolEvent): boolean;
}

export interface TranscriptImportResult {
  sessionsScanned: number;
  sessionsWithWork: number;
  sessionsExcluded: number;
  prompts: number;
  toolUses: number;
  summaries: number;
  alreadyRecorded: number;
  /** Prompts added after later turns memory already held: numbered after them, not before. */
  outOfOrder: number;
  /** Set when the import stopped early; a re-run picks up where it stopped. */
  error?: string;
}

/** Wait for the worker once its backlog passes this, so a long import never floods it. */
export const BACKLOG_HIGH_WATER = 40;
const BACKLOG_POLL_MS = 3_000;
/** Give up when the backlog has not moved for this long; a re-run resumes. */
const BACKLOG_STALL_MS = 15 * 60_000;
const PROMPT_RETRIES = 5;
const PROMPT_RETRY_BASE_MS = 2_000;
const READ_TIMEOUT_MS = 15_000;
const PREVIEW_CHARS = 100;

export function parseTranscriptImportArgs(args: string[]): TranscriptImportOptions | string {
  let sinceMs: number | null = null;
  let untilMs: number | null = null;
  let projectDir = join(CLAUDE_CONFIG_DIR, 'projects');
  let dryRun = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const value = (): string | null => {
      const next = args[index + 1];
      if (next === undefined || next.startsWith('--')) return null;
      index++;
      return next;
    };
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--since' || arg === '--until') {
      const raw = value();
      const parsed = raw === null ? Number.NaN : Date.parse(raw);
      if (!Number.isFinite(parsed)) return `${arg} needs a date and time, for example 2026-10-14T10:54:00Z`;
      if (arg === '--since') sinceMs = parsed;
      else untilMs = parsed;
    } else if (arg === '--project-dir') {
      const raw = value();
      if (raw === null) return '--project-dir needs a folder';
      projectDir = raw;
    } else {
      return `Unknown option: ${arg}`;
    }
  }
  if (sinceMs !== null && untilMs !== null && sinceMs > untilMs) return '--since is after --until';
  return { sinceMs, untilMs, projectDir, dryRun };
}

export const TRANSCRIPT_IMPORT_USAGE =
  'Usage: memindex transcript import [--since <ISO time>] [--until <ISO time>] [--project-dir <folder>] [--dry-run]';

function inWindow(timestampMs: number | null, options: TranscriptImportOptions): boolean {
  if (options.sinceMs === null && options.untilMs === null) return true;
  if (timestampMs === null) return false;
  if (options.sinceMs !== null && timestampMs < options.sinceMs) return false;
  if (options.untilMs !== null && timestampMs > options.untilMs) return false;
  return true;
}

/** A prompt as the worker stores it (tags stripped, trimmed, capped), so the two compare equal. */
export function promptKey(text: string): string {
  return normalizeStoredPromptText(stripMemoryTags(text.trim() ? text : MEDIA_PROMPT_PLACEHOLDER));
}

function preview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1)}…` : flat;
}

export function isoOf(timestampMs: number | null): string {
  return timestampMs === null ? '(no time)' : new Date(timestampMs).toISOString();
}

/**
 * Pairs each transcript turn with the stored prompt it produced, so a prompt
 * typed twice is only skipped as often as it was stored.
 *
 * Turns an import sent pair first, newest stored rows to latest turns (imports
 * save after live capture), so an earlier same-text turn outside the window
 * cannot take the row an imported turn produced. A row captured live was saved
 * moments after its prompt was typed, so the rest pair by time: the closest
 * same-text row and turn first, falling back to order when a time is missing.
 */
export function matchRecordedPrompts(
  prompts: Array<{ uuid: string; text: string; timestampMs: number | null }>,
  recorded: RecordedPrompt[],
  imported: Set<string>,
): Map<string, RecordedPrompt> {
  const keys = recorded.map(prompt => promptKey(prompt.text));
  const claimed = new Set<number>();
  const matched = new Map<string, RecordedPrompt>();
  for (const prompt of [...prompts].reverse()) {
    if (!imported.has(prompt.uuid)) continue;
    const key = promptKey(prompt.text);
    for (let index = recorded.length - 1; index >= 0; index--) {
      if (claimed.has(index) || keys[index] !== key) continue;
      claimed.add(index);
      matched.set(prompt.uuid, recorded[index]);
      break;
    }
  }
  const pairs: Array<{ turn: number; row: number; distance: number }> = [];
  prompts.forEach((prompt, turn) => {
    if (imported.has(prompt.uuid)) return;
    const key = promptKey(prompt.text);
    recorded.forEach((row, index) => {
      if (claimed.has(index) || keys[index] !== key) return;
      const distance = prompt.timestampMs === null ? Number.POSITIVE_INFINITY : Math.abs(row.createdAtEpochMs - prompt.timestampMs);
      pairs.push({ turn, row: index, distance });
    });
  });
  pairs.sort((a, b) => a.distance - b.distance || a.turn - b.turn || a.row - b.row);
  const pairedTurns = new Set<number>();
  for (const pair of pairs) {
    if (pairedTurns.has(pair.turn) || claimed.has(pair.row)) continue;
    pairedTurns.add(pair.turn);
    claimed.add(pair.row);
    matched.set(prompts[pair.turn].uuid, recorded[pair.row]);
  }
  return matched;
}

/** The hook payload Claude Code sends, read by the Claude Code adapter, as hookCommand does. */
function hookInput(raw: Record<string, unknown>): NormalizedHookInput {
  const input = claudeCodeAdapter.normalizeInput(raw);
  input.platform = CLAUDE_CODE_PLATFORM;
  return input;
}

function toolHookPayload(sessionId: string, cwd: string, event: TranscriptToolEvent): Record<string, unknown> {
  return {
    session_id: sessionId,
    cwd,
    hook_event_name: event.failed ? 'PostToolUseFailure' : 'PostToolUse',
    tool_name: event.toolName,
    tool_input: event.toolInput,
    tool_use_id: event.toolUseId,
    ...(event.failed ? { error: event.error ?? '', is_interrupt: event.interrupted } : { tool_response: event.toolResponse }),
    ...(event.agentId ? { agent_id: event.agentId } : {}),
    ...(event.agentType ? { agent_type: event.agentType } : {}),
  };
}

/**
 * Claude Code gives every hook CLAUDE_PROJECT_DIR, the folder the session was
 * started in, and the adapter keys the project on it. A replay sets it to the
 * session's own folder for the length of the session, so the project comes out
 * the same as it did live — and never from the shell the import runs in.
 */
async function withProjectDir<T>(projectDir: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env.CLAUDE_PROJECT_DIR;
  process.env.CLAUDE_PROJECT_DIR = projectDir;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = previous;
  }
}

async function waitForBacklog(deps: TranscriptImportDeps): Promise<void> {
  let backlog = await deps.backlog();
  if (backlog === null || backlog <= BACKLOG_HIGH_WATER) return;
  let lastChangeAt = Date.now();
  let lastBacklog = backlog;
  let lastReportAt = 0;
  while (backlog !== null && backlog > BACKLOG_HIGH_WATER) {
    if (Date.now() - lastReportAt >= 30_000) {
      deps.log(`  waiting for the worker to catch up (${backlog} items queued)`);
      lastReportAt = Date.now();
    }
    await deps.sleep(BACKLOG_POLL_MS);
    backlog = await deps.backlog();
    if (backlog !== lastBacklog) {
      lastBacklog = backlog ?? lastBacklog;
      lastChangeAt = Date.now();
    } else if (Date.now() - lastChangeAt > BACKLOG_STALL_MS) {
      throw new Error(`the worker has not taken any queued work for ${Math.round(BACKLOG_STALL_MS / 60_000)} minutes (${backlog} items queued)`);
    }
  }
}

/** Asks the worker for its backlog before a prompt and every PACE_EVERY other sends, across the whole run. */
const PACE_EVERY = 20;

interface Pacer {
  check(always?: boolean): Promise<void>;
}

function createPacer(deps: TranscriptImportDeps): Pacer {
  let sinceCheck = 0;
  return {
    async check(always = false) {
      sinceCheck++;
      if (!always && sinceCheck < PACE_EVERY) return;
      sinceCheck = 0;
      await waitForBacklog(deps);
    },
  };
}

const SPOOL_POLL_MS = 500;

/**
 * Waits until the worker has taken every spool entry of this session. Ingest
 * files a spooled tool use or turn end under the newest prompt saved at its
 * spool time, so a turn's entries are taken before the next prompt is saved
 * and none of them can land on the turn after.
 */
async function waitForSessionSpool(deps: TranscriptImportDeps, sessionId: string): Promise<void> {
  let pending = deps.pendingSpoolFor(sessionId);
  let lastChangeAt = deps.now();
  let lastPending = pending;
  let reported = false;
  while (pending > 0) {
    if (!reported && deps.now() - lastChangeAt >= 10_000) {
      deps.log(`  waiting for the worker to take ${pending} queued events of this session`);
      reported = true;
    }
    await deps.sleep(SPOOL_POLL_MS);
    pending = deps.pendingSpoolFor(sessionId);
    if (pending !== lastPending) {
      lastPending = pending;
      lastChangeAt = deps.now();
    } else if (deps.now() - lastChangeAt > BACKLOG_STALL_MS) {
      throw new Error(`the worker has not taken this session's queued events for ${Math.round(BACKLOG_STALL_MS / 60_000)} minutes (${pending} waiting)`);
    }
  }
}

/**
 * A prompt the worker skips on purpose and never stores: an all-private
 * prompt, or a host protocol payload. The checks are the ones session init
 * makes, so an import that sent it once treats it as done.
 */
export function isPromptSkippedByWorker(text: string): boolean {
  return isInternalProtocolPayload(text) || (text.trim() !== '' && stripMemoryTags(text).trim() === '');
}

async function sendPromptWithRetry(deps: TranscriptImportDeps, input: NormalizedHookInput): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await deps.sendPrompt(input);
      return;
    } catch (error) {
      if (!(error instanceof SessionPromptNotRecordedError) || attempt >= PROMPT_RETRIES) throw error;
      await deps.sleep(PROMPT_RETRY_BASE_MS * attempt);
    }
  }
}

interface SessionCounts {
  prompts: number;
  toolUses: number;
  summaries: number;
  alreadyRecorded: number;
  outOfOrder: number;
}

interface Turn {
  uuid: string;
  /** A summary is owed for this turn: an import recorded its prompt and has not yet requested one. */
  summaryOwed: boolean;
  /** Its prompt memory already held, and what follows it: where its events are filed. */
  anchor: { atEpochMs: number; beforeEpochMs: number } | null;
  /** Events filed under the anchor so far, to keep their order. */
  anchored: number;
  /** Its prompt was captured live (not by an import). */
  capturedLive: boolean;
  /** An earlier import sent its prompt and the worker skipped it on purpose. */
  skippedByWorker?: boolean;
  last: { messageId: string; text: string[]; timestampMs: number | null } | null;
}

/**
 * Ingest drops a prompt identical to one saved under ten seconds earlier as a
 * retry. Live, two such turns were seconds or minutes apart; a replay sends
 * them back to back, so it waits out the window.
 */
const SAME_PROMPT_GAP_MS = USER_PROMPT_DEDUPE_WINDOW_MS + 1_000;

async function replaySession(
  session: ClaudeCodeSession,
  projectDir: string,
  recorded: RecordedSession,
  ledger: ImportLedger,
  options: TranscriptImportOptions,
  deps: TranscriptImportDeps,
  pace: Pacer,
): Promise<SessionCounts> {
  const counts: SessionCounts = { prompts: 0, toolUses: 0, summaries: 0, alreadyRecorded: 0, outOfOrder: 0 };
  const importedPrompts = new Set(ledger.prompts);
  const requestedSummaries = new Set(ledger.summaries);
  const storedFor = matchRecordedPrompts(
    session.events.filter((event): event is TranscriptPromptEvent => event.kind === 'prompt'),
    recorded.prompts,
    importedPrompts,
  );
  // Where the turns memory captured live sit in the transcript: a missing turn
  // before one of them can only be appended after it.
  const laterLiveTurns = session.events.flatMap((event, index) =>
    event.kind === 'prompt' && storedFor.has(event.uuid) && !importedPrompts.has(event.uuid) ? [index] : []);
  // A session stored before tool uses were indexed has observations and no
  // tool-use rows: its live turns' tool uses were captured but cannot be told
  // apart, so those turns are left alone rather than observed a second time.
  const legacyCapture = recorded.hasObservations && recorded.prompts.length > 0 && recorded.toolUseIds.size === 0;
  const sessionId = session.sessionId;
  // When each prompt text was last saved, from memory and from this run.
  const lastSentAt = new Map<string, number>();
  for (const prompt of recorded.prompts) {
    const key = promptKey(prompt.text);
    lastSentAt.set(key, Math.max(lastSentAt.get(key) ?? Number.NEGATIVE_INFINITY, prompt.createdAtEpochMs));
  }
  let turn: Turn | null = null;
  // Events this run spooled since the last prompt it sent.
  let spooledSincePrompt = 0;

  const save = (): void => {
    if (options.dryRun) return;
    ledger.prompts = [...importedPrompts];
    ledger.summaries = [...requestedSummaries];
    deps.saveLedger(sessionId, ledger);
  };

  /** The spool time for the next event of the current turn, or undefined for now. */
  const spoolAt = (): number | undefined => {
    const anchor = turn?.anchor;
    if (!anchor) return undefined;
    const at = anchor.atEpochMs + 1 + turn!.anchored;
    if (at >= anchor.beforeEpochMs) return Math.max(anchor.atEpochMs, anchor.beforeEpochMs - 1);
    turn!.anchored++;
    return at;
  };

  const endTurn = async (): Promise<void> => {
    if (!turn?.summaryOwed || !turn.last || !inWindow(turn.last.timestampMs, options)) return;
    const message = turn.last.text.join('\n');
    if (options.dryRun) {
      deps.log(`  summary  ${isoOf(turn.last.timestampMs)}  ${preview(message)}`);
    } else {
      const input = hookInput({
        session_id: sessionId,
        cwd: projectDir,
        hook_event_name: 'Stop',
        last_assistant_message: message,
      });
      // The Claude Code adapter reads the message from the transcript, which
      // only knows the session's last turn; a replay hands each turn its own.
      input.lastAssistantMessage = message;
      input.spoolAtEpochMs = spoolAt();
      // Two turns can end on the same words; the turn id keeps their spool entries apart.
      input.turnId = turn.uuid;
      await pace.check();
      await deps.sendSummary(input);
      spooledSincePrompt++;
      requestedSummaries.add(turn.uuid);
      save();
    }
    counts.summaries++;
  };

  for (let eventIndex = 0; eventIndex < session.events.length; eventIndex++) {
    const event = session.events[eventIndex];
    if (event.kind === 'prompt') {
      await endTurn();
      const key = promptKey(event.text);
      const stored = storedFor.get(event.uuid) ?? null;
      const importedBefore = importedPrompts.has(event.uuid);
      const later = stored ? recorded.prompts.find(prompt => prompt.createdAtEpochMs > stored.createdAtEpochMs) : undefined;
      turn = {
        uuid: event.uuid,
        summaryOwed: importedBefore && !requestedSummaries.has(event.uuid),
        // Anchored even when it is the newest stored prompt: a prompt this run
        // sends is saved after it, and must not collect this turn's events.
        anchor: stored ? { atEpochMs: stored.createdAtEpochMs, beforeEpochMs: later?.createdAtEpochMs ?? Number.POSITIVE_INFINITY } : null,
        anchored: 0,
        capturedLive: stored !== null && !importedBefore,
        last: null,
      };
      if (stored) {
        if (inWindow(event.timestampMs, options)) counts.alreadyRecorded++;
        continue;
      }
      if (importedBefore && isPromptSkippedByWorker(event.text)) {
        // Sent by an earlier import and skipped by the worker on purpose, as it
        // would be again; nothing of its turn is sent.
        turn.skippedByWorker = true;
        turn.summaryOwed = false;
        if (inWindow(event.timestampMs, options)) counts.alreadyRecorded++;
        continue;
      }
      // Not in memory: either never sent, or an import stopped before the worker recorded it.
      turn.summaryOwed = false;
      if (!inWindow(event.timestampMs, options)) continue;
      if (options.dryRun) {
        deps.log(`  prompt   ${isoOf(event.timestampMs)}  ${preview(event.text) || MEDIA_PROMPT_PLACEHOLDER}`);
      } else {
        await pace.check(true);
        const wait = (lastSentAt.get(key) ?? Number.NEGATIVE_INFINITY) + SAME_PROMPT_GAP_MS - deps.now();
        if (wait > 0) await deps.sleep(wait);
        if (spooledSincePrompt > 0) await waitForSessionSpool(deps, sessionId);
        spooledSincePrompt = 0;
        importedPrompts.add(event.uuid);
        save();
        await sendPromptWithRetry(deps, hookInput({
          session_id: sessionId,
          cwd: projectDir,
          hook_event_name: 'UserPromptSubmit',
          prompt: event.text,
          transcript_path: session.transcriptPath,
        }));
        lastSentAt.set(key, deps.now());
      }
      if (isPromptSkippedByWorker(event.text)) {
        // An all-private prompt is stored nowhere, and neither is anything said
        // or run under it: its tool uses and reply are not sent.
        turn.skippedByWorker = true;
        counts.prompts++;
        continue;
      }
      if (laterLiveTurns.some(index => index > eventIndex)) {
        counts.outOfOrder++;
        deps.log(`  note: the prompt at ${isoOf(event.timestampMs)} is added after later turns memory already holds, so it is numbered after them`);
      }
      turn.summaryOwed = !requestedSummaries.has(event.uuid);
      counts.prompts++;
      continue;
    }

    if (event.kind === 'assistant') {
      if (!turn) continue;
      if (turn.last && turn.last.messageId === event.messageId) turn.last.text.push(event.text);
      else turn.last = { messageId: event.messageId, text: [event.text], timestampMs: event.timestampMs };
      if (event.timestampMs !== null) turn.last.timestampMs = event.timestampMs;
      continue;
    }

    if (!inWindow(event.timestampMs, options)) continue;
    if (turn?.skippedByWorker) continue;
    if (recorded.toolUseIds.has(event.toolUseId) || (legacyCapture && (!turn || turn.capturedLive))) {
      counts.alreadyRecorded++;
      continue;
    }
    if (deps.isDropped(event)) continue;
    if (options.dryRun) {
      const agent = event.agentId ? `  (subagent ${event.agentType ?? event.agentId})` : '';
      deps.log(`  tool use ${isoOf(event.timestampMs)}  ${event.toolName}  ${event.toolUseId}${event.failed ? '  failed' : ''}${agent}`);
    } else {
      const input = hookInput(toolHookPayload(sessionId, projectDir, event));
      input.spoolAtEpochMs = spoolAt();
      await deps.sendToolUse(input);
      spooledSincePrompt++;
      recorded.toolUseIds.add(event.toolUseId);
      await pace.check();
    }
    counts.toolUses++;
  }
  await endTurn();
  return counts;
}

export async function runTranscriptImport(
  options: TranscriptImportOptions,
  deps: TranscriptImportDeps = defaultTranscriptImportDeps(),
): Promise<TranscriptImportResult> {
  const result: TranscriptImportResult = {
    sessionsScanned: 0,
    sessionsWithWork: 0,
    sessionsExcluded: 0,
    prompts: 0,
    toolUses: 0,
    summaries: 0,
    alreadyRecorded: 0,
    outOfOrder: 0,
  };

  if (!existsSync(options.projectDir)) {
    result.error = `no transcripts folder at ${options.projectDir}`;
    return result;
  }

  if (!options.dryRun && deps.usesServerRuntime()) {
    result.error = 'the hooks send to the hosted server, and an import can only check what the local worker already holds; switch the runtime to worker first';
    return result;
  }

  if (!options.dryRun && !(await deps.ensureWorker())) {
    result.error = 'the MemIndex worker is not running and could not be started';
    return result;
  }

  // A session last written before --since holds nothing in the window.
  const sessions = findClaudeCodeSessions(options.projectDir)
    .filter(files => options.sinceMs === null || files.lastModifiedMs >= options.sinceMs);
  let warnedUnreadable = false;
  const pace = createPacer(deps);

  for (const files of sessions) {
    result.sessionsScanned++;
    let session: ClaudeCodeSession;
    try {
      session = await readClaudeCodeSession(files, timestampMs => inWindow(timestampMs, options));
    } catch (error) {
      deps.log(`Skipped ${files.transcriptPath}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!session.events.some(event => inWindow(event.timestampMs, options))) continue;
    const projectDir = session.projectDir;
    if (!projectDir || !deps.shouldTrack(projectDir)) {
      result.sessionsExcluded++;
      continue;
    }

    const recorded = await deps.readRecorded(session.sessionId);
    if (recorded === null) {
      if (!options.dryRun) {
        result.error = `could not read what the worker already holds for session ${session.sessionId}; stopped so nothing is sent twice`;
        break;
      }
      if (!warnedUnreadable) {
        deps.log('The worker is not answering, so this preview cannot leave out what it already holds.');
        warnedUnreadable = true;
      }
    }

    const project = deps.projectOf(projectDir);
    if (options.dryRun) deps.log(`Session ${session.sessionId}  project ${project}  (${projectDir})`);

    let counts: SessionCounts;
    try {
      counts = await withProjectDir(projectDir, () =>
        replaySession(session, projectDir, recorded ?? { prompts: [], toolUseIds: new Set(), hasObservations: false },
          deps.readLedger(session.sessionId), options, deps, pace));
    } catch (error) {
      result.error = `session ${session.sessionId}: ${error instanceof Error ? error.message : String(error)}`;
      break;
    }

    result.prompts += counts.prompts;
    result.toolUses += counts.toolUses;
    result.summaries += counts.summaries;
    result.alreadyRecorded += counts.alreadyRecorded;
    result.outOfOrder += counts.outOfOrder;
    if (counts.prompts + counts.toolUses + counts.summaries > 0) {
      result.sessionsWithWork++;
      if (!options.dryRun) {
        deps.log(`Session ${session.sessionId} (${project}): ${counts.prompts} prompts, ${counts.toolUses} tool uses, ${counts.summaries} summaries sent`);
      }
    }
  }

  return result;
}

export function formatTranscriptImportResult(result: TranscriptImportResult, dryRun: boolean): string {
  const verb = dryRun ? 'Would send' : 'Sent';
  return [
    `${verb} ${result.prompts} prompts, ${result.toolUses} tool uses and ${result.summaries} summaries from ${result.sessionsWithWork} sessions`,
    `(${result.sessionsScanned} sessions read, ${result.alreadyRecorded} events already in MemIndex, ${result.sessionsExcluded} sessions in excluded folders`
      + `${result.outOfOrder > 0 ? `, ${result.outOfOrder} prompts numbered after later turns memory already held` : ''}).`,
  ].join(' ');
}

async function readJson(path: string): Promise<unknown> {
  const response = await workerHttpRequest(path, { timeoutMs: READ_TIMEOUT_MS });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json();
}

async function readRecordedFromWorker(sessionId: string): Promise<RecordedSession | null> {
  const session = encodeURIComponent(sessionId);
  try {
    const prompts: RecordedPrompt[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = await readJson(`/api/prompts?contentSessionId=${session}&limit=100&offset=${offset}`) as {
        items?: Array<{ prompt_text?: unknown; created_at_epoch?: unknown }>;
        hasMore?: boolean;
      };
      for (const item of page.items ?? []) {
        if (typeof item.prompt_text === 'string' && typeof item.created_at_epoch === 'number') {
          prompts.push({ text: item.prompt_text, createdAtEpochMs: item.created_at_epoch });
        }
      }
      if (!page.hasMore) break;
    }
    prompts.sort((a, b) => a.createdAtEpochMs - b.createdAtEpochMs);
    const toolUseIds = new Set<string>();
    for (let offset = 0; ; offset += 500) {
      const page = await readJson(`/api/tool-uses?session=${session}&limit=500&offset=${offset}&orderBy=date_asc`) as {
        toolUses?: Array<{ tool_use_id?: unknown }>;
      };
      const rows = page.toolUses ?? [];
      for (const row of rows) if (typeof row.tool_use_id === 'string') toolUseIds.add(row.tool_use_id);
      if (rows.length < 500) break;
    }
    const observations = await readJson(`/api/observations?contentSessionId=${session}&limit=1`) as { items?: unknown[] };
    return { prompts, toolUseIds, hasObservations: (observations.items?.length ?? 0) > 0 };
  } catch {
    return null;
  }
}

function ledgerPath(sessionId: string): string {
  return join(resolveDataDir(), 'state', 'transcript-import', `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

function readLedgerFile(sessionId: string): ImportLedger {
  try {
    const parsed = JSON.parse(readFileSync(ledgerPath(sessionId), 'utf8')) as Partial<ImportLedger>;
    const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    return { prompts: strings(parsed.prompts), summaries: strings(parsed.summaries) };
  } catch {
    return { prompts: [], summaries: [] };
  }
}

/** Read-only count of this session's spool files (never quarantines or moves anything). */
function pendingSpoolEntries(sessionId: string): number {
  const directory = resolveHookSpoolDirectory();
  let count = 0;
  for (const name of (() => { try { return readdirSync(directory); } catch { return []; } })()) {
    if (!name.endsWith('.json')) continue;
    try {
      const entry = JSON.parse(readFileSync(join(directory, name), 'utf8')) as { payload?: { contentSessionId?: unknown } };
      if (entry.payload?.contentSessionId === sessionId) count++;
    } catch {
      // Taken by the worker between the listing and the read, or half-written.
    }
  }
  return count;
}

function spoolBacklog(): number {
  try {
    return readdirSync(resolveHookSpoolDirectory()).filter(name => name.endsWith('.json')).length;
  } catch {
    return 0;
  }
}

async function workerBacklog(): Promise<number | null> {
  try {
    const status = await readJson('/api/processing-status') as { queueDepth?: unknown };
    const queueDepth = typeof status.queueDepth === 'number' ? status.queueDepth : 0;
    return queueDepth + spoolBacklog();
  } catch {
    return null;
  }
}

/** The live hook path. `log` is where progress goes: the terminal, for the CLI. */
export function defaultTranscriptImportDeps(log: (line: string) => void = () => {}): TranscriptImportDeps {
  return {
    async sendPrompt(input) {
      await recordSessionPrompt(input);
    },
    async sendToolUse(input) {
      await observationHandler.execute(input);
    },
    async sendSummary(input) {
      await summarizeHandler.execute(input);
    },
    readRecorded: readRecordedFromWorker,
    readLedger: readLedgerFile,
    pendingSpoolFor: pendingSpoolEntries,
    saveLedger: (sessionId, ledger) => writeJsonFileAtomic(ledgerPath(sessionId), ledger),
    usesServerRuntime: () => resolveRuntimeContext().runtime === 'server',
    now: () => Date.now(),
    backlog: workerBacklog,
    ensureWorker: () => ensureWorkerRunning(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    log,
    projectOf: dir => getProjectContext(dir).primary,
    shouldTrack: shouldTrackProject,
    isDropped(event) {
      const settings = loadFromFileOnce();
      return isRecursiveMemoryTool(event.toolName)
        || isToolSkipped(event.toolName, settings.MEMINDEX_SKIP_TOOLS)
        || shouldSkipAgentObservation(event.agentId, event.agentType, settings).skip;
    },
  };
}
