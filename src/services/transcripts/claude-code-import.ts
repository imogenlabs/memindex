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
import { getProjectWriteContextAsync } from '../../utils/project-name.js';
import { CLAUDE_CODE_SOURCE, type ChatSource } from './chats/sources.js';
import {
  type ClaudeCodeSession,
  type TranscriptPromptEvent,
  type TranscriptToolEvent,
} from './claude-code-transcript.js';

export const CLAUDE_CODE_PLATFORM = 'claude-code';

export interface TranscriptImportOptions {
  sinceMs: number | null;
  untilMs: number | null;
  projectDir: string;
  dryRun: boolean;
}

export interface RecordedPrompt {
  text: string;
  createdAtEpochMs: number;
}

export interface RecordedSession {
  prompts: RecordedPrompt[];
  toolUseIds: Set<string>;
  hasObservations: boolean;
}

export interface ImportLedger {
  prompts: string[];
  summaries: string[];
}

export interface TranscriptImportDeps {
  sendPrompt(input: NormalizedHookInput): Promise<void>;
  sendToolUse(input: NormalizedHookInput): Promise<void>;
  sendSummary(input: NormalizedHookInput): Promise<void>;
  readRecorded(sessionId: string): Promise<RecordedSession | null>;
  readLedger(sessionId: string): ImportLedger;
  saveLedger(sessionId: string, ledger: ImportLedger): void;
  usesServerRuntime(): boolean;
  now(): number;
  pendingSpoolFor(sessionId: string): number;
  backlog(): Promise<number | null>;
  ensureWorker(): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
  projectOf(dir: string): string | Promise<string>;
  shouldTrack(dir: string): boolean;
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
  outOfOrder: number;
  toolChars: number;
  summaryChars: number;
  /** Chats whose working folder the file does not record, so they cannot be filed under a project. */
  sessionsWithoutFolder: number;
  error?: string;
}

export const BACKLOG_HIGH_WATER = 40;
const BACKLOG_POLL_MS = 3_000;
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

function hookInput(raw: Record<string, unknown>, platform: string): NormalizedHookInput {
  const input = claudeCodeAdapter.normalizeInput(raw);
  input.platform = platform;
  return input;
}

const TOOL_FIELD_CAP = 16_000;

function toolChars(event: TranscriptToolEvent): number {
  const size = (value: unknown): number => Math.min(TOOL_FIELD_CAP, (typeof value === 'string' ? value : JSON.stringify(value ?? '')).length);
  return size(event.toolInput) + size(event.failed ? event.error : event.toolResponse);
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
  /** How much text the note writer is asked to read for tool uses and for summaries; the cost estimate starts here. */
  toolChars: number;
  summaryChars: number;
}

interface Turn {
  uuid: string;
  summaryOwed: boolean;
  anchor: { atEpochMs: number; beforeEpochMs: number } | null;
  anchored: number;
  capturedLive: boolean;
  skippedByWorker?: boolean;
  last: { messageId: string; text: string[]; timestampMs: number | null } | null;
}

const SAME_PROMPT_GAP_MS = USER_PROMPT_DEDUPE_WINDOW_MS + 1_000;

async function replaySession(
  session: ClaudeCodeSession,
  projectDir: string,
  recorded: RecordedSession,
  ledger: ImportLedger,
  options: TranscriptImportOptions,
  deps: TranscriptImportDeps,
  pace: Pacer,
  platform: string,
): Promise<SessionCounts> {
  const counts: SessionCounts = { prompts: 0, toolUses: 0, summaries: 0, alreadyRecorded: 0, outOfOrder: 0, toolChars: 0, summaryChars: 0 };
  const importedPrompts = new Set(ledger.prompts);
  const requestedSummaries = new Set(ledger.summaries);
  const storedFor = matchRecordedPrompts(
    session.events.filter((event): event is TranscriptPromptEvent => event.kind === 'prompt'),
    recorded.prompts,
    importedPrompts,
  );
  const laterLiveTurns = session.events.flatMap((event, index) =>
    event.kind === 'prompt' && storedFor.has(event.uuid) && !importedPrompts.has(event.uuid) ? [index] : []);
  const legacyCapture = recorded.hasObservations && recorded.prompts.length > 0 && recorded.toolUseIds.size === 0;
  const sessionId = session.sessionId;
  const lastSentAt = new Map<string, number>();
  for (const prompt of recorded.prompts) {
    const key = promptKey(prompt.text);
    lastSentAt.set(key, Math.max(lastSentAt.get(key) ?? Number.NEGATIVE_INFINITY, prompt.createdAtEpochMs));
  }
  let turn: Turn | null = null;
  let spooledSincePrompt = 0;

  const save = (): void => {
    if (options.dryRun) return;
    ledger.prompts = [...importedPrompts];
    ledger.summaries = [...requestedSummaries];
    deps.saveLedger(sessionId, ledger);
  };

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
      }, platform);
      input.lastAssistantMessage = message;
      input.spoolAtEpochMs = spoolAt();
      input.turnId = turn.uuid;
      await pace.check();
      await deps.sendSummary(input);
      spooledSincePrompt++;
      requestedSummaries.add(turn.uuid);
      save();
    }
    counts.summaries++;
    counts.summaryChars += message.length;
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
        turn.skippedByWorker = true;
        turn.summaryOwed = false;
        if (inWindow(event.timestampMs, options)) counts.alreadyRecorded++;
        continue;
      }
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
        }, platform));
        lastSentAt.set(key, deps.now());
      }
      if (isPromptSkippedByWorker(event.text)) {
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
      const input = hookInput(toolHookPayload(sessionId, projectDir, event), platform);
      input.spoolAtEpochMs = spoolAt();
      await deps.sendToolUse(input);
      spooledSincePrompt++;
      recorded.toolUseIds.add(event.toolUseId);
      await pace.check();
    }
    counts.toolUses++;
    counts.toolChars += toolChars(event);
  }
  await endTurn();
  return counts;
}

export async function runTranscriptImport(
  options: TranscriptImportOptions,
  deps: TranscriptImportDeps = defaultTranscriptImportDeps(),
  source: ChatSource = CLAUDE_CODE_SOURCE,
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
    toolChars: 0,
    summaryChars: 0,
    sessionsWithoutFolder: 0,
  };

  if (!existsSync(options.projectDir)) {
    result.error = `no ${source === CLAUDE_CODE_SOURCE ? 'transcripts' : `${source.label} chats`} folder at ${options.projectDir}`;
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

  const sessions = source.find(options.projectDir)
    .filter(files => options.sinceMs === null || files.lastModifiedMs >= options.sinceMs);
  let warnedUnreadable = false;
  const pace = createPacer(deps);

  for (const files of sessions) {
    result.sessionsScanned++;
    let session: ClaudeCodeSession;
    try {
      session = await source.read(files, timestampMs => inWindow(timestampMs, options));
    } catch (error) {
      deps.log(`Skipped ${files.transcriptPath}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!session.events.some(event => inWindow(event.timestampMs, options))) continue;
    const projectDir = session.projectDir;
    if (!projectDir) {
      result.sessionsWithoutFolder++;
      continue;
    }
    if (!deps.shouldTrack(projectDir)) {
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

    const project = await deps.projectOf(projectDir);
    if (options.dryRun) deps.log(`Session ${session.sessionId}  project ${project}  (${projectDir})`);

    let counts: SessionCounts;
    try {
      counts = await withProjectDir(projectDir, () =>
        replaySession(session, projectDir, recorded ?? { prompts: [], toolUseIds: new Set(), hasObservations: false },
          deps.readLedger(session.sessionId), options, deps, pace, source.platform));
    } catch (error) {
      result.error = `session ${session.sessionId}: ${error instanceof Error ? error.message : String(error)}`;
      break;
    }

    result.prompts += counts.prompts;
    result.toolUses += counts.toolUses;
    result.summaries += counts.summaries;
    result.alreadyRecorded += counts.alreadyRecorded;
    result.outOfOrder += counts.outOfOrder;
    result.toolChars += counts.toolChars;
    result.summaryChars += counts.summaryChars;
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

function pendingSpoolEntries(sessionId: string): number {
  const directory = resolveHookSpoolDirectory();
  let count = 0;
  for (const name of (() => { try { return readdirSync(directory); } catch { return []; } })()) {
    if (!name.endsWith('.json')) continue;
    try {
      const entry = JSON.parse(readFileSync(join(directory, name), 'utf8')) as { payload?: { contentSessionId?: unknown } };
      if (entry.payload?.contentSessionId === sessionId) count++;
    } catch {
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
    projectOf: async dir => (await getProjectWriteContextAsync(dir)).primary,
    shouldTrack: shouldTrackProject,
    isDropped(event) {
      const settings = loadFromFileOnce();
      return isRecursiveMemoryTool(event.toolName)
        || isToolSkipped(event.toolName, settings.MEMINDEX_SKIP_TOOLS)
        || shouldSkipAgentObservation(event.agentId, event.agentType, settings).skip;
    },
  };
}
