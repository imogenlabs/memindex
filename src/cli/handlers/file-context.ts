// IO discipline (see src/shared/hook-io.ts): this handler is PURE. It returns a
// HookResult and MUST NOT call process.stderr.write / process.stdout.write /
// console.* / process.exit. logger.* calls are DIAGNOSTIC; thrown errors are
// caught by hookCommand, logged, and answered with a no-op (never exit 2).
import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import { executeWithWorkerFallback, isWorkerFallback } from '../../shared/worker-utils.js';
import { logger } from '../../utils/logger.js';
import { parseJsonArray, formatTime, formatDate, formatHeaderDateTime } from '../../shared/timeline-formatting.js';
import { statSync } from 'fs';
import path from 'path';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { getProjectContext } from '../../utils/project-name.js';
import { claimFileContextInjection } from './file-context-dedupe.js';
import { memorySearchHandler } from './memory-search.js';
import { resolveRuntimeContext } from '../../services/hooks/runtime-selector.js';

/** Below this, reading the file costs about what its timeline would. */
const FILE_CONTEXT_MIN_BYTES = 1_500;
const FETCH_LOOKAHEAD_LIMIT = 40;
const DISPLAY_LIMIT = 15;
const MAX_FILE_CONTEXT_PATHS = 10;
export const MAX_FILE_CONTEXT_CHARS = 8_000;

// One deadline covers memory search and file history, including response bodies.
export const FILE_CONTEXT_WORKER_BUDGET_MS = 3_000;

const TYPE_ICONS: Record<string, string> = {
  decision: '\u2696\uFE0F',
  bugfix: '\uD83D\uDD34',
  feature: '\uD83D\uDFE3',
  refactor: '\uD83D\uDD04',
  discovery: '\uD83D\uDD35',
  change: '\u2705',
};

function compactTime(timeStr: string): string {
  return timeStr.toLowerCase().replace(' am', 'a').replace(' pm', 'p');
}

interface ObservationRow {
  id: number;
  memory_session_id: string;
  title: string | null;
  type: string;
  created_at_epoch: number;
  files_read: string | null;
  files_modified: string | null;
}

function deduplicateObservations(
  observations: ObservationRow[],
  targetPath: string,
  displayLimit: number
): ObservationRow[] {
  const seenSessions = new Set<string>();
  const dedupedBySession: ObservationRow[] = [];
  for (const obs of observations) {
    const sessionKey = obs.memory_session_id ?? `no-session-${obs.id}`;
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

interface FileObservationHistory {
  /** The path as the tool input spelled it; the routing hints quote it back. */
  filePath: string;
  /** Canonical absolute path used for timeline deduplication. */
  absolutePath: string;
  relativePath: string;
  newestObservationMs: number;
  /** Deduped and ranked down to DISPLAY_LIMIT, then ordered oldest first for display. */
  displayedObservations: ObservationRow[];
}

/** Escapes a path for the quoted tool-call hints (backslashes, quotes, newlines). */
function escapePathForHint(filePath: string): string {
  return filePath.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/**
 * Day-grouped history: `### <day>`, then one
 * `<id> <time> <icon> <title>` line per observation. Expects oldest-first rows.
 */
function formatObservationTimeline(observationsOldestFirst: ObservationRow[]): string[] {
  const lines: string[] = [];
  let currentDay: string | null = null;
  for (const obs of observationsOldestFirst) {
    const day = formatDate(obs.created_at_epoch);
    if (day !== currentDay) {
      lines.push(`### ${day}`);
      currentDay = day;
    }
    const title = (obs.title || 'Untitled').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    const icon = TYPE_ICONS[obs.type] || '\u2753';
    const time = compactTime(formatTime(obs.created_at_epoch));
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
  // Only supplementary context crosses this boundary. Never set a permission
  // decision (even 'allow' bypasses prompts) or return replacement tool input.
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

  // #4558 — the by-file lookup is a worker-only route, and calling it lazy-spawns
  // a local worker (and creates its DB). In server runtime there is no local
  // worker by design, so skip file context like summarize/session-end do.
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

  // A timed-out lookup may settle after the Read has proceeded. Do not claim
  // its timeline: the agent never received that discarded context.
  if (signal.aborted) return { continue: true, suppressOutput: true };

  const timelines: string[] = [];
  const separator = '\n\n---\n\n';
  let contextLength = 0;
  for (const history of histories) {
    const separatorLength = timelines.length ? separator.length : 0;
    const remaining = MAX_FILE_CONTEXT_CHARS - contextLength - separatorLength;
    if (remaining <= 0) break;
    const timeline = formatFileContextTimeline(history);
    // Only claim complete timelines. A sliced timeline may omit observation
    // rows, so claiming it would suppress history the agent has never seen.
    if (timeline.length > remaining) continue;
    // #3480 — skip re-injecting the same still-valid timeline for a file already
    // surfaced this session; re-inject only once a newer observation has landed.
    // Claimed last, after every other reason to bail out, so a suppressed
    // injection never burns the claim — and claiming IS recording, so two
    // concurrent Reads of this file cannot both inject.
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
  try {
    const statPath = path.isAbsolute(filePath)
      ? filePath
      : path.resolve(input.cwd || process.cwd(), filePath);
    const stat = statSync(statPath);
    if (!stat.isFile() || stat.size < FILE_CONTEXT_MIN_BYTES) {
      return null;
    }
    fileMtimeMs = stat.mtimeMs;
  } catch (err) {
    if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    logger.debug('HOOK', 'File stat failed: attempting supplementary history', { error: err instanceof Error ? err.message : String(err) });
  }

  const context = getProjectContext(input.cwd);
  const cwd = input.cwd || process.cwd();
  // path.resolve normalizes dot-segments (`a/../b` -> `b`) for BOTH absolute and
  // relative inputs, so `/p/src/../src/f.ts` and `/p/src/f.ts` collapse to one
  // canonical dedupe key instead of two. It ignores `cwd` when `filePath` is
  // already absolute, so absolute inputs are still honored verbatim (minus the
  // redundant `.`/`..` segments).
  const absolutePath = path.resolve(cwd, filePath);
  const relativePath = path.relative(cwd, absolutePath).split(path.sep).join("/");

  // #2691 — PostToolUse stores whatever path form the observer recorded
  // (absolute tool-input path, or project-root-relative per the prompt). The
  // PreToolUse:Read query previously sent ONLY the cwd-relative form, so it
  // never matched absolute-path storage. Send both candidate forms (forward-
  // slashed, de-duped) as repeated `path` params so the key matches across
  // both events regardless of how the path was stored.
  const candidateQueryPaths = Array.from(new Set([
    absolutePath.split(path.sep).join("/"),
    relativePath,
  ].filter(Boolean)));
  const queryParams = new URLSearchParams();
  for (const candidate of candidateQueryPaths) {
    queryParams.append('path', candidate);
  }
  if (context.allProjects.length > 0) {
    queryParams.set('projects', context.allProjects.join(','));
  }
  queryParams.set('limit', String(FETCH_LOOKAHEAD_LIMIT));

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

  const newestObservationMs = Math.max(...data.observations.map(o => o.created_at_epoch));

  if (fileMtimeMs > 0 && fileMtimeMs >= newestObservationMs) {
    logger.debug('HOOK', 'File modified since last observation, skipping context injection', {
      filePath: relativePath,
      fileMtimeMs,
      newestObservationMs,
    });
    return null;
  }

  // Never empty: the `observations.length === 0` guard above already returned,
  // and deduplicateObservations only ever drops same-session duplicates and
  // truncates to DISPLAY_LIMIT, so at least one row always survives.
  const displayedObservations = deduplicateObservations(data.observations, relativePath, DISPLAY_LIMIT)
    .sort((a, b) => a.created_at_epoch - b.created_at_epoch);

  return { filePath, absolutePath, relativePath, newestObservationMs, displayedObservations };
}
