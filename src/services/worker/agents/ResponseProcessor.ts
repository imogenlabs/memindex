
import { logger } from '../../../utils/logger.js';
import { hasStorableTitle } from '../../sqlite/observations/store.js';
import { hasSummaryProgress } from './summary-content.js';
import { maskXmlLiteralMarkup, parseAgentXml, OBSERVATION_OPEN_TAG, OBSERVATION_BLOCK, SUMMARY_BLOCK, type ParsedObservation, type ParsedSummary } from '../../../sdk/parser.js';
import {
  classifyObserverOutput,
  isRateLimitedObserverOutput,
  isAnthropicVerificationHoldObserverOutput,
  isAuthFailureObserverOutput,
  isContextOverflowObserverOutput,
  isOrgDisabledSubscriptionObserverOutput,
  isQuotaLimitedObserverOutput,
  isTransportFailureObserverOutput,
  previewOutput,
} from '../../../sdk/output-classifier.js';
import { updateCursorContextForProject } from '../../integrations/CursorHooksInstaller.js';
import { updateFolderClaudeMdFiles } from '../../../utils/claude-md-utils.js';
import { getWorkerPort } from '../../../shared/worker-utils.js';
import { recordObserverFailure, recordObserverSuccess } from '../../../shared/observer-health.js';
import { clearQuotaCooldown, routeAroundUnservableProviderIfLoaded, syncObserverHealthQuotaCooldown } from '../../../shared/quota-cooldown.js';
import { recycleObserverConversation } from '../session/recycle-conversation.js';
import { clearRejectedOutput, recordRejectedOutput } from '../session/OutputRecovery.js';
import { isClaimedBatchOutOfPaidSends } from '../paid-send-budget.js';
import { SettingsDefaultsManager } from '../../../shared/SettingsDefaultsManager.js';
import { noteBranchAt } from '../../../shared/event-branch.js';
import { providerNameFor } from '../../../shared/note-writer-switches.js';
import { USER_SETTINGS_PATH } from '../../../shared/paths.js';
import type { ActiveSession, PendingMessage } from '../../worker-types.js';
import type { DatabaseManager } from '../DatabaseManager.js';
import type { SessionManager } from '../SessionManager.js';
import type { WorkerRef, StorageResult } from './types.js';
import { broadcastObservation, broadcastSummary } from './ObservationBroadcaster.js';
import { telemetryBuffer } from '../../telemetry/buffer.js';
import { logChromaWriteFailure } from '../search/errors.js';

type ObservationFileEvidenceMessage = Pick<PendingMessage, 'type' | 'tool_name' | 'tool_input' | 'tool_response'>;

export interface ObservationFileEvidence {
  files_read: string[];
  files_modified: string[];
}

const READ_TOOL_NAMES = new Set(['Read']);
const WRITE_TOOL_NAMES = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'write_file']);
const PATCH_TOOL_NAMES = new Set(['apply_patch']);

export function extractObservationFileEvidence(messages: ReadonlyArray<ObservationFileEvidenceMessage>): ObservationFileEvidence {
  const filesRead: string[] = [];
  const filesModified: string[] = [];
  const seenRead = new Set<string>();
  const seenModified = new Set<string>();

  for (const message of messages) {
    if (message.type !== 'observation') {
      continue;
    }

    const toolName = typeof message.tool_name === 'string' ? message.tool_name : '';
    if (!toolName) {
      continue;
    }

    // A denied, failed or timed-out call changed nothing, so the paths in its
    // input are not evidence of a read or an edit. Cursor's postToolUseFailure
    // reports failures this way (#5371).
    if (toolResponseIndicatesError(message.tool_response)) {
      continue;
    }

    if (READ_TOOL_NAMES.has(toolName)) {
      for (const filePath of extractPathsFromToolInput(message.tool_input, 'read')) {
        pushUnique(seenRead, filesRead, filePath);
      }
    }

    if (WRITE_TOOL_NAMES.has(toolName)) {
      for (const filePath of extractPathsFromToolInput(message.tool_input, 'write', toolName)) {
        pushUnique(seenModified, filesModified, filePath);
      }
    }

    if (PATCH_TOOL_NAMES.has(toolName)) {
      for (const filePath of extractPatchPaths(message.tool_input)) {
        pushUnique(seenModified, filesModified, filePath);
      }
    }
  }

  return {
    files_read: filesRead,
    files_modified: filesModified,
  };
}

/**
 * True when a tool response is marked as an error rather than a result.
 * Pending messages store tool_response as text (ingest JSON.stringify()s it),
 * so a JSON-string response is parsed the same way tool_input is.
 */
function toolResponseIndicatesError(toolResponse: unknown): boolean {
  const record = maybeParseObject(toolResponse);
  return record !== null && (record.is_error === true || record.isError === true);
}

function pushUnique(seen: Set<string>, output: string[], filePath: string): void {
  if (!seen.has(filePath)) {
    seen.add(filePath);
    output.push(filePath);
  }
}

function normalizePathValue(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  return value.trim() ? value : null;
}

function maybeParseObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed || !(trimmed.startsWith('{') || trimmed.startsWith('['))) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function extractPathsFromToolInput(
  toolInput: unknown,
  mode: 'read' | 'write',
  toolName?: string
): string[] {
  const input = maybeParseObject(toolInput);
  if (!input) {
    return [];
  }

  const paths: string[] = [];
  const directFields = mode === 'read'
    ? ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'filePaths']
    : ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'path', 'filePaths'];

  for (const field of directFields) {
    const value = input[field];
    if (Array.isArray(value)) {
      for (const entry of value) {
        const path = normalizePathValue(entry);
        if (path) {
          paths.push(path);
        }
      }
      continue;
    }

    const path = normalizePathValue(value);
    if (path) {
      paths.push(path);
    }
  }

  if (mode === 'write') {
    const edits = input.edits;
    if (Array.isArray(edits)) {
      for (const edit of edits) {
        if (!edit || typeof edit !== 'object') {
          continue;
        }
        const record = edit as Record<string, unknown>;
        for (const field of ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'path']) {
          const path = normalizePathValue(record[field]);
          if (path) {
            paths.push(path);
          }
        }
        const patch = normalizePathValue(record.patch);
        if (patch && toolName === 'apply_patch') {
          paths.push(...extractPatchPaths(patch));
        }
      }
    }
  }

  return dedupeStable(paths);
}

function extractPatchPaths(toolInput: unknown): string[] {
  const input = maybeParseObject(toolInput);
  if (!input) {
    return typeof toolInput === 'string' ? parsePatchFiles(toolInput) : [];
  }

  const patches: string[] = [];
  for (const field of ['patch', 'command']) {
    const patch = normalizePathValue(input[field]);
    if (patch) {
      patches.push(patch);
    }
  }

  const edits = input.edits;
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      if (typeof edit === 'string') {
        patches.push(edit);
        continue;
      }
      if (!edit || typeof edit !== 'object') {
        continue;
      }
      const record = edit as Record<string, unknown>;
      const nestedPatch = normalizePathValue(record.patch);
      if (nestedPatch) {
        patches.push(nestedPatch);
      }
    }
  }

  return dedupeStable(patches.flatMap(parsePatchFiles));
}

function parsePatchFiles(patch: string): string[] {
  const files: string[] = [];
  let customPatch = false;
  let oldLines = 0;
  let newLines = 0;
  for (const line of patch.split(/\r?\n/)) {
    // Unified hunks can contain header-shaped context and +/- content. Count
    // their lines so a later file header is still recognized without treating
    // an added "++ b/path" line as another modified file.
    // A `diff --git` line always starts a new file, so overstated hunk counts
    // from a model-written diff cannot swallow the next file's headers.
    if (line.startsWith('diff --git ')) {
      oldLines = 0;
      newLines = 0;
    }
    if (oldLines > 0 || newLines > 0) {
      // An empty line is a context line whose single leading space was
      // stripped by an editor or model.
      const context = line === '' || line.startsWith(' ');
      if (context || line.startsWith('-')) oldLines--;
      if (context || line.startsWith('+')) newLines--;
      continue;
    }
    if (line === '*** Begin Patch') {
      customPatch = true;
      continue;
    }
    const customHeader = line.match(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/);
    if (customHeader) {
      customPatch = true;
      files.push(customHeader[1].trim());
      continue;
    }
    if (line === '*** End Patch') {
      customPatch = false;
      continue;
    }
    // Custom patch body lines use a leading space, + or -. Their file
    // directives start in column zero; +++ is never a header in this format.
    if (customPatch) continue;
    const hunk = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
    if (hunk) {
      oldLines = Number(hunk[1] ?? 1);
      newLines = Number(hunk[2] ?? 1);
      continue;
    }
    if (line.startsWith('+++ ')) {
      const filePath = line.slice(4).replace(/^b\//, '').trim();
      if (filePath && filePath !== '/dev/null') {
        files.push(filePath);
      }
    }
  }
  return dedupeStable(files);
}

function dedupeStable(values: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    deduped.push(value);
  }
  return deduped;
}

function sanitizeObservationFiles(
  observations: ParsedObservation[],
  fileEvidence: ObservationFileEvidence
): ParsedObservation[] {
  return observations.map(obs => ({
    ...obs,
    files_read: mergeFileLists(fileEvidence.files_read, obs.files_read),
    files_modified: fileEvidence.files_modified,
  }));
}

function mergeFileLists(primary: string[], secondary: string[]): string[] {
  return dedupeStable([...primary, ...secondary]);
}

export interface ResponseContext {
  project: string;
  promptNumber: number;
  pendingAgentId: string | null;
  pendingAgentType: string | null;
}

export function snapshotResponseContext(session: ActiveSession): ResponseContext {
  return {
    project: session.project,
    promptNumber: session.lastPromptNumber,
    pendingAgentId: session.pendingAgentId ?? null,
    pendingAgentType: session.pendingAgentType ?? null,
  };
}

const MAX_CONSECUTIVE_SCHEMA_DRIFTS = 3;

function correctSchemaDrift(
  session: ActiveSession,
  text: string,
  observations: ParsedObservation[],
  driftedTags: string[],
  agentName: string,
): void {
  session.consecutiveSchemaDrifts = (session.consecutiveSchemaDrifts ?? 0) + 1;
  const history = session.conversationHistory;
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].role === 'assistant' && history[index].content === text) {
      history[index] = { role: 'assistant', content: observations.map(renderObservationXml).join('\n') };
      break;
    }
  }
  session.observerSchemaReminder = true;
  logger.warn('PARSER', `${agentName} reply used tags outside the observation schema; stored the salvaged rows and corrected the turn`, {
    sessionId: session.sessionDbId,
    driftedTags,
    consecutiveSchemaDrifts: session.consecutiveSchemaDrifts,
  });

  if (session.consecutiveSchemaDrifts >= MAX_CONSECUTIVE_SCHEMA_DRIFTS) {
    logger.error('PARSER', `${agentName} drifted off the observation schema ${session.consecutiveSchemaDrifts} times in a row; starting a fresh generation`, {
      sessionId: session.sessionDbId,
      driftedTags,
    });
    session.consecutiveSchemaDrifts = 0;
    session.abortReason = 'drift:observer_schema';
    try {
      session.abortController.abort();
    } catch {
    }
  }
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderObservationXml(observation: ParsedObservation): string {
  const field = (name: string, value: string | null) =>
    value ? `  <${name}>${escapeXmlText(value)}</${name}>` : null;
  const list = (wrapper: string, element: string, values: string[]) =>
    values.length > 0
      ? `  <${wrapper}>${values.map(value => `<${element}>${escapeXmlText(value)}</${element}>`).join('')}</${wrapper}>`
      : null;
  return [
    '<observation>',
    field('type', observation.type),
    field('title', observation.title),
    field('subtitle', observation.subtitle),
    list('facts', 'fact', observation.facts),
    field('narrative', observation.narrative),
    list('concepts', 'concept', observation.concepts),
    list('files_read', 'file', observation.files_read),
    list('files_modified', 'file', observation.files_modified),
    '</observation>',
  ].filter((line): line is string => line !== null).join('\n');
}

export function takeObserverSchemaReminder(session: ActiveSession): boolean {
  const remind = session.observerSchemaReminder === true;
  session.observerSchemaReminder = false;
  return remind;
}

function clearDebtForAnsweredWork(session: ActiveSession): void {
  if (session.lastGeneratorSource === 'init') return;
  session.consecutiveContextOverflows = 0;
  session.consecutiveResponseStalls = 0;
  session.consecutiveSdkStreamExits = 0;
  session.consecutiveRateLimitResumes = 0;
}

/** finish_reason values that mean the reply hit its output-token cap (OpenAI-style and Gemini). */
export function isOutputCapFinishReason(finishReason: string | null | undefined): boolean {
  const reason = (finishReason ?? '').trim().toLowerCase();
  return reason === 'length' || reason === 'max_tokens';
}

/**
 * Whether the reply ends in an `<observation>` the parser cannot store. Every
 * whole block the parser reads is removed first, using its own matches
 * (parseAgentXml: observations, the summary, a skip_summary), so an
 * `<observation>` written inside a block's content (CDATA, prose about the
 * format) is not mistaken for an unfinished block. Any opening left has no
 * close after it, so it begins the cut-off tail.
 */
export function hasUnfinishedObservationBlock(text: string): boolean {
  const outsideWholeBlocks = maskXmlLiteralMarkup(text)
    .replace(new RegExp(OBSERVATION_BLOCK.source, 'gi'), '')
    .replace(new RegExp(SUMMARY_BLOCK.source, 'gi'), '')
    .replace(/<skip_summary(?:\s+reason="[^"]*")?\s*\/>/gi, '');
  return OBSERVATION_OPEN_TAG.test(outsideWholeBlocks);
}

// A valid reply proves the provider is serving even when it stores no memory.
// Codex clears its own admitted breaker so a concurrent slot cannot erase a newer failure.
function releaseQuotaBreaker(session: ActiveSession): void {
  if (session.currentProvider === 'codex') {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    syncObserverHealthQuotaCooldown(Date.now(), undefined, providerNameFor(settings, session.platformSource) === 'codex' ? 'codex' : undefined);
  } else if (session.currentProvider) {
    clearQuotaCooldown(session.currentProvider);
  }
}

/** End an answered turn without a memory row, preserving its source evidence. */
async function confirmWithoutStorage(
  session: ActiveSession,
  sessionManager: SessionManager,
  worker: WorkerRef | undefined,
  outcome: 'skipped' | 'discarded',
): Promise<void> {
  session.lastSummaryStored = false;
  session.pendingAgentId = null;
  session.pendingAgentType = null;
  // MemIndex records durable tool dispositions and clears only the claimed
  // batch here. A disposition failure never buys another inference request.
  await sessionManager.confirmClaimedMessages(session.sessionDbId, outcome);
  session.earliestPendingTimestamp = null;
  worker?.broadcastProcessingStatus?.();
}

export async function processAgentResponse(
  text: string,
  session: ActiveSession,
  dbManager: DatabaseManager,
  sessionManager: SessionManager,
  worker: WorkerRef | undefined,
  discoveryTokens: number,
  originalTimestamp: number | null,
  agentName: string,
  projectRoot?: string,
  modelId?: string,
  responseContext?: ResponseContext,
  emptyOutputReason?: string
): Promise<StorageResult | null> {
  const processingStartedAt = Date.now();
  session.lastGeneratorActivity = Date.now();
  const context = responseContext ?? snapshotResponseContext(session);
  const finishReason = session.lastFinishReason ?? null;
  session.lastFinishReason = null;

  const isRejectionProse =
    !!text &&
    (isContextOverflowObserverOutput(text) ||
      isQuotaLimitedObserverOutput(text) ||
      isRateLimitedObserverOutput(text) ||
      isAnthropicVerificationHoldObserverOutput(text) ||
      isAuthFailureObserverOutput(text) ||
      isTransportFailureObserverOutput(text));

  if (text && !isRejectionProse) {
    session.conversationHistory.push({ role: 'assistant', content: text });
  }

  const parsed = parseAgentXml(text, session.contentSessionId);

  const providerName =
    session.currentProvider ??
    ({ SDK: 'claude', Gemini: 'gemini', OpenRouter: 'openrouter' } as Record<string, string>)[agentName] ??
    'claude';

  if (!parsed.valid) {
    if (isContextOverflowObserverOutput(text)) {
      await recycleObserverConversation(
        session,
        sessionManager,
        worker,
        'refused',
        `${agentName} refused the prompt as too long: ${previewOutput(text)}`,
      );
      return null;
    }

    if (isQuotaLimitedObserverOutput(text)) {
      logger.warn('PARSER', `${agentName} returned quota-limit prose — pausing generator and preserving queued batch`, {
        sessionId: session.sessionDbId,
        outputClass: 'prose',
        preview: previewOutput(text),
      });

      await sessionManager.resetProcessingToPending(session.sessionDbId);
      session.abortReason = 'quota:observer_text';
      try {
        session.abortController.abort();
      } catch {
      }
      worker?.broadcastProcessingStatus?.();
      return null;
    }

    if (isRateLimitedObserverOutput(text) || isAnthropicVerificationHoldObserverOutput(text)) {
      const verificationHold = isAnthropicVerificationHoldObserverOutput(text);
      await sessionManager.resetProcessingToPending(session.sessionDbId);
      session.abortReason = verificationHold ? 'auth:observer_verification_hold' : 'rate_limit:observer_text';
      session.abortController.abort();
      worker?.broadcastProcessingStatus?.();
      if (verificationHold) {
        worker?.recordAiInteraction?.({ success: false, error: 'unauthenticated', provider: providerName });
        // The verification URL includes an account identifier, so omit the response preview.
        logger.error('PARSER', `${agentName} refused: Claude account verification is required; queued batch preserved`, {
          sessionId: session.sessionDbId, outputClass: 'prose', remediation: 'anthropic_verification_portal',
        });
      } else {
        logger.warn('PARSER', `${agentName} returned a rate-limit reply; queued batch preserved`, {
          sessionId: session.sessionDbId, outputClass: 'prose',
        });
      }
      return null;
    }

    if (isAuthFailureObserverOutput(text)) {
      const orgDisabledSubscription = isOrgDisabledSubscriptionObserverOutput(text);
      await sessionManager.resetProcessingToPending(session.sessionDbId);
      session.abortReason = orgDisabledSubscription ? 'auth:observer_org_policy' : 'auth:observer_text';
      try {
        session.abortController.abort();
      } catch {
      }
      worker?.broadcastProcessingStatus?.();
      worker?.recordAiInteraction?.({ success: false, error: 'unauthenticated', provider: providerName });
      logger.error('PARSER', orgDisabledSubscription
        ? `${agentName} refused: the organization has disabled Claude subscription access; queued batch preserved`
        : `${agentName} authentication failed; run /login to preserve queued batch`, {
        sessionId: session.sessionDbId,
        outputClass: 'prose',
        remediation: orgDisabledSubscription ? 'api_key_or_admin' : '/login',
        preview: previewOutput(text),
      });
      return null;
    }

    if (isTransportFailureObserverOutput(text)) {
      await sessionManager.resetProcessingToPending(session.sessionDbId);
      session.abortReason = 'transport:observer_text';
      try {
        session.abortController.abort();
      } catch {
      }
      worker?.broadcastProcessingStatus?.();
      logger.error('PARSER', `${agentName} could not reach the provider; queued batch preserved for retry`, {
        sessionId: session.sessionDbId,
        outputClass: 'transport',
        preview: previewOutput(text),
      });
      return null;
    }

    const outputClass = classifyObserverOutput(text);
    const preview = previewOutput(text);
    clearDebtForAnsweredWork(session);
    const replyDiagnostics = {
      ...(finishReason ? { finishReason, truncated: isOutputCapFinishReason(finishReason) } : {}),
      ...(outputClass === 'idle' && emptyOutputReason ? { emptyOutputReason } : {}),
    };

    const answersQueuedWork = session.lastGeneratorSource !== 'init' && session.claimedMessageIds.length > 0;
    const paidSendsExhausted = answersQueuedWork && isClaimedBatchOutOfPaidSends(session);
    if (answersQueuedWork && !paidSendsExhausted && recordRejectedOutput(session) === 'retry') {
      logger.warn('PARSER', `${agentName} returned non-XML ${outputClass} response — asking for the queued batch again in a fresh generation`, {
        sessionId: session.sessionDbId,
        outputClass,
        preview,
        ...replyDiagnostics,
      });
      await sessionManager.resetProcessingToPending(session.sessionDbId);
      session.abortReason = `output_retry:${outputClass}`;
      try {
        session.abortController.abort();
      } catch {
      }
      worker?.broadcastProcessingStatus?.();
      return null;
    }

    if (answersQueuedWork) {
      clearRejectedOutput(session);
      const fallback = session.currentProvider
        ? routeAroundUnservableProviderIfLoaded(
          session.currentProvider,
          `The observer gave no usable output for a queued batch in two tries (${outputClass})`,
          'unavailable',
          session.observerProfile,
        )
        : null;
      if (fallback !== null) {
        logger.warn('PARSER', `${agentName} returned non-XML ${outputClass} response and the queued batch has no paid send left — not sending it again; new activity goes to the ${fallback} fallback`, {
          sessionId: session.sessionDbId,
          outputClass,
          preview,
          ...replyDiagnostics,
        });
        await sessionManager.resetProcessingToPending(session.sessionDbId);
        session.abortReason = `output_retry:${outputClass}`;
        try {
          session.abortController.abort();
        } catch {
        }
        worker?.broadcastProcessingStatus?.();
        return null;
      }
      if (paidSendsExhausted) {
        logger.error('PARSER', `${agentName} returned non-XML ${outputClass} response and the queued batch has no paid send left — parking it`, {
          sessionId: session.sessionDbId,
          outputClass,
          preview,
          ...replyDiagnostics,
        });
        recordObserverFailure(providerName, `The observer gave no usable output for a queued batch with no paid send left (${outputClass}); the batch was parked`);
        if (typeof sessionManager.parkBatchOnSpentPaidSendBudget === 'function') {
          await sessionManager.resetProcessingToPending(session.sessionDbId);
          sessionManager.parkBatchOnSpentPaidSendBudget(session);
          session.earliestPendingTimestamp = null;
          worker?.broadcastProcessingStatus?.();
          return null;
        }
      } else {
        logger.error('PARSER', `${agentName} returned non-XML ${outputClass} response and the queued batch has no try left — dropping it`, {
          sessionId: session.sessionDbId,
          outputClass,
          preview,
          ...replyDiagnostics,
        });
        recordObserverFailure(providerName, `The observer gave no usable output for a queued batch in two tries (${outputClass}); the batch was dropped`);
      }
    } else {
      logger.warn('PARSER', `${agentName} returned non-XML ${outputClass} response to a prompt with no queued batch`, {
        sessionId: session.sessionDbId,
        outputClass,
        preview,
        ...replyDiagnostics,
        consecutiveContextOverflows: session.consecutiveContextOverflows,
      });
    }
    await sessionManager.confirmClaimedMessages(session.sessionDbId);
    session.earliestPendingTimestamp = null;
    return null;
  }

  if (session.lastGeneratorSource === 'init') {
    logger.debug('PARSER', `${agentName} answered the init prompt with XML; nothing to store before tool evidence`, {
      sessionId: session.sessionDbId,
    });
    return null;
  }

  // A reply cut off at the output-token cap can still hold complete blocks.
  // They are stored, but the unfinished tail is lost, so say so: hitting the
  // cap is never silent. A provider that reports no finish reason (the Claude
  // SDK path) still shows a cut reply as an <observation> with no close.
  const hasUnfinishedBlock = hasUnfinishedObservationBlock(text);
  if (isOutputCapFinishReason(finishReason) || hasUnfinishedBlock) {
    logger.error('PARSER', `${agentName} reply was cut off; storing its complete blocks, the unfinished tail is lost. Raise MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS if this repeats`, {
      sessionId: session.sessionDbId,
      finishReason,
      completeObservations: parsed.observations.length,
      hasUnfinishedObservationBlock: hasUnfinishedBlock,
      hasSummary: parsed.summary !== null,
    });
  }

  clearRejectedOutput(session);
  clearDebtForAnsweredWork(session);

  // This reply answered the request. Rejecting its storage must not enter
  // invalid-XML recovery or wait for a memory identity and spend again.
  if (parsed.summary && !parsed.summary.skipped && !hasSummaryProgress(text)) {
    logger.warn('PARSER', 'Summary has no progress content; not storing or retrying the answered batch', {
      sessionId: session.sessionDbId,
      reason: 'missing_progress_content',
      ...(finishReason ? { finishReason, truncated: isOutputCapFinishReason(finishReason) } : {}),
    });
    await confirmWithoutStorage(session, sessionManager, worker, 'discarded');
    return null;
  }

  if (!session.memorySessionId) {
    if (parsed.summary?.skipped) {
      session.lastSummaryStored = false;
      const toolUseIds = sessionManager.getClaimedMessages(session.sessionDbId)
        .map(message => message.toolUseId).filter((id): id is string => typeof id === 'string' && id.length > 0);
      if (toolUseIds.length) dbManager.getSessionStore().markCommittedToolUses({
        platformSource: session.platformSource, contentSessionId: session.contentSessionId, toolUseIds,
      });
      await confirmWithoutStorage(session, sessionManager, worker, 'skipped');
      releaseQuotaBreaker(session);
      return null;
    }
    logger.warn('SDK', 'memorySessionId not yet captured; deferring storage until next round', {
      sessionId: session.sessionDbId
    });
    await sessionManager.resetProcessingToPending(session.sessionDbId);
    return null;
  }

  const { observations, summary } = parsed;
  const claimedMessages = sessionManager.getClaimedMessages(session.sessionDbId);
  const claimedToolUseIds = Array.from(new Set(
    claimedMessages
      .map(message => message.toolUseId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
  ));

  const fileEvidence = extractObservationFileEvidence(claimedMessages);
  const sanitizedObservations = sanitizeObservationFiles(observations, fileEvidence);
  const summaryForStore = attachObservationFilesToSummary(
    normalizeSummaryForStorage(summary),
    [
      {
        files_read: fileEvidence.files_read,
        files_modified: fileEvidence.files_modified,
      },
      ...sanitizedObservations,
    ]
  );

  const sessionStore = dbManager.getSessionStore();
  const registeredMemorySessionId =
    sessionStore.ensureMemorySessionIdRegistered(session.sessionDbId, session.memorySessionId, getWorkerPort())
    || session.memorySessionId;

  logger.info('DB', `STORING | sessionDbId=${session.sessionDbId} | memorySessionId=${registeredMemorySessionId} | obsCount=${sanitizedObservations.length} | hasSummary=${!!summaryForStore}`, {
    sessionId: session.sessionDbId,
    memorySessionId: registeredMemorySessionId
  });

  const storableObservations = sanitizedObservations.filter(obs => hasStorableTitle(obs.title));
  if (storableObservations.length < sanitizedObservations.length) {
    logger.debug('DB', 'Dropped observations without a title before storage', {
      sessionId: session.sessionDbId,
      dropped: sanitizedObservations.length - storableObservations.length,
    });
  }
  const labeledObservations = storableObservations.map(obs => ({
    ...obs,
    agent_type: context.pendingAgentType,
    agent_id: context.pendingAgentId
  }));

  let result: ReturnType<typeof sessionStore.storeObservations>;
  const summaryJobKeys = claimedMessages.flatMap(message => message.summaryJobKey ? [message.summaryJobKey] : []);
  const branch = await branchOfSession(sessionStore, session.sessionDbId, originalTimestamp ?? Date.now());
  try {
    const write = () => sessionStore.storeObservations(
      registeredMemorySessionId,
      context.project,
      labeledObservations,
      summaryForStore,
      context.promptNumber,
      discoveryTokens,
      originalTimestamp ?? undefined,
      modelId,
      { branch,
        committedToolUses: claimedToolUseIds.length ? { platformSource: session.platformSource,
          contentSessionId: session.contentSessionId, toolUseIds: claimedToolUseIds } : undefined,
      }
    );
    result = summaryJobKeys.length
      ? sessionManager.getSummaryJobStore()!.storeResult(summaryJobKeys, write, summary?.skipped === true)
      : write();
  } finally {
    session.pendingAgentId = null;
    session.pendingAgentType = null;
  }

  logger.info('DB', `STORED | sessionDbId=${session.sessionDbId} | memorySessionId=${registeredMemorySessionId} | obsCount=${result.observationIds.length} | obsIds=[${result.observationIds.join(',')}] | summaryId=${result.summaryId || 'none'}`, {
    sessionId: session.sessionDbId,
    memorySessionId: registeredMemorySessionId
  });

  await sessionManager.confirmClaimedMessages(session.sessionDbId,
    result.summaryId !== null ? 'stored' : summary?.skipped ? 'skipped' : 'discarded');
  session.earliestPendingTimestamp = null;
  worker?.broadcastProcessingStatus?.();

  if (parsed.schemaDrift) {
    correctSchemaDrift(session, text, labeledObservations, parsed.schemaDrift, agentName);
  } else {
    session.consecutiveSchemaDrifts = 0;
  }

  worker?.recordAiInteraction?.({ success: true, provider: providerName });

  session.lastSummaryStored = result.summaryId !== null;

  const linkObservationId = firstStoredObservationId(result);
  if (claimedToolUseIds.length > 0 && linkObservationId !== undefined) {
    try {
      const linked = sessionStore.linkToolUsesToObservation({
        contentSessionId: session.contentSessionId,
        platformSource: session.platformSource,
        toolUseIds: claimedToolUseIds,
        observationId: linkObservationId,
        memorySessionId: registeredMemorySessionId,
      });
      logger.debug('DB', `TOOL_USES_LINKED | sessionDbId=${session.sessionDbId} | rows=${linked} | observationId=${linkObservationId}`, {
        sessionId: session.sessionDbId
      });
    } catch (error) {
      logger.warn('DB', 'tool_uses observation link failed', {
        sessionId: session.sessionDbId,
        observationId: linkObservationId,
      }, error instanceof Error ? error : new Error(String(error)));
    }
  }

  if (result.observationIds.length > 0 || result.summaryId !== null) {
    recordObserverSuccess();
    releaseQuotaBreaker(session);
  } else if (parsed.summary?.skipped) {
    releaseQuotaBreaker(session);
  }

  const typeCounts: Record<string, number> = { bugfix: 0, discovery: 0, decision: 0, refactor: 0, other: 0 };
  for (const obs of labeledObservations) {
    const bucket = obs.type in typeCounts && obs.type !== 'other' ? obs.type : 'other';
    typeCounts[bucket]++;
  }
  const dominantType = (Object.entries(typeCounts) as Array<[string, number]>)
    .reduce((best, entry) => (entry[1] > best[1] ? entry : best), ['other', -1])[0];
  const usage = session.lastUsage;
  const compressionMs = session.lastPromptSentAt ? Date.now() - session.lastPromptSentAt : undefined;
  session.lastUsage = null;
  session.lastPromptSentAt = null;

  const compressionProps: Record<string, unknown> = {
    outcome: 'ok',
    duration_ms: Date.now() - processingStartedAt,
    count: result.observationIds.length,
    has_summary: session.lastSummaryStored,
    provider: providerName,
    model: typeof modelId === 'string' && modelId ? modelId : 'unknown',
    ide: session.platformSource,
    observed_model: session.observedModel,
    observed_billing: session.observedBilling,
    hook: session.lastGeneratorSource,
    endpoint_class: session.endpointClass,
    compression_ms: compressionMs,
    observation_type: labeledObservations.length > 0 ? dominantType : undefined,
    obs_type_bugfix: typeCounts.bugfix,
    obs_type_discovery: typeCounts.discovery,
    obs_type_decision: typeCounts.decision,
    obs_type_refactor: typeCounts.refactor,
    obs_type_other: typeCounts.other,
  };

  if (agentName === 'SDK') {
    if (session.pendingCompressionEvent) {
      telemetryBuffer.record('session_compressed', session.sessionDbId, session.pendingCompressionEvent);
    }
    session.pendingCompressionEvent = compressionProps;
  } else {
    telemetryBuffer.record('session_compressed', session.sessionDbId, {
      ...compressionProps,
      tokens_input: usage?.input,
      tokens_output: usage?.output,
      cost_usd: usage?.costUsd,
      compression_ratio:
        usage && usage.input > 0 && usage.output > 0
          ? Math.round((usage.input / usage.output) * 100) / 100
          : undefined,
    });
  }

  await syncAndBroadcastObservations(
    labeledObservations,
    result,
    session,
    context,
    dbManager,
    worker,
    agentName,
    registeredMemorySessionId,
    projectRoot
  );

  await syncAndBroadcastSummary(
    summary,
    summaryForStore,
    result,
    session,
    context,
    dbManager,
    worker,
    agentName,
    registeredMemorySessionId
  );

  return result;
}

function normalizeSummaryForStorage(summary: ParsedSummary | null): {
  request: string;
  investigated: string;
  learned: string;
  completed: string;
  next_steps: string;
  notes: string | null;
  files_read: string[];
  files_edited: string[];
} | null {
  if (!summary) return null;
  if (summary.skipped) return null;

  return {
    request: summary.request || '',
    investigated: summary.investigated || '',
    learned: summary.learned || '',
    completed: summary.completed || '',
    next_steps: summary.next_steps || '',
    notes: summary.notes,
    files_read: [],
    files_edited: [],
  };
}

export function attachObservationFilesToSummary(
  summary: {
    request: string;
    investigated: string;
    learned: string;
    completed: string;
    next_steps: string;
    notes: string | null;
    files_read?: string[];
    files_edited?: string[];
  } | null,
  observations: Array<{ files_read?: string[] | null; files_modified?: string[] | null }>
): {
  request: string;
  investigated: string;
  learned: string;
  completed: string;
  next_steps: string;
  notes: string | null;
  files_read: string[];
  files_edited: string[];
} | null {
  if (!summary) return null;
  const filesRead = dedupeStable([
    ...(summary.files_read ?? []),
    ...observations.flatMap((obs) => obs.files_read ?? []),
  ]);
  const filesEdited = dedupeStable([
    ...(summary.files_edited ?? []),
    ...observations.flatMap((obs) => obs.files_modified ?? []),
  ]);
  return {
    ...summary,
    files_read: filesRead,
    files_edited: filesEdited,
  };
}

function firstStoredObservationId(result: StorageResult): number | undefined {
  const freshIndex = result.mergedIntoExisting?.findIndex(merged => !merged) ?? 0;
  return result.observationIds[freshIndex >= 0 ? freshIndex : 0];
}

async function syncAndBroadcastObservations(
  observations: ParsedObservation[],
  result: StorageResult,
  session: ActiveSession,
  context: ResponseContext,
  dbManager: DatabaseManager,
  worker: WorkerRef | undefined,
  agentName: string,
  memorySessionId: string,
  projectRoot?: string
): Promise<void> {
  if (!memorySessionId) {
    return;
  }

  const handledObservationIds = new Set<number>();

  for (let observationIndex = 0; observationIndex < result.observationIds.length; observationIndex++) {
    const obsId = result.observationIds[observationIndex];
    if (result.mergedIntoExisting?.[observationIndex] || handledObservationIds.has(obsId)) continue;
    handledObservationIds.add(obsId);
    const obs = observations[observationIndex];
    if (!obs) {
      logger.warn('DB', `${agentName} storage returned observation id without matching parsed observation`, {
        sessionId: session.sessionDbId,
        obsId,
        observationIndex
      });
      continue;
    }
    const chromaStart = Date.now();

    dbManager.getChromaSync()?.syncObservation(
      obsId,
      memorySessionId,
      context.project,
      obs,
      context.promptNumber,
      result.createdAtEpoch,
      session.platformSource
    ).then(() => {
      const chromaDuration = Date.now() - chromaStart;
      logger.debug('CHROMA', 'Observation synced', {
        obsId,
        duration: `${chromaDuration}ms`,
        type: obs.type,
        title: obs.title || '(untitled)'
      });
    }).catch((error) => {
      logChromaWriteFailure('CHROMA', `${agentName} chroma sync failed, continuing without vector search`, {
        obsId,
        type: obs.type,
        title: obs.title || '(untitled)'
      }, error);
    });

    dbManager.getCloudSync()?.notify();

    broadcastObservation(worker, {
      id: obsId,
      memory_session_id: memorySessionId,
      session_id: session.contentSessionId,
      content_session_id: session.contentSessionId,
      platform_source: session.platformSource,
      type: obs.type,
      title: obs.title,
      subtitle: obs.subtitle,
      text: null,
      narrative: obs.narrative || null,
      facts: JSON.stringify(obs.facts || []),
      concepts: JSON.stringify(obs.concepts || []),
      files_read: JSON.stringify(obs.files_read || []),
      files_modified: JSON.stringify(obs.files_modified || []),
      project: context.project,
      prompt_number: context.promptNumber,
      created_at_epoch: result.createdAtEpoch
    });
  }

  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const settingValue: unknown = settings.MEMINDEX_FOLDER_CLAUDEMD_ENABLED;
  const folderClaudeMdEnabled = settingValue === 'true' || settingValue === true;

  if (folderClaudeMdEnabled) {
    const allFilePaths: string[] = [];
    for (const obs of observations) {
      allFilePaths.push(...(obs.files_modified || []));
      allFilePaths.push(...(obs.files_read || []));
    }

    if (allFilePaths.length > 0) {
      updateFolderClaudeMdFiles(
        allFilePaths,
        context.project,
        projectRoot
      ).catch(error => {
        logger.warn('FOLDER_INDEX', 'CLAUDE.md update failed (non-critical)', { project: context.project }, error as Error);
      });
    }
  }
}

async function syncAndBroadcastSummary(
  summary: ParsedSummary | null,
  summaryForStore: { request: string; investigated: string; learned: string; completed: string; next_steps: string; notes: string | null } | null,
  result: StorageResult,
  session: ActiveSession,
  context: ResponseContext,
  dbManager: DatabaseManager,
  worker: WorkerRef | undefined,
  agentName: string,
  memorySessionId: string
): Promise<void> {
  if (!summaryForStore || !result.summaryId) {
    return;
  }
  if (!memorySessionId) {
    return;
  }

  const chromaStart = Date.now();

  dbManager.getChromaSync()?.syncSummary(
    result.summaryId,
    memorySessionId,
    context.project,
    summaryForStore,
    context.promptNumber,
    result.createdAtEpoch,
    session.platformSource
  ).then(() => {
    const chromaDuration = Date.now() - chromaStart;
    logger.debug('CHROMA', 'Summary synced', {
      summaryId: result.summaryId,
      duration: `${chromaDuration}ms`,
      request: summaryForStore.request || '(no request)'
    });
  }).catch((error) => {
    logChromaWriteFailure('CHROMA', `${agentName} chroma sync failed, continuing without vector search`, {
      summaryId: result.summaryId,
      request: summaryForStore.request || '(no request)'
    }, error);
  });

  dbManager.getCloudSync()?.notify();

  broadcastSummary(worker, {
    id: result.summaryId,
    session_id: session.contentSessionId,
    platform_source: session.platformSource,
    request: summaryForStore!.request,
    investigated: summaryForStore!.investigated,
    learned: summaryForStore!.learned,
    completed: summaryForStore!.completed,
    next_steps: summaryForStore!.next_steps,
    notes: summaryForStore!.notes,
    project: context.project,
    prompt_number: context.promptNumber,
    created_at_epoch: result.createdAtEpoch
  });

  updateCursorContextForProject(context.project).catch(error => {
    logger.warn('CURSOR', 'Context update failed (non-critical)', { project: context.project }, error as Error);
  });
}

async function branchOfSession(
  store: { getSessionCwd(sessionDbId: number): string | null },
  sessionDbId: number,
  eventEpochMs: number,
): Promise<string | null> {
  try {
    return await noteBranchAt(store.getSessionCwd(sessionDbId), eventEpochMs);
  } catch (error) {
    logger.debug('DB', 'Could not read the session branch; saving the note without one', { sessionDbId }, error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}
