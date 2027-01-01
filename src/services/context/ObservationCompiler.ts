import { normalizePlatformSource } from '../../shared/platform-source.js';

import path from 'path';
import { existsSync } from 'fs';
import type { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { isPrivatePromptRow } from '../../shared/advisor-transcript.js';
import { findLastJsonlEntryBackward } from '../../shared/transcript-parser.js';
import { CLAUDE_CONFIG_DIR } from '../../shared/paths.js';
import { GLOBAL_PROJECT } from '../../shared/global-project.js';
import { mainAgentRowSql } from '../../shared/subagent-predicate.js';
import { poolSize, rankByStrength } from '../reinforcement/rank.js';
import type {
  ContextConfig,
  LocalObservation,
  LocalSessionSummary,
  Observation,
  SessionSummary,
  SummaryTimelineItem,
  TimelineItem,
  PriorMessages,
} from './types.js';
import { SUMMARY_LOOKAHEAD } from './types.js';
import { CONCEPT_ARRAY_JSON_SQL } from '../sqlite/constants/concept-array-sql.js';
import { projectReadKeys } from '../sqlite/project-read-keys.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';

type DatabaseOwner = { db: Database };

const OBSERVATION_SELECT = `
      o.id,
      o.memory_session_id,
      s.content_session_id,
      COALESCE(s.platform_source, 'claude') as platform_source,
      o.type,
      o.title,
      o.subtitle,
      o.narrative,
      o.facts,
      o.concepts,
      o.files_read,
      o.files_modified,
      o.discovery_tokens,
      o.created_at,
      ${asMs('o.created_at_epoch')} AS created_at_epoch,
      o.project
`;

// Each project key can match on `project` or `merged_into_project`. One
// `(project IN … OR merged_into_project IN …) ORDER BY … LIMIT n` makes SQLite
// fetch every matching row and sort them all. Instead take the newest `limit`
// rows per (column, key, epoch unit) from the v63 indexes, and keep the newest
// `limit` ids of the union. Separate seconds/milliseconds ranges retain indexed
// seeks: ordering by a normalization expression inside each key would sort all
// its history, while ordering only the raw value would discard newer seconds
// rows before the global LIMIT. Normalize the returned rows for the timeline.
const PROJECT_KEY_COLUMNS = ['project', 'merged_into_project'] as const;
const EPOCH_RANGES = [`>= ${MILLIS_EPOCH_FLOOR}`, `< ${MILLIS_EPOCH_FLOOR}`] as const;

// SQLite accepts at most 500 terms in a compound SELECT. Each key contributes
// one term per project column and epoch unit, so bound batches accordingly.
const PROJECT_KEYS_PER_QUERY = 125;

function newestUniqueRows<T extends { id: number; created_at_epoch: number }>(batches: T[][], limit: number): T[] {
  const rows = new Map<number, T>();
  for (const batch of batches) for (const row of batch) rows.set(row.id, row);
  return [...rows.values()].sort((a, b) => b.created_at_epoch - a.created_at_epoch || b.id - a.id).slice(0, limit);
}

function newestIdsSql(queries: string[]): string {
  return `
    SELECT id FROM (${queries.map(sql => `SELECT * FROM (${sql})`).join(' UNION ')})
    ORDER BY created_at_epoch DESC, id DESC
    LIMIT ?`;
}

function newestIdsPerProjectKeySql(
  alias: string,
  projectCount: number,
  perKeySql: (keyPredicate: string) => string,
): string {
  const parts: string[] = [];
  for (const column of PROJECT_KEY_COLUMNS) {
    for (let i = 0; i < projectCount; i++) {
      for (const range of EPOCH_RANGES) {
        parts.push(perKeySql(`${alias}.${column} COLLATE NOCASE = ? AND ${alias}.created_at_epoch ${range}`));
      }
    }
  }
  return newestIdsSql(parts);
}

export function queryObservationsMulti(
  db: DatabaseOwner,
  projects: string[],
  config: ContextConfig,
  platformSource?: string
): LocalObservation[] {
  const alpha = config.reinforcementAlpha ?? 0;
  const pool = queryObservationsNewest(db, config, {
    limit: poolSize(config.totalObservationCount, alpha),
    platformSource,
    projects,
    excludeSubagents: config.mainAgentOnly,
    withReinforcementDates: alpha > 0,
  });
  return rankByStrength(pool, config.totalObservationCount, alpha);
}

/**
 * Newest notes saved under the global project. They are manual saves with no
 * concepts, so the type/concept filter would drop every one of them, and they
 * belong to every agent, so the platform filter is skipped too.
 */
export function queryGlobalObservations(
  db: DatabaseOwner,
  config: ContextConfig,
  limit: number,
  excludeSubagents: boolean,
): LocalObservation[] {
  if (limit <= 0) return [];
  return queryObservationsNewest(db, config, {
    limit,
    projects: [GLOBAL_PROJECT],
    includeManualSaves: true,
    excludeSubagents,
  });
}

/**
 * Project notes first, one global note after every three, each list newest first.
 * The context budget trims from the end, so a trimmed panel keeps the same
 * project/global split instead of whichever side happens to be newer.
 */
export function mergeByShare(projectNotes: LocalObservation[], globalNotes: LocalObservation[]): LocalObservation[] {
  const projectIds = new Set(projectNotes.map(note => note.id));
  const globals = globalNotes.filter(note => !projectIds.has(note.id));
  if (globals.length === 0) return projectNotes;
  const merged: LocalObservation[] = [];
  let p = 0;
  let g = 0;
  while (p < projectNotes.length || g < globals.length) {
    for (let take = 0; take < 3 && p < projectNotes.length; take++) merged.push(projectNotes[p++]);
    if (g < globals.length) merged.push(globals[g++]);
  }
  return merged;
}

export function queryObservationsNewest(
  db: DatabaseOwner,
  config: ContextConfig,
  options: {
    limit: number;
    platformSource?: string;
    projects?: string[];
    includeManualSaves?: boolean;
    excludeSubagents?: boolean;
    withReinforcementDates?: boolean;
  }
): LocalObservation[] {
  const typeArray = Array.from(config.observationTypes);
  const typePlaceholders = typeArray.map(() => '?').join(',');
  const conceptArray = Array.from(config.observationConcepts);
  const conceptPlaceholders = conceptArray.map(() => '?').join(',');
  const projects = (options.projects ?? []).filter(project => project.trim().length > 0);
  // Only an omitted project filter requests the house feed. An explicit list
  // that resolves to no keys must not turn a project context into that feed.
  if (options.projects !== undefined && projects.length === 0) return [];
  if (projects.length > PROJECT_KEYS_PER_QUERY) {
    const batches: LocalObservation[][] = [];
    for (let offset = 0; offset < projects.length; offset += PROJECT_KEYS_PER_QUERY) {
      batches.push(queryObservationsNewest(db, config, { ...options, projects: projects.slice(offset, offset + PROJECT_KEYS_PER_QUERY) }));
    }
    return newestUniqueRows(batches, options.limit);
  }

  const manualClause = options.includeManualSaves
    ? `substr(o.memory_session_id, 1, 7) = 'manual-' OR`
    : '';

  const agentFilter = options.excludeSubagents ? `AND ${mainAgentRowSql('o')}` : '';

  const reinforcementColumn = options.withReinforcementDates ? ',\n      o.reinforcement_dates' : '';

  // Match the keyword reader: legacy concepts can be plain or JSON strings.
  // Normalize before json_each so malformed JSON cannot fail the whole query.
  const filterSql = `(? IS NULL OR s.platform_source = ?)
      ${agentFilter}
      AND (${manualClause} (
        type IN (${typePlaceholders})
        AND EXISTS (
          SELECT 1 FROM json_each(${CONCEPT_ARRAY_JSON_SQL})
          WHERE type = 'text' AND value IN (${conceptPlaceholders})
        )
      ))`;
  const filterParams = [
    options.platformSource ?? null,
    options.platformSource ?? null,
    ...typeArray,
    ...conceptArray,
  ];

  // The house feed needs the same bounded windows. Force the global recency
  // index: without statistics SQLite can prefer the type index and sort every
  // matching observation (including its potentially large narrative).
  const winnersSql = projects.length === 0
    ? newestIdsSql(EPOCH_RANGES.map(range => `
      SELECT o.id, ${asMs('o.created_at_epoch')} AS created_at_epoch
      FROM observations o INDEXED BY idx_observations_created
      LEFT JOIN sdk_sessions s ON o.memory_session_id = s.memory_session_id
      WHERE o.created_at_epoch ${range} AND ${filterSql}
      ORDER BY o.created_at_epoch DESC, o.id DESC
      LIMIT ?`))
    : newestIdsPerProjectKeySql('o', projects.length, keyPredicate => `
      SELECT o.id, ${asMs('o.created_at_epoch')} AS created_at_epoch
      FROM observations o
      LEFT JOIN sdk_sessions s ON o.memory_session_id = s.memory_session_id
      WHERE ${keyPredicate} AND ${filterSql}
      ORDER BY o.created_at_epoch DESC, o.id DESC
      LIMIT ?`);
  const candidateParams = projects.length === 0
    ? EPOCH_RANGES.flatMap(() => [...filterParams, options.limit])
    : PROJECT_KEY_COLUMNS.flatMap(() =>
      projects.flatMap(project => EPOCH_RANGES.flatMap(() => [project, ...filterParams, options.limit])));

  const statement = db.db.prepare(`
    SELECT
      ${OBSERVATION_SELECT}${reinforcementColumn}
    FROM (${winnersSql}) w
    JOIN observations o ON o.id = w.id
    LEFT JOIN sdk_sessions s ON o.memory_session_id = s.memory_session_id
    ORDER BY ${asMs('o.created_at_epoch')} DESC, o.id DESC
  `);
  try {
    return statement.all(...candidateParams, options.limit) as LocalObservation[];
  } finally {
    statement.finalize();
  }
}

/** The welcome hint is for a checkout with neither kind of timeline memory. */
export function hasContextMemory(
  db: DatabaseOwner,
  requestedProjects: string[],
  platformSource?: string,
  options?: { includeSummaries?: boolean },
): boolean {
  const projects = projectReadKeys(db.db, requestedProjects);
  if (projects.length === 0) return false;
  // Reuse the same bindings in each branch. An all-projects request may have
  // many keys, and the first matching row is enough.
  const projectParams = projects.map((_, index) => `?${index + 1}`).join(',');
  const sourceParam = `?${projects.length + 1}`;
  const tables = options?.includeSummaries === false ? ['observations'] : ['observations', 'session_summaries'];
  const branches = tables.map(table => `
    SELECT 1 FROM ${table} m
    LEFT JOIN sdk_sessions s ON m.memory_session_id = s.memory_session_id
    WHERE (m.project COLLATE NOCASE IN (${projectParams})
       OR m.merged_into_project COLLATE NOCASE IN (${projectParams}))
      AND (${sourceParam} IS NULL OR s.platform_source = ${sourceParam})`);
  const statement = db.db.prepare(`${branches.join(' UNION ALL ')} LIMIT 1`);
  try {
    return Boolean(statement.get(...projects, platformSource ?? null));
  } finally {
    statement.finalize();
  }
}

export function querySummariesMulti(
  db: DatabaseOwner,
  projects: string[],
  config: ContextConfig,
  platformSource?: string
): LocalSessionSummary[] {
  if (projects.length === 0) return [];
  const limit = config.sessionCount + SUMMARY_LOOKAHEAD;
  if (projects.length > PROJECT_KEYS_PER_QUERY) {
    const batches: LocalSessionSummary[][] = [];
    for (let offset = 0; offset < projects.length; offset += PROJECT_KEYS_PER_QUERY) {
      batches.push(querySummariesMulti(db, projects.slice(offset, offset + PROJECT_KEYS_PER_QUERY), config, platformSource));
    }
    return newestUniqueRows(batches, limit);
  }
  const platformParams = [platformSource ?? null, platformSource ?? null];

  const winnersSql = newestIdsPerProjectKeySql('ss', projects.length, keyPredicate => `
      SELECT ss.id, ${asMs('ss.created_at_epoch')} AS created_at_epoch
      FROM session_summaries ss
      LEFT JOIN sdk_sessions s ON ss.memory_session_id = s.memory_session_id
      WHERE ${keyPredicate} AND (? IS NULL OR s.platform_source = ?)
      ORDER BY ss.created_at_epoch DESC, ss.id DESC
      LIMIT ?`);
  const perKeyParams = PROJECT_KEY_COLUMNS.flatMap(() =>
    projects.flatMap(project => EPOCH_RANGES.flatMap(() => [project, ...platformParams, limit])));

  const statement = db.db.prepare(`
    SELECT
      ss.id,
      ss.memory_session_id,
      COALESCE(s.platform_source, 'claude') as platform_source,
      ss.request,
      ss.investigated,
      ss.learned,
      ss.completed,
      ss.next_steps,
      ss.notes,
      ss.created_at,
      ${asMs('ss.created_at_epoch')} AS created_at_epoch,
      ss.project
    FROM (${winnersSql}) w
    JOIN session_summaries ss ON ss.id = w.id
    LEFT JOIN sdk_sessions s ON ss.memory_session_id = s.memory_session_id
    ORDER BY ${asMs('ss.created_at_epoch')} DESC, ss.id DESC
  `);
  try {
    return statement.all(...perKeyParams, limit) as LocalSessionSummary[];
  } finally {
    statement.finalize();
  }
}

const CLAUDE_PROJECT_DIR_NAME_MAX_LENGTH = 200;

function claudeProjectDirNameHash(cwd: string): string {
  let hash = 0;
  for (let index = 0; index < cwd.length; index++) hash = ((hash << 5) - hash + cwd.charCodeAt(index)) | 0;
  return Math.abs(hash).toString(36);
}

export function cwdToDashed(cwd: string): string {
  const dashed = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  if (dashed.length <= CLAUDE_PROJECT_DIR_NAME_MAX_LENGTH) return dashed;
  return `${dashed.slice(0, CLAUDE_PROJECT_DIR_NAME_MAX_LENGTH)}-${claudeProjectDirNameHash(cwd)}`;
}

function assistantTextFromEntry(entry: any): string | undefined {
  if (entry?.type !== 'assistant' || !Array.isArray(entry.message?.content)) return undefined;
  let text = '';
  for (const block of entry.message.content) {
    if (block?.type === 'text' && typeof block.text === 'string') text += block.text;
  }
  // This text bypasses observation storage and comes from the host's raw
  // transcript, so apply the same privacy boundary as captured messages.
  text = stripMemoryTags(text).trim();
  return text || undefined;
}

export function extractPriorMessages(transcriptPath: string): PriorMessages {
  try {
    if (!existsSync(transcriptPath)) return { assistantMessage: '' };
    // SessionStart needs one reply, not an in-memory copy of a long session.
    // Reuse the chunked reader while keeping this path's text-only semantics
    // (no synthetic tool-only reply).
    // Hold the reply until its prompt is in view: a wholly private prompt's
    // turn leaves no memory, so its reply stays out too.
    let reply: string | undefined;
    findLastJsonlEntryBackward(transcriptPath, entry => {
      if (!reply) {
        reply = assistantTextFromEntry(entry);
        return undefined;
      }
      const isPrivate = isPrivatePromptRow(entry);
      if (isPrivate) reply = undefined;
      return isPrivate === false ? true : undefined;
    });
    return { assistantMessage: reply ?? '' };
  } catch (error) {
    if (error instanceof Error) {
      logger.failure('WORKER', 'Failed to extract prior messages from transcript', { transcriptPath }, error);
    } else {
      logger.warn('WORKER', 'Failed to extract prior messages from transcript', { transcriptPath, error: String(error) });
    }
    return { assistantMessage: '' };
  }
}

export function getPriorSessionMessages(
  observations: Observation[],
  config: ContextConfig,
  currentSessionId: string | undefined,
  cwd: string
): PriorMessages {
  if (!config.showLastMessage || observations.length === 0) {
    return { assistantMessage: '' };
  }

  // This reader resolves Claude Code's project JSONL layout. Other platforms'
  // host IDs are a different namespace, even in a mixed-source memory timeline.
  const priorSessionObs = observations.find(obs =>
    normalizePlatformSource(obs.platform_source) === 'claude' &&
    obs.memory_session_id !== currentSessionId && obs.content_session_id !== currentSessionId);
  if (!priorSessionObs) {
    return { assistantMessage: '' };
  }

  // The session id arrives from host payloads and synced rows and becomes a
  // path segment below, so refuse anything that can leave its directory.
  const priorSessionId = priorSessionObs.content_session_id ?? priorSessionObs.memory_session_id;
  if (typeof priorSessionId !== 'string' || !isSafeTranscriptSessionId(priorSessionId)) {
    return { assistantMessage: '' };
  }
  const dashedCwd = cwdToDashed(cwd);
  const transcriptPath = path.join(CLAUDE_CONFIG_DIR, 'projects', dashedCwd, `${priorSessionId}.jsonl`);
  return extractPriorMessages(transcriptPath);
}

function isSafeTranscriptSessionId(value: string): boolean {
  return value.length > 0
    && value !== '.'
    && value !== '..'
    && !value.includes('/')
    && !value.includes('\\')
    && !value.includes('\0');
}

export function prepareSummariesForTimeline(
  displaySummaries: SessionSummary[],
  allSummaries: SessionSummary[]
): SummaryTimelineItem[] {
  const mostRecentSummaryId = allSummaries[0]?.id;

  return displaySummaries.map((summary, i) => {
    const olderSummary = i === 0 ? null : allSummaries[i + 1];
    return {
      ...summary,
      displayEpoch: olderSummary ? olderSummary.created_at_epoch : summary.created_at_epoch,
      displayTime: olderSummary ? olderSummary.created_at : summary.created_at,
      shouldShowLink: summary.id !== mostRecentSummaryId
    };
  });
}

export function buildTimeline(
  observations: Observation[],
  summaries: SummaryTimelineItem[]
): TimelineItem[] {
  // storeObservations() stamps one turn's rows with a single epoch, so the
  // epoch does not order them. They arrive newest first, or in score order
  // when reinforcement ranking chose them. SQLite ids count up in stored
  // order. A server row's id is a UUID and nothing on the row gives its
  // place in the turn, so those keep the reverse of the order they were read in.
  const oldestFirst = [...observations].reverse().sort((a, b) =>
    a.created_at_epoch - b.created_at_epoch
    || (typeof a.id === 'number' && typeof b.id === 'number' ? a.id - b.id : 0));
  const timeline: TimelineItem[] = [
    ...oldestFirst.map(obs => ({ type: 'observation' as const, data: obs })),
    ...[...summaries].reverse().map(summary => ({ type: 'summary' as const, data: summary }))
  ];

  timeline.sort((a, b) => {
    const aEpoch = a.type === 'observation' ? a.data.created_at_epoch : a.data.displayEpoch;
    const bEpoch = b.type === 'observation' ? b.data.created_at_epoch : b.data.displayEpoch;
    return aEpoch - bEpoch;
  });

  return timeline;
}

export function getFullObservationIds(observations: Observation[], count: number): Set<Observation['id']> {
  return new Set(
    observations
      .slice(0, count)
      .map(obs => obs.id)
  );
}
