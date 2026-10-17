/**
 * Renders a session's bottle from what is on disk and writes it whole.
 *
 * The sources: the session's Claude Code transcript (when it still exists)
 * and what MemIndex stored for the session, reached through the session row
 * (`sdk_sessions`, keyed by Claude Code's session id, which compaction does
 * not change). Observations and summaries hang off the row's
 * memory_session_id, prompts off its id.
 *
 * The file is a cache, never a source of truth: it is rebuilt from scratch on
 * every render and replaced with an atomic rename, so a reader sees the old
 * record or the new one, and two renders at once just leave one equally valid
 * copy.
 */
import { existsSync, mkdirSync, readdirSync } from 'fs';
import { basename, join } from 'path';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { CLAUDE_CONFIG_DIR } from '../../shared/paths.js';
import { writeFileAtomic } from '../../shared/atomic-json.js';
import { bottlePathFor, bottlesDir } from '../../shared/bottle-files.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { cwdToDashed } from '../context/ObservationCompiler.js';
import { readTranscriptConversation, type TranscriptConversation } from './transcript-turns.js';
import {
  renderBottle,
  type BottleMode,
  type BottleObservation,
  type BottlePrompt,
  type BottleSummary,
} from './BottleRenderer.js';

export interface RenderBottleRequest {
  contentSessionId: string;
  /** From the hook. Must name `<contentSessionId>.jsonl`; the route checks. */
  transcriptPath?: string;
  platformSource?: string;
  cwd?: string;
  /** Resume only: render only when Claude Code has compacted this session. */
  requireCompaction?: boolean;
}

export type RenderBottleOutcome =
  | {
      status: 'rendered';
      bottlePath: string;
      mode: BottleMode;
      lineCount: number;
      /**
       * First line (1-based) of the part Claude should read first: the whole
       * file (1) when it fits BOTTLE_FIRST_READ_CHARS, else the last lines that do.
       */
      tailStartLine: number;
      currentTask: string | null;
    }
  | { status: 'skipped'; reason: 'nothing_to_render' | 'not_compacted' };

export interface RenderBottleOptions {
  dataDir?: string;
  claudeConfigDir?: string;
  nowMs?: number;
}

interface SessionRow {
  id: number;
  memory_session_id: string | null;
  project: string | null;
  started_at_epoch: number | null;
}

/**
 * How much of the record Claude is asked to read straight after a compaction
 * (about 15,000 tokens). Reading a marathon session's whole record would fill
 * the context it just got back, compact again, and start the same read over;
 * older parts are read only when needed.
 */
export const BOTTLE_FIRST_READ_CHARS = 60_000;

/**
 * The first line of the longest tail of `lines` that fits `budget` characters
 * (1-based). The tail always reaches back to the last line with content, even
 * when that line alone is over budget, so the read never lands on just the
 * closing separator.
 */
export function tailStartLine(lines: string[], budget: number = BOTTLE_FIRST_READ_CHARS): number {
  let lastContent = lines.length - 1;
  while (lastContent > 0 && (!lines[lastContent].trim() || lines[lastContent].trim() === '---')) lastContent--;
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    used += lines[i].length + 1;
    if (used > budget) return Math.min(i + 2, lastContent + 1);
  }
  return 1;
}

/** Bottles hold the conversation word for word: readable by this user only. */
const BOTTLE_FILE_MODE = 0o600;

/**
 * The session's transcript: the path the hook gave when it exists, else
 * Claude Code's own layout, `projects/<dashed cwd>/<session>.jsonl`, else any
 * project folder holding that session's file.
 */
export function findTranscript(request: RenderBottleRequest, claudeConfigDir: string = CLAUDE_CONFIG_DIR): string | null {
  const fileName = `${request.contentSessionId}.jsonl`;
  if (request.transcriptPath && basename(request.transcriptPath) === fileName && existsSync(request.transcriptPath)) {
    return request.transcriptPath;
  }
  const projectsDir = join(claudeConfigDir, 'projects');
  if (request.cwd) {
    const conventional = join(projectsDir, cwdToDashed(request.cwd), fileName);
    if (existsSync(conventional)) return conventional;
  }
  let projectDirs: string[];
  try {
    projectDirs = readdirSync(projectsDir);
  } catch {
    return null;
  }
  for (const dir of projectDirs) {
    const candidate = join(projectsDir, dir, fileName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function findSessionRow(store: SessionStore, contentSessionId: string, platformSource: string): SessionRow | null {
  return store.db.prepare(`
    SELECT id, memory_session_id, project, started_at_epoch
    FROM sdk_sessions
    WHERE content_session_id = ?
      AND COALESCE(NULLIF(platform_source, ''), ?) = ?
    LIMIT 1
  `).get(contentSessionId, DEFAULT_PLATFORM_SOURCE, platformSource) as SessionRow | null;
}

function loadPrompts(store: SessionStore, contentSessionId: string, sessionDbId: number | null): BottlePrompt[] {
  const rows = store.db.prepare(`
    SELECT prompt_number, prompt_text, created_at_epoch
    FROM user_prompts
    WHERE session_db_id = ? OR (session_db_id IS NULL AND content_session_id = ?)
    ORDER BY prompt_number ASC, created_at_epoch ASC
  `).all(sessionDbId ?? -1, contentSessionId) as Array<{ prompt_number: number; prompt_text: string; created_at_epoch: number }>;
  return rows.map(row => ({ promptNumber: row.prompt_number, text: row.prompt_text, createdAtEpoch: row.created_at_epoch }));
}

function loadObservations(store: SessionStore, memorySessionId: string | null): BottleObservation[] {
  if (!memorySessionId) return [];
  const rows = store.db.prepare(`
    SELECT id, prompt_number, type, title, subtitle, narrative, created_at_epoch
    FROM observations
    WHERE memory_session_id = ?
    ORDER BY created_at_epoch ASC, id ASC
  `).all(memorySessionId) as Array<{
    id: number; prompt_number: number | null; type: string; title: string | null;
    subtitle: string | null; narrative: string | null; created_at_epoch: number;
  }>;
  return rows.map(row => ({
    id: row.id,
    promptNumber: row.prompt_number ?? null,
    type: row.type,
    title: row.title,
    subtitle: row.subtitle,
    narrative: row.narrative,
    createdAtEpoch: row.created_at_epoch,
  }));
}

function loadSummaries(store: SessionStore, memorySessionId: string | null): BottleSummary[] {
  if (!memorySessionId) return [];
  const rows = store.db.prepare(`
    SELECT prompt_number, request, investigated, learned, completed, next_steps, notes, created_at_epoch
    FROM session_summaries
    WHERE memory_session_id = ?
    ORDER BY created_at_epoch ASC, id ASC
  `).all(memorySessionId) as Array<{
    prompt_number: number | null; request: string | null; investigated: string | null; learned: string | null;
    completed: string | null; next_steps: string | null; notes: string | null; created_at_epoch: number;
  }>;
  return rows.map(row => ({
    promptNumber: row.prompt_number ?? null,
    request: row.request,
    investigated: row.investigated,
    learned: row.learned,
    completed: row.completed,
    nextSteps: row.next_steps,
    notes: row.notes,
    createdAtEpoch: row.created_at_epoch,
  }));
}

export async function renderBottleForSession(
  store: SessionStore,
  request: RenderBottleRequest,
  options: RenderBottleOptions = {},
): Promise<RenderBottleOutcome> {
  const transcriptPath = findTranscript(request, options.claudeConfigDir);
  let transcript: TranscriptConversation | null = null;
  if (transcriptPath) {
    transcript = await readTranscriptConversation(transcriptPath);
  }
  // A resumed session that was never compacted is restored in full by Claude
  // Code; pointing it at a record of what it already holds only costs tokens.
  // A bottle already on disk is proof of an earlier compaction too, for when
  // the transcript cannot be read.
  const bottlePath = bottlePathFor(request.contentSessionId, options.dataDir);
  if (request.requireCompaction && !transcript?.compacted && !existsSync(bottlePath)) {
    return { status: 'skipped', reason: 'not_compacted' };
  }

  const platformSource = normalizePlatformSource(request.platformSource ?? DEFAULT_PLATFORM_SOURCE);
  const session = findSessionRow(store, request.contentSessionId, platformSource);
  const rendered = renderBottle({
    contentSessionId: request.contentSessionId,
    project: session?.project ?? null,
    cwd: transcript?.cwd ?? request.cwd ?? null,
    startedAtEpoch: transcript?.startedAtMs ?? session?.started_at_epoch ?? null,
    transcript,
    prompts: loadPrompts(store, request.contentSessionId, session?.id ?? null),
    observations: loadObservations(store, session?.memory_session_id ?? null),
    summaries: loadSummaries(store, session?.memory_session_id ?? null),
    renderedAtEpoch: options.nowMs ?? Date.now(),
  });
  if (!rendered) return { status: 'skipped', reason: 'nothing_to_render' };

  mkdirSync(bottlesDir(options.dataDir), { recursive: true, mode: 0o700 });
  writeFileAtomic(bottlePath, rendered.markdown, { mode: BOTTLE_FILE_MODE });
  const lines = rendered.markdown.split('\n');
  return {
    status: 'rendered',
    bottlePath,
    mode: rendered.mode,
    lineCount: lines.length,
    tailStartLine: tailStartLine(lines),
    currentTask: rendered.currentTask,
  };
}
