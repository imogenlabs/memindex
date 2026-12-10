import { isPrivatePrompt } from '../../../shared/advisor-transcript.js';

import { logger } from '../../../utils/logger.js';
import type { SessionManager } from '../SessionManager.js';
import type { DatabaseManager } from '../DatabaseManager.js';
import type { SessionEventBroadcaster } from '../events/SessionEventBroadcaster.js';
import { stripMemoryTags, stripTags } from '../../../utils/tag-stripping.js';
import { isProjectExcluded } from '../../../utils/project-filter.js';
import { shouldSkipAgentObservation } from '../../../shared/should-skip-agent-observation.js';
import { isToolSkipped } from '../../../shared/is-tool-skipped.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../shared/paths.js';
import { isInsideBottlesDir } from '../../../shared/bottle-files.js';
import { getProjectWriteContextAsync } from '../../../utils/project-name.js';
import { normalizePlatformSource } from '../../../shared/platform-source.js';
import { PrivacyCheckValidator } from '../validation/PrivacyCheckValidator.js';
import { captureEvent } from '../../telemetry/telemetry.js';
import { classifySkillId, skillNameFromToolInput } from '../../telemetry/skill-id.js';
import { isObserverEnabled, isSummaryDisabled } from '../../../shared/note-writer-switches.js';
import { isRecursiveMemoryTool, isExplicitMemoryWrite } from '../../../shared/memory-retrieval-tools.js';
import type { TranscriptCheckpointGate } from '../../transcripts/types.js';

export interface IngestContext {
  sessionManager: SessionManager;
  dbManager: DatabaseManager;
  eventBroadcaster: SessionEventBroadcaster;
  ensureGeneratorRunning?: (sessionDbId: number, source: string) => void | Promise<void>;
}

let ctx: IngestContext | null = null;

const KIMI_BOOKKEEPING_TOOLS = new Set([
  'SetTodoList',
  'TodoList',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'CronCreate',
  'CronList',
  'CronDelete',
]);

const HERMES_FILTER_TOOL_NAMES = new Map([
  ['terminal', 'Bash'], ['read_file', 'Read'], ['write_file', 'Write'], ['patch', 'Edit'],
]);

const bashPatternCache = new Map<string, RegExp | null>();

function getBashSkipPattern(pattern: string): RegExp | null {
  const cached = bashPatternCache.get(pattern);
  if (cached !== undefined) return cached;

  let compiled: RegExp | null = null;
  try {
    compiled = new RegExp(pattern);
  } catch (error) {
    logger.warn('INGEST', 'Invalid MEMINDEX_SKIP_BASH_PATTERNS regex — ignoring', {
      pattern,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  bashPatternCache.set(pattern, compiled);
  return compiled;
}

function shellCommandOf(toolName: string, toolInput: unknown): string {
  if (!toolInput || typeof toolInput !== 'object') return '';
  const input = toolInput as { command?: unknown; cmd?: unknown; CommandLine?: unknown };
  const command =
    toolName === 'exec_command' ? input.cmd
    : toolName === 'run_command' ? input.CommandLine
    : toolName === 'Bash' || toolName === 'PowerShell' ? input.command
    : undefined;
  return typeof command === 'string' ? command : '';
}

export function isToolUseExcludedNow(
  row: { tool_name: string; tool_input: string | null; cwd: string | null; agent_id: string | null; agent_type: string | null },
  settings: SettingsDefaults,
): boolean {
  if (row.cwd && isProjectExcluded(row.cwd, settings.MEMINDEX_EXCLUDED_PROJECTS)) return true;
  if (isToolSkipped(row.tool_name, settings.MEMINDEX_SKIP_TOOLS)) return true;
  if (shouldSkipAgentObservation(row.agent_id, row.agent_type, settings).skip) return true;
  const skipBashPatterns = settings.MEMINDEX_SKIP_BASH_PATTERNS.trim();
  if (!skipBashPatterns) return false;
  let toolInput: unknown;
  try {
    toolInput = row.tool_input ? JSON.parse(row.tool_input) : undefined;
  } catch {
    return false;
  }
  const command = shellCommandOf(row.tool_name, toolInput);
  const pattern = command ? getBashSkipPattern(skipBashPatterns) : null;
  return pattern !== null && pattern.test(command);
}

export function setIngestContext(next: IngestContext): void {
  ctx = next;
}

export function attachIngestGeneratorStarter(
  ensureGeneratorRunning: (sessionDbId: number, source: string) => void | Promise<void>,
): void {
  const context = requireIngestContext();
  context.ensureGeneratorRunning = ensureGeneratorRunning;
  context.sessionManager.setGeneratorStarter?.(ensureGeneratorRunning);
}

export function requireIngestContext(): IngestContext {
  if (!ctx) {
    throw new Error('ingest helpers used before setIngestContext() — wiring bug');
  }
  return ctx;
}

export const transcriptCheckpointGate: TranscriptCheckpointGate = {
  sequence: () => requireIngestContext().sessionManager.getMessageBuffer().getLastAssignedId(),
  drainedThrough: (sessions, sequence) => {
    const { sessionManager, dbManager } = requireIngestContext();
    const store = dbManager.getSessionStore();
    for (const [contentSessionId, platformSource] of sessions) {
      const sessionDbId = store.findSessionDbIdByContentSessionId(contentSessionId, normalizePlatformSource(platformSource));
      if (sessionDbId === null) continue;
      const oldest = sessionManager.getMessageBuffer().getOldestPendingId(sessionDbId);
      if (oldest !== null && oldest <= sequence) return false;
    }
    return true;
  },
};

export interface IngestHandoff {
  markHandedOff?: (messageId?: number) => void;
}

export type IngestResult =
  | { ok: true; sessionDbId: number; messageId?: number }
  | { ok: true; status: 'skipped'; reason: string }
  | { ok: false; reason: string; status?: number };

export interface ObservationPayload {
  contentSessionId: string;
  toolName: string;
  nativeToolName?: string;
  toolInput: unknown;
  toolResponse: unknown;
  cwd?: string;
  platformSource?: string;
  agentId?: string;
  agentType?: string;
  toolUseId?: string;
  orGenerationId?: string;
  orSessionId?: string;
  enqueuedAtEpochMs?: number;
}

export async function ingestObservation(payload: ObservationPayload, handoff: IngestHandoff = {}): Promise<IngestResult> {
  if (isRecursiveMemoryTool(payload.toolName)) {
    return { ok: true, status: 'skipped', reason: 'memory_retrieval' };
  }
  if (!isObserverEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))) {
    return { ok: true, status: 'skipped', reason: 'observer_disabled' };
  }
  const { sessionManager, dbManager, eventBroadcaster, ensureGeneratorRunning } = requireIngestContext();

  const platformSource = normalizePlatformSource(payload.platformSource);
  const cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
  const projectContext = cwd.trim() ? await getProjectWriteContextAsync(cwd) : null;
  const project = projectContext?.primary || 'unknown';

  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);

  if (cwd && isProjectExcluded(cwd, settings.MEMINDEX_EXCLUDED_PROJECTS)) {
    return { ok: true, status: 'skipped', reason: 'project_excluded' };
  }

  const filterToolName = platformSource === 'hermes'
    ? HERMES_FILTER_TOOL_NAMES.get(payload.toolName) ?? payload.toolName : payload.toolName;
  if (isToolSkipped(payload.toolName, settings.MEMINDEX_SKIP_TOOLS, payload.nativeToolName)
    || isToolSkipped(filterToolName, settings.MEMINDEX_SKIP_TOOLS)) {
    if (payload.toolName === 'Skill') {
      const { skill_id, skill_source } = classifySkillId(
        skillNameFromToolInput(payload.toolName, payload.toolInput),
      );
      captureEvent('skill_invoked', {
        skill_id,
        skill_source,
        skill_trigger: 'tool',
        ide: platformSource,
      });
    }
    return { ok: true, status: 'skipped', reason: 'tool_excluded' };
  }
  if (platformSource === 'kimi' && KIMI_BOOKKEEPING_TOOLS.has(payload.toolName)) {
    return { ok: true, status: 'skipped', reason: 'tool_excluded' };
  }

  const skipBashPatterns = settings.MEMINDEX_SKIP_BASH_PATTERNS.trim();
  const command = skipBashPatterns ? shellCommandOf(filterToolName, payload.toolInput) : '';
  if (command) {
    const pattern = getBashSkipPattern(skipBashPatterns);
    if (pattern && pattern.test(command)) {
      return { ok: true, status: 'skipped', reason: 'bash_pattern_excluded' };
    }
  }

  const agentSkip = shouldSkipAgentObservation(payload.agentId, payload.agentType, settings);
  if (agentSkip.skip) {
    return { ok: true, status: 'skipped', reason: agentSkip.reason };
  }

  const fileOperationTools = new Set(['Edit', 'Write', 'Read', 'NotebookEdit']);
  if (fileOperationTools.has(filterToolName) && payload.toolInput && typeof payload.toolInput === 'object') {
    const input = payload.toolInput as { file_path?: string; notebook_path?: string; path?: unknown };
    const filePath = input.file_path || input.notebook_path
      || (platformSource === 'hermes' && typeof input.path === 'string' ? input.path : '');
    if (filePath && filePath.includes('session-memory')) {
      return { ok: true, status: 'skipped', reason: 'session_memory_meta' };
    }
    if (filePath && isInsideBottlesDir(filePath)) {
      return { ok: true, status: 'skipped', reason: 'endless_mode_bottle' };
    }
  }

  const store = dbManager.getSessionStore();

  let sessionDbId: number;
  let promptNumber: number;
  try {
    sessionDbId = store.createSDKSession(payload.contentSessionId, project, '', undefined, platformSource);
    if (sessionDbId === 0) return { ok: true, status: 'skipped', reason: 'session_deleted' };
    if (cwd) store.setSessionCwd(sessionDbId, cwd, projectContext?.keySource);
    promptNumber = store.getPromptNumberFromUserPrompts(payload.contentSessionId, sessionDbId, payload.enqueuedAtEpochMs ?? Number.MAX_SAFE_INTEGER);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === 'session_deleted') {
      return { ok: true, status: 'skipped', reason: 'session_deleted' };
    }
    logger.error('INGEST', 'Observation session resolution failed', {
      contentSessionId: payload.contentSessionId,
      toolName: payload.toolName,
    }, error instanceof Error ? error : new Error(message));
    return { ok: false, reason: message, status: 500 };
  }

  const privacy = PrivacyCheckValidator.checkUserPromptPrivacy(
    store,
    payload.contentSessionId,
    promptNumber,
    'observation',
    sessionDbId,
    { tool_name: payload.toolName }
  );
  if (!privacy.allow) {
    return { ok: true, status: 'skipped', reason: 'private' };
  }

  if (store.isSessionDeleted(payload.contentSessionId, platformSource)) {
    return { ok: true, status: 'skipped', reason: 'session_deleted' };
  }
  const cleanedToolInput = payload.toolInput !== undefined
    ? stripMemoryTags(JSON.stringify(payload.toolInput))
    : '{}';
  const cleanedToolResponse = payload.toolResponse !== undefined
    ? stripMemoryTags(JSON.stringify(payload.toolResponse))
    : '{}';

  if (payload.toolUseId) {
    try {
      store.upsertToolUse({
        toolUseId: payload.toolUseId,
        contentSessionId: payload.contentSessionId,
        sessionDbId,
        project,
        platformSource,
        toolName: payload.toolName,
        toolInput: cleanedToolInput,
        toolResponse: cleanedToolResponse,
        cwd: cwd || null,
        promptNumber,
        agentType: typeof payload.agentType === 'string' ? payload.agentType : null,
        agentId: typeof payload.agentId === 'string' ? payload.agentId : null,
        orGenerationId: typeof payload.orGenerationId === 'string' ? payload.orGenerationId : null,
        orSessionId: typeof payload.orSessionId === 'string' ? payload.orSessionId : null,
      });
    } catch (error) {
      // A concurrent SQLite connection can delete the session after the
      // post-capture check. The write trigger closes that final DB race.
      if (error instanceof Error && error.message === 'session_deleted') {
        return { ok: true, status: 'skipped', reason: 'session_deleted' };
      }
      logger.warn('INGEST', 'tool_uses backup write failed (observation still queued)', {
        sessionId: sessionDbId,
        toolName: payload.toolName,
        toolUseId: payload.toolUseId,
      }, error instanceof Error ? error : new Error(String(error)));
    }
  }

  if (isExplicitMemoryWrite(payload.toolName)) {
    return { ok: true, status: 'skipped', reason: 'explicit_memory_write' };
  }

  if (payload.toolUseId) {
    try {
      if (store.hasCommittedToolUse(platformSource, payload.contentSessionId, payload.toolUseId)) {
        return { ok: true, status: 'skipped', reason: 'already_processed' };
      }
    } catch (error) {
      logger.error('INGEST', 'Committed tool-use lookup failed; observation skipped, not queued', {
        sessionId: sessionDbId, toolName: payload.toolName,
      }, error instanceof Error ? error : new Error(String(error)));
      return { ok: true, status: 'skipped', reason: 'committed_lookup_failed' };
    }
  }

  sessionManager.queueObservation(sessionDbId, {
    tool_name: payload.toolName,
    tool_input: cleanedToolInput,
    tool_response: cleanedToolResponse,
    prompt_number: promptNumber,
    cwd: cwd || (() => {
      logger.error('INGEST', 'Missing cwd when ingesting observation', {
        sessionId: sessionDbId,
        toolName: payload.toolName,
      });
      return '';
    })(),
    agentId: typeof payload.agentId === 'string' ? payload.agentId : undefined,
    agentType: typeof payload.agentType === 'string' ? payload.agentType : undefined,
    toolUseId: typeof payload.toolUseId === 'string' ? payload.toolUseId : undefined,
  }, payload.enqueuedAtEpochMs);
  handoff.markHandedOff?.();

  await ensureGeneratorRunning?.(sessionDbId, 'observation');
  eventBroadcaster.broadcastObservationQueued(sessionDbId);

  return { ok: true, sessionDbId };
}


export type SessionIngestOutcome =
  | { status: 'accepted' }
  | { status: 'skipped'; reason: string }
  | { status: 'unknown_session' };

export interface SummarizePayload {
  summaryJobKey?: string;
  contentSessionId: string;
  platformSource: string;
  lastAssistantMessage?: string;
  agentId?: string;
  observedModel?: string;
  observedBilling?: string;
  cwd?: string;
  enqueuedAtEpochMs?: number;
}

export async function ingestSummarize(
  payload: SummarizePayload,
  deps: IngestContext = requireIngestContext(),
  handoff: IngestHandoff = {},
): Promise<SessionIngestOutcome> {
  const { sessionManager, dbManager, eventBroadcaster, ensureGeneratorRunning } = deps;
  const { contentSessionId, platformSource, observedModel, observedBilling } = payload;

  if (payload.agentId) {
    return { status: 'skipped', reason: 'subagent_context' };
  }

  const switches = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  if (!isObserverEnabled(switches)) {
    return { status: 'skipped', reason: 'observer_disabled' };
  }
  if (isSummaryDisabled(switches)) {
    return { status: 'skipped', reason: 'summary_disabled' };
  }

  const store = dbManager.getSessionStore();

  if (store.isSessionDeleted(contentSessionId, platformSource)) return { status: 'skipped', reason: 'session_deleted' };
  const sessionDbId = store.findSessionDbIdByContentSessionId(contentSessionId, platformSource);
  if (sessionDbId === null) {
    return { status: 'unknown_session' };
  }

  const requestCwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : '';
  const checkoutCwd = requestCwd || store.getSessionCwd(sessionDbId);
  if (checkoutCwd) {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    if (isProjectExcluded(checkoutCwd, settings.MEMINDEX_EXCLUDED_PROJECTS)) {
      return { status: 'skipped', reason: 'project_excluded' };
    }
  }

  if (observedModel || observedBilling) {
    store.setSessionObservedMetadata(sessionDbId, observedModel, observedBilling);
    const active = sessionManager.getSession(sessionDbId);
    if (active) {
      if (observedModel) active.observedModel = observedModel;
      if (observedBilling) active.observedBilling = observedBilling;
    }
  }

  const promptNumber = store.getPromptNumberFromUserPrompts(
    contentSessionId,
    sessionDbId,
    payload.enqueuedAtEpochMs,
    { includePrivateTurns: payload.enqueuedAtEpochMs !== undefined },
  );

  const privacy = PrivacyCheckValidator.checkUserPromptPrivacy(
    store,
    contentSessionId,
    promptNumber,
    'summarize',
    sessionDbId
  );
  if (!privacy.allow) {
    return { status: 'skipped', reason: 'private' };
  }

  const cleanedLastAssistantMessage = payload.lastAssistantMessage
    ? stripTags(String(payload.lastAssistantMessage), { redact: false }).stripped
    : payload.lastAssistantMessage;
  const messageId = sessionManager.queueSummarize(sessionDbId, cleanedLastAssistantMessage, promptNumber, payload.enqueuedAtEpochMs, payload.summaryJobKey);
  handoff.markHandedOff?.(messageId);

  await ensureGeneratorRunning?.(sessionDbId, 'summarize');

  eventBroadcaster.broadcastSummarizeQueued();

  return { status: 'accepted' };
}

export interface SessionEndPayload {
  contentSessionId: string;
  platformSource: string;
}

export async function ingestSessionEnd(
  payload: SessionEndPayload,
  deps: Pick<IngestContext, 'sessionManager' | 'dbManager'> = requireIngestContext(),
  handoff: IngestHandoff = {},
): Promise<SessionIngestOutcome> {
  const store = deps.dbManager.getSessionStore();
  if (store.isSessionDeleted(payload.contentSessionId, payload.platformSource)) {
    return { status: 'skipped', reason: 'session_deleted' };
  }
  const sessionDbId = store.findSessionDbIdByContentSessionId(payload.contentSessionId, payload.platformSource);
  if (sessionDbId === null) {
    return { status: 'unknown_session' };
  }

  handoff.markHandedOff?.();
  return { status: 'accepted' };
}

export interface AdvisorCallsPayload {
  contentSessionId: string;
  platformSource: string;
  cwd?: string;
  transcriptPath?: string;
  calls: Array<{
    toolUseId: string;
    advice: string;
    advisorModel?: string | null;
    occurredAtEpoch: number;
    lastUserMessage?: string | null;
    transcriptByteOffset?: number | null;
  }>;
}

export type AdvisorCallsIngestResult =
  | { status: 'skipped'; reason: string }
  | { status: 'stored'; stored: number; duplicates: number; privateOnly: number };

export async function ingestAdvisorCalls(
  payload: AdvisorCallsPayload,
  dbManager: DatabaseManager = requireIngestContext().dbManager,
  handoff: IngestHandoff = {},
): Promise<AdvisorCallsIngestResult> {
  const { contentSessionId, platformSource, cwd, transcriptPath, calls } = payload;

  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  if (cwd && isProjectExcluded(cwd, settings.MEMINDEX_EXCLUDED_PROJECTS)) {
    return { status: 'skipped', reason: 'project_excluded' };
  }

  const project = typeof cwd === 'string' && cwd.trim() ? (await getProjectWriteContextAsync(cwd)).primary : 'unknown';

  const store = dbManager.getSessionStore();
  const sessionDbId = store.createSDKSession(contentSessionId, project, '', undefined, platformSource);
  if (sessionDbId === 0) return { status: 'skipped', reason: 'session_deleted' };

  let stored = 0;
  let duplicates = 0;
  let privateOnly = 0;
  for (const call of calls) {
    const advice = stripMemoryTags(call.advice).trim();
    if (!advice || isPrivatePrompt(call.lastUserMessage ?? '')) {
      privateOnly++;
      continue;
    }
    const lastUserMessage = call.lastUserMessage ? stripMemoryTags(call.lastUserMessage).trim() || null : null;

    const result = store.recordAdvisorCall({
      sessionDbId,
      contentSessionId,
      project,
      platformSource,
      toolUseId: call.toolUseId,
      advisorModel: call.advisorModel ?? null,
      cwd: cwd ?? null,
      lastUserMessage,
      transcriptPath: transcriptPath ?? null,
      transcriptByteOffset: call.transcriptByteOffset ?? null,
      advice,
      occurredAtEpoch: call.occurredAtEpoch,
    });

    if (result.inserted) {
      stored++;
    } else {
      duplicates++;
    }
  }

  handoff.markHandedOff?.();
  logger.debug('WORKER', 'Advisor calls ingested', { contentSessionId, stored, duplicates, privateOnly });
  return { status: 'stored', stored, duplicates, privateOnly };
}
