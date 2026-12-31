import { epochMs } from '../../shared/epoch-ms.js';
import { projectsQueryValues } from '../../shared/project-list.js';
import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import { executeWithWorkerFallback, isWorkerFallback } from '../../shared/worker-utils.js';
import { logger } from '../../utils/logger.js';
import { parseJsonArray, formatTime, formatDate, formatHeaderDateTime, compactTime } from '../../shared/timeline-formatting.js';
import { realpathSync, statSync } from 'fs';
import path from 'path';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { getProjectContextWithRoot } from '../../utils/project-name.js';
import { claimFileContextInjection } from './file-context-dedupe.js';
import { memorySearchHandler } from './memory-search.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { resolveRuntimeContext } from '../../services/hooks/runtime-selector.js';

const FILE_CONTEXT_MIN_BYTES = 1_500;
const FETCH_LOOKAHEAD_LIMIT = 40;
const DISPLAY_LIMIT = 15;
const MAX_FILE_CONTEXT_PATHS = 10;
export const MAX_FILE_CONTEXT_CHARS = 8_000;

export const FILE_CONTEXT_WORKER_BUDGET_MS = 3_000;

const TYPE_ICONS: Record<string, string> = {
  decision: '\u2696\uFE0F',
  bugfix: '\uD83D\uDD34',
  feature: '\uD83D\uDFE3',
  refactor: '\uD83D\uDD04',
  discovery: '\uD83D\uDD35',
  change: '\u2705',
  security_alert: '\uD83D\uDEA8',
  security_note: '\uD83D\uDD10',
  sensitive: '\uD83E\uDD2B',
};


interface ObservationRow {
  id: number;
  memory_session_id: string;
  title: string | null;
  type: string;
  created_at_epoch: number;
  files_read: string | null;
  files_modified: string | null;
  metadata?: string | null;
}

/** An imported review ruling stays true after the file changes, so a newer file does not hide it. */
function isStandingRuling(obs: ObservationRow): boolean {
  if (obs.type !== 'decision' || !obs.metadata) return false;
  try {
    return (JSON.parse(obs.metadata) as { source?: unknown }).source === 'github-review';
  } catch {
    return false;
  }
}

function deduplicateObservations(
  observations: ObservationRow[],
  targetPath: string,
  displayLimit: number
): ObservationRow[] {
  const seenSessions = new Set<string>();
  const dedupedBySession: ObservationRow[] = [];
  for (const obs of observations) {
    // Notes written by hand all share one session per project; each is its own note, not a repeat of the last.
    const sessionKey = obs.memory_session_id && !obs.memory_session_id.startsWith('manual-') ? obs.memory_session_id : `no-session-${obs.id}`;
    if (!seenSessions.has(sessionKey)) {
      seenSessions.add(sessionKey);
      dedupedBySession.push(obs);
    }
  }

  const scored = dedupedBySession.map(obs => {
    const filesRead = parseJsonArray(obs.files_read);
    const filesModified = parseJsonArray(obs.files_modified);
    const totalFiles = filesRead.length + filesModified.length;
    const normalizedTarget = targetPath.replace(/\\/g, '/');
    const inModified = filesModified.some(f => f.replace(/\\/g, '/') === normalizedTarget);

    let specificityScore = 0;
    if (inModified) specificityScore += 2;
    if (totalFiles <= 3) specificityScore += 2;
    else if (totalFiles <= 8) specificityScore += 1;

    return { obs, specificityScore };
  });

  scored.sort((a, b) => b.specificityScore - a.specificityScore);

  return scored.slice(0, displayLimit).map(s => s.obs);
}

const REPL_INNER_TOOL_USE_ID_PREFIXES = ['repl_', 'toolu_cc_'];

/** Whether this event is a tool call a Code Mode REPL script made. */
export function isReplInnerToolCall(input: Pick<NormalizedHookInput, 'platform' | 'toolUseId'>): boolean {
  const { toolUseId } = input;
  return input.platform === 'claude-code'
    && typeof toolUseId === 'string'
    && REPL_INNER_TOOL_USE_ID_PREFIXES.some(prefix => toolUseId.startsWith(prefix));
}

interface FileObservationHistory {
  filePath: string;
  absolutePath: string;
  relativePath: string;
  newestObservationMs: number;
  displayedObservations: ObservationRow[];
}

function escapePathForHint(filePath: string): string {
  return filePath.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function formatObservationTimeline(observationsOldestFirst: ObservationRow[]): string[] {
  const lines: string[] = [];
  let currentDay: string | null = null;
  for (const obs of observationsOldestFirst) {
    const day = formatDate(epochMs(obs.created_at_epoch));
    if (day !== currentDay) {
      lines.push(`### ${day}`);
      currentDay = day;
    }
    const title = (obs.title || 'Untitled').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    const icon = TYPE_ICONS[obs.type] || '\u2753';
    const time = compactTime(formatTime(epochMs(obs.created_at_epoch)));
    lines.push(`${obs.id} ${time} ${icon} ${title}`);
  }
  return lines;
}

function formatFileContextTimeline(history: FileObservationHistory): string {
  const safePath = escapePathForHint(history.filePath);
  return [
    `Current: ${formatHeaderDateTime()}`,
    `This file has prior observations — supplementary context follows. The Read result below is the full requested section.`,
    `- **Need details on a past observation?** get_observations([IDs]) — ~300 tokens each.`,
    `- **Need a structural map first?** smart_outline("${safePath}") — line numbers only, cheaper than re-reading.`,
    ...formatObservationTimeline(history.displayedObservations),
  ].join('\n');
}

export const fileContextHandler: EventHandler = {
  async execute(input: NormalizedHookInput): Promise<HookResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        buildFileContext(input, controller.signal),
        new Promise<HookResult>(resolve => {
          timer = setTimeout(() => {
            controller.abort();
            resolve({ continue: true, suppressOutput: true });
          }, FILE_CONTEXT_WORKER_BUDGET_MS);
        }),
      ]);
    } catch (error) {
      logger.debug('HOOK', 'File context unavailable, continuing Read unchanged', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { continue: true, suppressOutput: true };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  },
};

function additionalFileContext(text: string): HookResult {
  const closingTag = '\n</memindex-retrieved-data>';
  const suffix = text.endsWith(closingTag) ? closingTag : '';
  const body = suffix ? text.slice(0, -suffix.length) : text;
  let context = body.slice(0, MAX_FILE_CONTEXT_CHARS - suffix.length);
  if (/[\uD800-\uDBFF]$/.test(context)) context = context.slice(0, -1);
  context += suffix;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: context } };
}

async function buildFileContext(input: NormalizedHookInput, signal: AbortSignal): Promise<HookResult> {
  const memoryContext = await memorySearchHandler.execute(input);
  if (signal.aborted) return { continue: true, suppressOutput: true };
  if (memoryContext.hookSpecificOutput?.additionalContext) {
    return additionalFileContext(memoryContext.hookSpecificOutput.additionalContext);
  }
  if (input.agentId) {
    logger.debug('HOOK', 'Skipping file context: subagent context detected', {
      sessionId: input.sessionId,
      agentId: input.agentId,
      agentType: input.agentType
    });
    return { continue: true, suppressOutput: true };
  }
  // A REPL helper's whole-file Read (REPL edit()/write() use one) is not a
  // model Read of the file and its result is not returned to the model.
  // Skip the timeline lookup.
  if (isReplInnerToolCall(input)) {
    logger.debug('HOOK', 'Skipping file context: Code Mode REPL inner tool call', {
      sessionId: input.sessionId,
      toolUseId: input.toolUseId,
    });
    return { continue: true, suppressOutput: true };
  }

  const toolInput = input.toolInput as Record<string, unknown> | undefined;
  const filePaths = Array.isArray(toolInput?.filePaths)
    ? (toolInput.filePaths as unknown[]).filter((p): p is string => typeof p === 'string').slice(0, MAX_FILE_CONTEXT_PATHS)
    : [];
  const filePath = toolInput?.file_path as string | undefined;
  const candidatePaths = filePaths.length > 0 ? filePaths : (filePath ? [filePath] : []);

  if (candidatePaths.length === 0) {
    return { continue: true, suppressOutput: true };
  }

  if (input.cwd && !shouldTrackProject(input.cwd)) {
    logger.debug('HOOK', 'Project excluded from tracking, skipping file context', { cwd: input.cwd });
    return { continue: true, suppressOutput: true };
  }

  if (resolveRuntimeContext().runtime === 'server') {
    logger.debug('HOOK', 'Server runtime: skipping worker file-context lookup', { cwd: input.cwd });
    return { continue: true, suppressOutput: true };
  }

  const lookupResults = await Promise.allSettled(
    candidatePaths.map(candidatePath => lookupFileObservationHistory(input, candidatePath))
  );
  const histories: FileObservationHistory[] = [];

  lookupResults.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      if (result.value) histories.push(result.value);
      return;
    }
    logger.debug('HOOK', 'File context timeline lookup failed, skipping path', {
      filePath: candidatePaths[index],
      error: result.reason instanceof Error ? result.reason.message : String(result.reason),
    });
  });

  if (signal.aborted) return { continue: true, suppressOutput: true };

  const timelines: string[] = [];
  const separator = '\n\n---\n\n';
  let contextLength = 0;
  for (const history of histories) {
    const separatorLength = timelines.length ? separator.length : 0;
    const remaining = MAX_FILE_CONTEXT_CHARS - contextLength - separatorLength;
    if (remaining <= 0) break;
    const timeline = formatFileContextTimeline(history);
    if (timeline.length > remaining) continue;
    if (!claimFileContextInjection(input.sessionId, history.absolutePath, history.newestObservationMs)) {
      logger.debug('HOOK', 'File context already surfaced this session, skipping re-injection', {
        filePath: history.relativePath,
        sessionId: input.sessionId,
        newestObservationMs: history.newestObservationMs,
      });
      continue;
    }
    timelines.push(timeline);
    contextLength += separatorLength + timeline.length;
  }

  if (timelines.length === 0) {
    return { continue: true, suppressOutput: true };
  }

  return additionalFileContext(timelines.join(separator));
}

async function lookupFileObservationHistory(
  input: NormalizedHookInput,
  filePath: string,
): Promise<FileObservationHistory | null> {
  let fileMtimeMs = 0;
  let resolvedFilePath: string | undefined;
  try {
    const statPath = path.isAbsolute(filePath)
      ? filePath
      : path.resolve(input.cwd || process.cwd(), filePath);
    const stat = statSync(statPath);
    if (!stat.isFile() || stat.size < FILE_CONTEXT_MIN_BYTES) {
      return null;
    }
    resolvedFilePath = realpathSync(statPath);
    fileMtimeMs = stat.mtimeMs;
  } catch (err) {
    if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    logger.debug('HOOK', 'File stat failed: attempting supplementary history', { error: err instanceof Error ? err.message : String(err) });
  }

  const { context, repoRoot } = getProjectContextWithRoot(input.cwd);
  const cwd = input.cwd || process.cwd();
  const absolutePath = path.resolve(cwd, filePath);
  const relativePath = path.relative(cwd, absolutePath).split(path.sep).join("/");

  const projectRelativePaths = repoRoot
    ? [absolutePath, resolvedFilePath ?? absolutePath]
      .map(candidate => path.relative(repoRoot, candidate).split(path.sep).join('/'))
      .filter(candidate => candidate && candidate !== '..' && !candidate.startsWith('../') && !path.isAbsolute(candidate))
    : [];
  const candidateQueryPaths = Array.from(new Set([
    absolutePath.split(path.sep).join("/"),
    relativePath,
    ...projectRelativePaths,
  ].filter(Boolean)));
  const queryParams = new URLSearchParams();
  for (const candidate of candidateQueryPaths) {
    queryParams.append('path', candidate);
  }
  if (context.allProjects.length > 0) {
    for (const value of projectsQueryValues(context.allProjects)) {
      queryParams.append('projects', value);
    }
  }
  queryParams.set('limit', String(FETCH_LOOKAHEAD_LIMIT));
  queryParams.set('platformSource', normalizePlatformSource(input.platform));

  const result = await executeWithWorkerFallback<{ observations: ObservationRow[]; count: number }>(
    `/api/observations/by-file?${queryParams.toString()}`,
    'GET',
    undefined,
    { timeoutMs: FILE_CONTEXT_WORKER_BUDGET_MS },
  );
  if (isWorkerFallback(result)) {
    return null;
  }
  if (!result || !Array.isArray((result as any).observations)) {
    logger.warn('HOOK', 'File context query returned malformed body, skipping', { filePath });
    return null;
  }
  const data = result;

  if (!data.observations || data.observations.length === 0) {
    return null;
  }

  let observations = data.observations;
  if (fileMtimeMs > 0 && fileMtimeMs >= Math.max(...observations.map(o => epochMs(o.created_at_epoch)))) {
    // The file changed after these notes were written, so they describe an older version. Review rulings still hold.
    observations = observations.filter(isStandingRuling);
    if (observations.length === 0) {
      logger.debug('HOOK', 'File modified since last observation, skipping context injection', { filePath: relativePath });
      return null;
    }
  }
  const newestObservationMs = Math.max(...observations.map(o => epochMs(o.created_at_epoch)));

  const displayedObservations = deduplicateObservations(observations, relativePath, DISPLAY_LIMIT)
    .sort((a, b) => epochMs(a.created_at_epoch) - epochMs(b.created_at_epoch));

  return { filePath, absolutePath, relativePath, newestObservationMs, displayedObservations };
}
