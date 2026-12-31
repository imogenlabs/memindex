import path from 'path';
import { recordSessionPrompt } from '../../cli/handlers/session-init.js';
import { fileEditHandler } from '../../cli/handlers/file-edit.js';
import { ensureWorkerRunning, workerHttpRequest } from '../../shared/worker-utils.js';
import { DATA_DIR } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { getProjectContextAsync } from '../../utils/project-name.js';
import { writeAgentsMd } from '../../utils/agents-md-utils.js';
import { getValueByPath, resolveFieldSpec, resolveFields, matchesRule } from './field-utils.js';
import { expandHomePath, shouldSuppressNativeCodexAgentsContext } from './config.js';
import type { TranscriptSchema, WatchTarget, SchemaEvent } from './types.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { projectsQueryString } from '../../shared/project-list.js';
import { spoolHookEvent } from '../../cli/spool-hook-event.js';
import { monotonicNowEpochMs } from '../../shared/hook-spool.js';
import { ingestObservation, ingestSummarize } from '../worker/http/shared.js';
import { canonicalCaptureToolName } from '../../shared/capture-tool-names.js';
import { boundValidationIssues, buildQualifiedToolError, parseValidationIssues } from '../../integrations/tool-call-issues.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';

const AGENT_ID_IN_PATH =
  /agent-transcripts[/\\]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/\\]|$)/i;

export function resolveWatchAgentId(watch: WatchTarget): string | undefined {
  const explicit = typeof watch.agentId === 'string' ? watch.agentId.trim() : '';
  if (explicit && explicit !== '*') return explicit;
  const match = watch.path.match(AGENT_ID_IN_PATH);
  return match?.[1];
}

export class TranscriptAnchorError extends Error {
  constructor(sessionId: string, cause: unknown) {
    super(`session init failed for transcript session ${sessionId}: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'TranscriptAnchorError';
    this.cause = cause;
  }
}

export class TranscriptObservationError extends Error {
  constructor(sessionId: string, cause: unknown) {
    super(`observation not accepted for transcript session ${sessionId}: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'TranscriptObservationError';
    this.cause = cause;
  }
}

export class TranscriptSummaryError extends Error {
  constructor(sessionId: string, cause: unknown) {
    super(`summary not accepted for transcript session ${sessionId}: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'TranscriptSummaryError';
    this.cause = cause;
  }
}

export class TranscriptSpoolError extends Error {
  constructor(sessionId: string, cause: unknown) {
    super(`transcript event not persisted for session ${sessionId}: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'TranscriptSpoolError';
    this.cause = cause;
  }
}

export type TranscriptObservationTransport = 'in-process' | 'spool';

interface PendingTool {
  toolName: string;
  toolInput?: unknown;
}

interface SessionState {
  sessionId: string;
  platformSource: string;
  cwd?: string;
  project?: string;
  lastUserMessage?: string;
  lastAssistantMessage?: string;
  pendingTools?: Map<string, PendingTool>;
  isSubagent?: boolean;
  /** The reply and time of a session end that is not accepted yet. A retry sends these, not what came later. */
  pendingEnd?: { reply: string; atEpochMs: number };
}

export interface TranscriptFileContext {
  isCurrent?: () => boolean;
  cwd?: string;
  pendingTools?: Record<string, Record<string, { toolName: string; toolInput?: unknown }>>;
  sessionId?: string;
  /** Set for a log split on idle gaps. It wins over an id in the line, which is the same for every part. */
  segmentSessionId?: string;
  sessions?: Map<string, string>;
  toolConsumptions?: Array<{ owner: TranscriptFileContext; sessionKey: string; toolId: string; tool: PendingTool }>;
}

const MAX_REMEMBERED_SUBAGENT_SESSIONS = 4096;

const MAX_REMEMBERED_TRANSCRIPT_SESSIONS = 4096;

export function evictIdleSessions<T extends { pendingTools?: { size: number } }>(
  sessions: Map<string, T>,
  max: number,
  keepKey?: string,
): number {
  let evicted = 0;
  for (const [key, session] of sessions) {
    if (sessions.size <= max) break;
    if (key === keepKey) continue;
    if ((session.pendingTools?.size ?? 0) === 0) {
      sessions.delete(key);
      evicted++;
    }
  }
  return evicted;
}

const MAX_PENDING_TOOLS_PER_FILE = 64;

export class TranscriptEventProcessor {
  constructor(
    private observationTransport: TranscriptObservationTransport = 'in-process',
    private maxRememberedTranscriptSessions: number = MAX_REMEMBERED_TRANSCRIPT_SESSIONS,
  ) {}

  private sessions = new Map<string, SessionState>();
  // Bounded terminal summary input outlives the evictable idle-session cache.
  private lastAssistantMessages = new Map<string, string>();
  private sessionCapExceededReported = false;
  private fileContexts = new Set<TranscriptFileContext>();
  private fileSessionKeys = new WeakMap<TranscriptFileContext, Set<string>>();
  private sessionFileOwners = new Map<string, Set<TranscriptFileContext>>();
  registerFileContext(file: TranscriptFileContext): void {
    if (this.fileContexts.has(file)) return;
    this.fileContexts.add(file);
    for (const key of Object.keys(file.pendingTools ?? {})) this.rememberFileSession(file, key);
  }

  private rememberFileSession(file: TranscriptFileContext, key: string): void {
    const keys = this.fileSessionKeys.get(file) ?? new Set<string>();
    keys.add(key);
    this.fileSessionKeys.set(file, keys);
    const owners = this.sessionFileOwners.get(key) ?? new Set<TranscriptFileContext>();
    owners.add(file);
    this.sessionFileOwners.set(key, owners);
  }

  private pendingToolOwners = new WeakMap<PendingTool, TranscriptFileContext>();
  private subagentSessionKeys = new Set<string>();

  resetFileContext(file: TranscriptFileContext): void {
    for (const key of this.sessionKeysOf(file)) {
      const session = this.sessions.get(key);
      if (session && session.cwd === file.cwd) session.cwd = undefined;
    }
    this.retireFileContext(file);
    file.cwd = undefined;
    file.sessionId = undefined;
    file.segmentSessionId = undefined;
  }

  retireFileContext(file: TranscriptFileContext): void {
    for (const key of this.sessionKeysOf(file)) {
      const tools = this.sessions.get(key)?.pendingTools;
      for (const [id, tool] of tools ?? []) {
        if (this.pendingToolOwners.get(tool) === file) tools!.delete(id);
      }
      const owners = this.sessionFileOwners.get(key);
      owners?.delete(file);
      if (!owners?.size) {
        this.sessionFileOwners.delete(key);
        this.lastAssistantMessages.delete(key);
        const session = this.sessions.get(key);
        if (session) session.lastAssistantMessage = undefined;
      }
    }
    this.fileContexts.delete(file);
    this.fileSessionKeys.delete(file);
    file.pendingTools = {};
    file.toolConsumptions = [];
  }

  private sessionKeysOf(file: TranscriptFileContext): Set<string> {
    return new Set([...Object.keys(file.pendingTools ?? {}), ...(this.fileSessionKeys.get(file) ?? [])]);
  }

  async processEntry(
    entry: unknown,
    watch: WatchTarget,
    schema: TranscriptSchema,
    sessionIdOverride?: string | null,
    file?: TranscriptFileContext
  ): Promise<void> {
    if (file) this.registerFileContext(file);
    for (const event of schema.events) {
      if (!matchesRule(entry, event.match, schema)) continue;
      await this.handleEvent(entry, watch, schema, event, sessionIdOverride ?? undefined, file);
    }
  }

  async endSession(
    watch: WatchTarget,
    sessionId: string,
    file?: TranscriptFileContext
  ): Promise<void> {
    if (file) this.registerFileContext(file);
    const sessionKey = this.getSessionKey(watch, sessionId);
    let session = this.sessions.get(sessionKey);
    if (!session) {
      session = this.getOrCreateSession(watch, sessionId);
      if (file?.cwd) session.cwd = file.cwd;
      else if (watch.workspace) session.cwd = watch.workspace;
      if (watch.project) session.project = watch.project;
    }
    try {
      await this.handleSessionEnd(session, watch);
    } finally {
      if (file) this.snapshotPendingTools(file, session, sessionKey, true);
    }
  }

  private getSessionKey(watch: WatchTarget, sessionId: string): string {
    return `${watch.name}:${sessionId}`;
  }

  private getOrCreateSession(watch: WatchTarget, sessionId: string): SessionState {
    const key = this.getSessionKey(watch, sessionId);
    let session = this.sessions.get(key);
    if (session) {
      // Move it to the end so eviction goes by last use, not creation.
      this.sessions.delete(key);
      this.sessions.set(key, session);
      return session;
    }
    session = {
      sessionId,
      platformSource: normalizePlatformSource(watch.name),
      lastAssistantMessage: this.lastAssistantMessages.get(key),
      ...(this.subagentSessionKeys.has(key) ? { isSubagent: true } : {}),
    };
    this.sessions.set(key, session);
    this.enforceSessionCap(key);
    return session;
  }

  private enforceSessionCap(keepKey: string): void {
    const cap = this.maxRememberedTranscriptSessions;
    const evicted = evictIdleSessions(this.sessions, cap, keepKey);
    if (evicted > 0) {
      logger.debug('TRANSCRIPT', 'Evicted idle transcript sessions over cap', { evicted, cap, remaining: this.sessions.size });
    }
    if (this.sessions.size <= cap) {
      this.sessionCapExceededReported = false;
    } else if (!this.sessionCapExceededReported) {
      this.sessionCapExceededReported = true;
      logger.warn('TRANSCRIPT', 'Transcript sessions over cap: every older session has a pending tool, none evicted', { cap, remaining: this.sessions.size });
    }
  }

  private rememberSubagentSession(key: string): void {
    this.subagentSessionKeys.delete(key);
    this.subagentSessionKeys.add(key);
    if (this.subagentSessionKeys.size > MAX_REMEMBERED_SUBAGENT_SESSIONS) {
      const oldest = this.subagentSessionKeys.values().next().value;
      if (oldest !== undefined) this.subagentSessionKeys.delete(oldest);
    }
  }

  async primeSessionContext(
    entry: unknown,
    watch: WatchTarget,
    schema: TranscriptSchema,
    sessionIdOverride?: string | null,
    file?: TranscriptFileContext
  ): Promise<void> {
    for (const event of schema.events) {
      if (event.action !== 'session_context' || !matchesRule(entry, event.match, schema)) continue;
      await this.handleEvent(entry, watch, schema, event, sessionIdOverride ?? undefined, file);
    }
  }

  private resolveSessionId(
    entry: unknown,
    watch: WatchTarget,
    schema: TranscriptSchema,
    event: SchemaEvent,
    sessionIdOverride?: string
  ): string | null {
    const ctx = { watch, schema } as any;
    const fieldSpec = event.fields?.sessionId ?? (schema.sessionIdPath ? { path: schema.sessionIdPath } : undefined);
    const resolved = resolveFieldSpec(fieldSpec, entry, ctx);
    if (typeof resolved === 'string' && resolved.trim()) return resolved;
    if (typeof resolved === 'number') return String(resolved);
    if (sessionIdOverride && sessionIdOverride.trim()) return sessionIdOverride;
    return null;
  }

  private resolveCwd(
    entry: unknown,
    watch: WatchTarget,
    schema: TranscriptSchema,
    event: SchemaEvent,
    session: SessionState
  ): string | undefined {
    const ctx = { watch, schema, session } as any;
    const fieldSpec = event.fields?.cwd ?? (schema.cwdPath ? { path: schema.cwdPath } : undefined);
    const resolved = resolveFieldSpec(fieldSpec, entry, ctx);
    if (typeof resolved === 'string' && resolved.trim()) return resolved;
    if (watch.workspace) return watch.workspace;
    return session.cwd;
  }

  private resolveProjectWithoutGit(
    entry: unknown,
    watch: WatchTarget,
    schema: TranscriptSchema,
    event: SchemaEvent,
    session: SessionState
  ): string | undefined {
    const ctx = { watch, schema, session } as any;
    const fieldSpec = event.fields?.project ?? (schema.projectPath ? { path: schema.projectPath } : undefined);
    const resolved = resolveFieldSpec(fieldSpec, entry, ctx);
    if (typeof resolved === 'string' && resolved.trim()) return resolved;
    return watch.project;
  }

  private async lookUpProjectFromGit(
    entry: unknown,
    watch: WatchTarget,
    schema: TranscriptSchema,
    event: SchemaEvent,
    sessionId: string,
    file?: TranscriptFileContext
  ): Promise<string | undefined> {
    const existing = this.sessions.get(this.getSessionKey(watch, sessionId));
    const preview = { ...existing, cwd: existing?.cwd ?? file?.cwd } as SessionState;
    if (this.resolveProjectWithoutGit(entry, watch, schema, event, preview)) return undefined;
    const cwd = this.resolveCwd(entry, watch, schema, event, preview);
    return cwd ? (await getProjectContextAsync(cwd)).primary : undefined;
  }

  private async handleEvent(
    entry: unknown,
    watch: WatchTarget,
    schema: TranscriptSchema,
    event: SchemaEvent,
    sessionIdOverride?: string,
    file?: TranscriptFileContext
  ): Promise<void> {
    const sessionId = file?.segmentSessionId
      ?? this.resolveSessionId(entry, watch, schema, event, file?.sessionId ?? sessionIdOverride);
    if (!sessionId) {
      logger.debug('TRANSCRIPT', 'Skipping event without sessionId', { event: event.name, watch: watch.name });
      return;
    }
    const sessionKey = this.getSessionKey(watch, sessionId);
    if (file) {
      file.sessionId = sessionId;
      this.rememberFileSession(file, sessionKey);
    }

    const projectFromGit = await this.lookUpProjectFromGit(entry, watch, schema, event, sessionId, file);
    const session = this.getOrCreateSession(watch, sessionId);
    if (file) {
      (file.sessions ??= new Map()).set(sessionId, session.platformSource);
    }
    if (file?.pendingTools?.[sessionKey]) {
      session.pendingTools ??= new Map();
      for (const [id, tool] of Object.entries(file.pendingTools[sessionKey])) {
        this.pendingToolOwners.set(tool, file);
        if (!session.pendingTools.has(id)) session.pendingTools.set(id, tool);
      }
    }
    if (!session.cwd && file?.cwd) session.cwd = file.cwd;
    const cwd = this.resolveCwd(entry, watch, schema, event, session);
    if (cwd) session.cwd = cwd;
    const project = this.resolveProjectWithoutGit(entry, watch, schema, event, session)
      ?? (session.cwd ? projectFromGit : session.project);
    if (project) session.project = project;

    if (watch.subagentSource && !session.isSubagent) {
      const marker = getValueByPath(entry, watch.subagentSource.path);
      if (marker !== undefined && marker !== null) {
        session.isSubagent = true;
        this.rememberSubagentSession(this.getSessionKey(watch, sessionId));
      }
    }

    if (
      watch.subagentOnly &&
      !session.isSubagent &&
      event.action !== 'session_context' &&
      event.action !== 'session_end'
    ) {
      return;
    }

    const fields = resolveFields(event.fields, entry, { watch, schema, session: session as unknown as Record<string, unknown> });

    if (event.action === 'session_context') this.applySessionContext(session, fields);
    if (file && session.cwd) file.cwd = session.cwd;

    try {
      switch (event.action) {
        case 'session_context':
          break;
        case 'session_init':
          await this.handleSessionInit(session, fields);
          if (watch.context?.updateOn?.includes('session_start')) {
            await this.updateContext(session, watch);
          }
          break;
        case 'user_message': {
          const prompt = this.resolveMessageText(fields.message) ?? this.resolveMessageText(fields.prompt);
          if (prompt) await this.anchorUserPrompt(session, prompt);
          break;
        }
        case 'assistant_message':
          session.lastAssistantMessage = this.resolveMessageText(fields.message) ?? session.lastAssistantMessage;
          if (session.lastAssistantMessage !== undefined) {
            this.lastAssistantMessages.delete(sessionKey);
            this.lastAssistantMessages.set(sessionKey, session.lastAssistantMessage);
            while (this.lastAssistantMessages.size > this.maxRememberedTranscriptSessions) {
              this.lastAssistantMessages.delete(this.lastAssistantMessages.keys().next().value!);
            }
          }
          break;
        case 'tool_use':
          await this.handleToolUse(session, watch, fields, file);
          break;
        case 'tool_result': {
          if (
            session.platformSource === 'dsh' &&
            event.fields?.isError === undefined &&
            fields.isError === undefined &&
            (getValueByPath(entry, 'data.message.isError') ?? getValueByPath(entry, 'data.message.content[0].isError')) === true
          ) {
            fields.isError = true;
          }
          await this.handleToolResult(session, watch, fields, file);
          break;
        }
        case 'observation':
          await this.sendObservation(session, watch, fields);
          break;
        case 'file_edit':
          await this.sendFileEdit(session, fields);
          break;
        case 'session_end':
          await this.handleSessionEnd(session, watch);
          break;
        default:
          break;
      }
    } finally {
      if (file) this.snapshotPendingTools(file, session, sessionKey, event.action === 'session_end');
    }
  }

  private snapshotPendingTools(file: TranscriptFileContext, session: SessionState, sessionKey: string, sessionEnded: boolean): void {
    const pending: Record<string, PendingTool> = sessionEnded ? {} : { ...file.pendingTools?.[sessionKey] };
    for (const [id, tool] of session.pendingTools ?? []) {
      if (this.pendingToolOwners.get(tool) === file) pending[id] = tool;
    }
    file.pendingTools = { ...file.pendingTools, [sessionKey]: pending };
    if (Object.keys(pending).length === 0) delete file.pendingTools[sessionKey];

    const held = Object.entries(file.pendingTools).flatMap(([key, tools]) => Object.keys(tools).map(id => [key, id] as const));
    for (const [key, id] of held.slice(0, Math.max(0, held.length - MAX_PENDING_TOOLS_PER_FILE))) {
      const tools = file.pendingTools[key];
      const forgotten = tools[id];
      delete tools[id];
      if (Object.keys(tools).length === 0) delete file.pendingTools[key];
      const sessionTools = this.sessions.get(key)?.pendingTools;
      if (sessionTools?.get(id) === forgotten) sessionTools.delete(id);
    }
  }

  private applySessionContext(session: SessionState, fields: Record<string, unknown>): void {
    const cwd = typeof fields.cwd === 'string' ? fields.cwd : undefined;
    const project = typeof fields.project === 'string' ? fields.project : undefined;
    if (cwd) session.cwd = cwd;
    if (project) session.project = project;
  }

  private resolveMessageText(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (!Array.isArray(value)) return undefined;
    const parts: string[] = [];
    for (const block of value) {
      if (!block || typeof block !== 'object') continue;
      const { type, text } = block as { type?: unknown; text?: unknown };
      if (type !== undefined && type !== 'text' && type !== 'input_text' && type !== 'output_text') continue;
      if (typeof text === 'string' && text.length > 0) parts.push(text);
    }
    return parts.length > 0 ? parts.join('\n') : undefined;
  }

  private async handleSessionInit(session: SessionState, fields: Record<string, unknown>): Promise<void> {
    const prompt = this.resolveMessageText(fields.prompt) ?? '';
    await this.anchorUserPrompt(session, prompt);
  }

  private async anchorUserPrompt(session: SessionState, prompt: string): Promise<void> {
    if (prompt) {
      session.lastUserMessage = prompt;
    }
    const cwd = session.cwd;
    if (!cwd) {
      this.skipWithoutCwd(session, 'user prompt');
      return;
    }

    try {
      await recordSessionPrompt({
        sessionId: session.sessionId,
        cwd,
        prompt,
        platform: session.platformSource
      });
    } catch (error: unknown) {
      throw new TranscriptAnchorError(session.sessionId, error);
    }
  }

  private skipWithoutCwd(session: SessionState, what: string): void {
    logger.debug('TRANSCRIPT', `Skipping a ${what}: the session has no known working directory yet`, {
      sessionId: session.sessionId,
    });
  }

  private async handleToolUse(session: SessionState, watch: WatchTarget, fields: Record<string, unknown>, file?: TranscriptFileContext): Promise<void> {
    const toolId = typeof fields.toolId === 'string' ? fields.toolId : undefined;
    const toolName = typeof fields.toolName === 'string' ? fields.toolName : undefined;
    const toolInput = this.maybeParseJson(fields.toolInput);
    const toolResponse = this.maybeParseJson(fields.toolResponse);

    if (toolName && toolResponse !== undefined) {
      await this.sendObservation(session, watch, {
        toolName,
        toolInput,
        toolResponse,
        toolUseId: toolId,
      });
    } else if (toolName && toolId) {
      if (!session.pendingTools) session.pendingTools = new Map();
      const tool: PendingTool = { toolName, toolInput };
      if (file) this.pendingToolOwners.set(tool, file);
      session.pendingTools.set(toolId, tool);
    }
  }

  private async handleToolResult(session: SessionState, watch: WatchTarget, fields: Record<string, unknown>, file?: TranscriptFileContext): Promise<void> {
    const toolId = typeof fields.toolId === 'string' ? fields.toolId : undefined;
    let toolName = typeof fields.toolName === 'string' ? fields.toolName : undefined;
    const rawToolResponse = this.maybeParseJson(fields.toolResponse);
    const toolResponse = fields.isError === true ? this.formatFailedToolResponse(rawToolResponse) : rawToolResponse;
    let toolInput = this.maybeParseJson(fields.toolInput);

    const fileTools = file?.pendingTools?.[this.getSessionKey(watch, session.sessionId)];
    const cached = toolId ? session.pendingTools?.get(toolId) : undefined;
    let owner = file;
    let pending = file
      ? (toolId ? fileTools?.[toolId] : undefined) ?? (cached && this.pendingToolOwners.get(cached) === file ? cached : undefined)
      : cached;
    if (!pending && file && toolId) {
      const candidates = Array.from(this.fileContexts).flatMap(context => {
        const tool = context.pendingTools?.[this.getSessionKey(watch, session.sessionId)]?.[toolId];
        return tool && context.isCurrent?.() !== false ? [{ context, tool }] : [];
      });
      if (candidates.length === 1) {
        owner = candidates[0].context;
        pending = candidates[0].tool;
      }
    }
    if (pending) {
      if (!toolName) toolName = pending.toolName;
      if (toolInput === undefined) toolInput = pending.toolInput;
    }

    if (toolName) {
      await this.sendObservation(session, watch, {
        toolName,
        toolInput,
        toolResponse,
        toolUseId: toolId,
      });
      if (toolId) {
        if (session.pendingTools && session.pendingTools.get(toolId) === pending) session.pendingTools.delete(toolId);
        const ownerTools = owner?.pendingTools?.[this.getSessionKey(watch, session.sessionId)];
        if (ownerTools) {
          delete ownerTools[toolId];
          if (file && owner && owner !== file && pending) {
            (file.toolConsumptions ??= []).push({ owner, sessionKey: this.getSessionKey(watch, session.sessionId), toolId, tool: pending });
          }
        }
      }
    } else {
      logger.debug('TRANSCRIPT', 'Dropping tool_result with no resolvable toolName', {
        sessionId: session.sessionId,
        toolId,
      });
    }
  }

  private formatFailedToolResponse(raw: unknown): Record<string, unknown> {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>;
      if (record.is_error === true || record.isError === true) {
        if (typeof record.error === 'string' && record.validationIssues === undefined) {
          const issues = boundValidationIssues(parseValidationIssues(stripMemoryTags(record.error)));
          if (issues.length > 0) {
            return { ...record, validationIssues: issues };
          }
        }
        return record;
      }
    }
    const rawText = Array.isArray(raw)
      ? (this.resolveMessageText(raw) ?? '')
      : (this.resolveMessageText(raw) ?? (raw == null ? '' : typeof raw === 'object' ? JSON.stringify(raw) : String(raw)));
    return buildQualifiedToolError(stripMemoryTags(rawText)) as unknown as Record<string, unknown>;
  }

  private async sendObservation(session: SessionState, watch: WatchTarget, fields: Record<string, unknown>): Promise<void> {
    const rawToolName = typeof fields.toolName === 'string' ? fields.toolName : undefined;
    if (!rawToolName) return;
    if (!session.cwd) {
      this.skipWithoutCwd(session, 'observation');
      return;
    }

    const toolName = session.platformSource === 'dsh' ? canonicalCaptureToolName(rawToolName) : rawToolName;
    const toolInput = this.maybeParseJson(fields.toolInput);
    const payload = {
      contentSessionId: session.sessionId,
      cwd: session.cwd,
      toolName,
      ...(toolName !== rawToolName ? { nativeToolName: rawToolName } : {}),
      // Freeform patch calls need the same recognized field as structured
      // patch inputs after ingest JSON-encodes them for file evidence.
      toolInput: toolName === 'apply_patch' && typeof toolInput === 'string' ? { patch: toolInput } : toolInput,
      toolResponse: this.maybeParseJson(fields.toolResponse),
      platformSource: session.platformSource,
      toolUseId: typeof fields.toolUseId === 'string' ? fields.toolUseId : undefined,
      agentId: resolveWatchAgentId(watch),
    };
    if (this.observationTransport === 'spool') {
      try {
        spoolHookEvent('observation', payload);
      } catch (error) {
        throw new TranscriptSpoolError(session.sessionId, error);
      }
      return;
    }

    let accepted = false;
    try {
      const result = await ingestObservation(payload, { markHandedOff: () => { accepted = true; } });
      if (!result.ok) throw new Error(result.reason);
    } catch (error) {
      if (accepted) {
        logger.warn('TRANSCRIPT', 'Observation accepted before generator kick failed', {
          sessionId: session.sessionId,
        }, error instanceof Error ? error : undefined);
        return;
      }
      throw new TranscriptObservationError(session.sessionId, error);
    }
  }

  private async sendFileEdit(session: SessionState, fields: Record<string, unknown>): Promise<void> {
    const filePath = typeof fields.filePath === 'string' ? fields.filePath : undefined;
    if (!filePath) return;
    if (!session.cwd) {
      this.skipWithoutCwd(session, 'file edit');
      return;
    }

    try {
      await fileEditHandler.execute({
        sessionId: session.sessionId,
        cwd: session.cwd,
        filePath,
        edits: Array.isArray(fields.edits) ? fields.edits : undefined,
        platform: session.platformSource
      });
    } catch (error) {
      throw new TranscriptSpoolError(session.sessionId, error);
    }
  }

  private maybeParseJson(value: unknown): unknown {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (!trimmed) return value;
    if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return value;
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      logger.debug('TRANSCRIPT', 'Field looked like JSON but did not parse; using raw string', {
        preview: trimmed.slice(0, 120),
      }, error instanceof Error ? error : undefined);
      return value;
    }
  }

  private async handleSessionEnd(session: SessionState, watch: WatchTarget): Promise<void> {
    if (!watch.subagentOnly || session.isSubagent) {
      session.pendingEnd ??= {
        reply: session.lastAssistantMessage ?? '',
        atEpochMs: this.observationTransport === 'spool' ? monotonicNowEpochMs() : Date.now(),
      };
      await this.queueSummary(session, session.pendingEnd);
      const newerReply = (session.lastAssistantMessage ?? '') !== session.pendingEnd.reply;
      session.pendingEnd = undefined;
      await this.updateContext(session, watch);
      // A turn that came in while this end was retried still has its own end to come.
      if (newerReply) return;
    }
    session.pendingTools?.clear();
    const key = this.getSessionKey(watch, session.sessionId);
    this.sessions.delete(key);
    this.lastAssistantMessages.delete(key);
  }

  private async queueSummary(session: SessionState, end: { reply: string; atEpochMs: number }): Promise<void> {
    if (this.observationTransport === 'spool') {
      try {
        spoolHookEvent('summarize', {
          contentSessionId: session.sessionId,
          platformSource: session.platformSource,
          lastAssistantMessage: end.reply,
          ...(session.cwd ? { cwd: session.cwd } : {}),
        }, end.atEpochMs);
      } catch (error) {
        throw new TranscriptSpoolError(session.sessionId, error);
      }
      return;
    }
    let accepted = false;
    try {
      await ingestSummarize({
        contentSessionId: session.sessionId,
        lastAssistantMessage: end.reply,
        platformSource: session.platformSource,
        ...(session.cwd ? { cwd: session.cwd } : {}),
        // Without a time a private turn's reply is filed under the last public
        // prompt. Not the row's time: public prompts are stamped when the worker
        // records them, which for an old transcript is long after the row.
        enqueuedAtEpochMs: end.atEpochMs,
      }, undefined, { markHandedOff: () => { accepted = true; } });
    } catch (error) {
      if (accepted) {
        logger.warn('TRANSCRIPT', 'Summary accepted before generator kick failed', {
          sessionId: session.sessionId,
        }, error instanceof Error ? error : undefined);
        return;
      }
      throw new TranscriptSummaryError(session.sessionId, error);
    }
  }

  private async updateContext(session: SessionState, watch: WatchTarget): Promise<void> {
    if (!watch.context) return;
    if (watch.context.mode !== 'agents') return;
    if (shouldSuppressNativeCodexAgentsContext(watch)) return;

    const workerReady = await ensureWorkerRunning();
    if (!workerReady) return;

    const cwd = session.cwd ?? watch.workspace;
    if (!cwd) return;

    const context = await getProjectContextAsync(cwd);
    const projectsQuery = projectsQueryString(context.allProjects);

    const contextUrl = `/api/context/inject?${projectsQuery}&platformSource=${encodeURIComponent(session.platformSource)}`;
    const agentsPath = expandHomePath(watch.context.path ?? `${cwd}/AGENTS.md`);

    const resolvedAgentsPath = path.resolve(agentsPath);
    const allowedRoots = [path.resolve(cwd), path.resolve(DATA_DIR)];
    const isPathSafe = allowedRoots.some(root => resolvedAgentsPath.startsWith(root + path.sep) || resolvedAgentsPath === root);
    if (!isPathSafe) {
      logger.warn('SECURITY', 'Rejected path traversal attempt in watch.context.path', {
        original: watch.context.path,
        resolved: resolvedAgentsPath,
        allowedRoots
      });
      return;
    }

    let response: Awaited<ReturnType<typeof workerHttpRequest>>;
    try {
      response = await workerHttpRequest(contextUrl);
    } catch (error: unknown) {
      logger.warn('TRANSCRIPT', 'Failed to fetch AGENTS.md context', {
        error: error instanceof Error ? error.message : String(error)
      });
      return;
    }

    if (!response.ok) return;

    const content = (await response.text()).trim();
    if (!content) return;

    writeAgentsMd(agentsPath, content);
    logger.debug('TRANSCRIPT', 'Updated AGENTS.md context', { agentsPath, watch: watch.name });
  }
}
