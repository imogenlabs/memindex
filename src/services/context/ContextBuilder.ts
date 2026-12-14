
import path from 'path';
import { homedir } from 'os';
import { existsSync, unlinkSync } from 'fs';
import type { Database } from 'bun:sqlite';
import { DB_PATH } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { getProjectContextAsync } from '../../utils/project-name.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { SQLITE_BUSY_TIMEOUT_MS, openReaderDatabase } from '../sqlite/connection.js';
import { projectReadKeys } from '../sqlite/project-read-keys.js';
import { GLOBAL_PROJECT, globalNotesCap } from '../../shared/global-project.js';

import type { ContextInput, ContextConfig, Observation, SessionSummary, BranchPanel } from './types.js';
import { colors } from './types.js';
import { loadContextConfig } from './ContextConfigLoader.js';
import { fitContextToBudget, CONTEXT_OUTPUT_LIMIT , TERMINAL_BANNER_RESERVE_CHARS } from './ContextBudget.js';
import { calculateTokenEconomics } from './TokenCalculator.js';
import {
  queryObservationsMulti,
  queryGlobalObservations,
  mergeByShare,
  querySummariesMulti,
  getPriorSessionMessages,
  prepareSummariesForTimeline,
  buildTimeline,
  getFullObservationIds,
} from './ObservationCompiler.js';
import { renderHeader } from './sections/HeaderRenderer.js';
import {
  renderAgentTimeline,
  buildHumanTimelineEntries,
  renderHumanTimelineEntries,
  type HumanTimelineEntry,
} from './sections/TimelineRenderer.js';
import { shouldShowSummary, renderSummaryFields } from './sections/SummaryRenderer.js';
import { renderPreviouslySection, renderFooter } from './sections/FooterRenderer.js';
import { renderAgentEmptyState } from './formatters/AgentFormatter.js';
import { renderHumanEmptyState } from './formatters/HumanFormatter.js';
import {
  readObserverHealth,
  isObserverUnhealthy,
  isObserverQuotaCooldownActive,
  readWorkerStartedAtMs,
  renderObserverHealthWarning,
  renderObserverQuotaCooldownNotice,
} from '../../shared/observer-health.js';
import { cooldownAppliesToCurrentAccount } from '../../shared/quota-cooldown.js';
import { readSyncHealth, renderSyncHealthWarning } from '../../shared/sync-health.js';
import { resolveRuntimeContext, type ServerRuntimeContext } from '../hooks/runtime-selector.js';
import { fetchServerContextRows, type ServerContextRows } from './ServerContextRows.js';
import { ModeManager } from '../domain/ModeManager.js';
import { getContextReadWorker } from './ContextReadWorkerClient.js';
import type { ContextReadOptions, ContextReadResult } from './ContextReadProtocol.js';
import { formatHeaderDateTime } from '../../shared/timeline-formatting.js';
import {
  CONTEXT_HEADER_TIME_PLACEHOLDER,
  CONTEXT_SOURCE_PLACEHOLDER,
  HEADER_TIME_EXPANSION_RESERVE_CHARS,
} from '../../shared/context-cache.js';
import { currentBranch } from '../../shared/git-branch.js';
import { CONTEXT_BRANCH_BONUS, rankByBranch } from '../../shared/branch-rank.js';
import { branchPoolSize, readBranchPanel, readNoteBranches, withBranches } from './BranchContext.js';
import { renderTerminalPanel } from './sections/TerminalPanelRenderer.js';

const VERSION_MARKER_PATH = path.join(
  homedir(),
  '.claude',
  'plugins',
  'marketplaces', 'memindex',
  'plugin',
  '.install-version'
);

function initializeDatabase(): Database | null {
  try {
    if (!existsSync(DB_PATH)) return null;
    const db = openReaderDatabase(DB_PATH);
    try {
      db.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  } catch (error: unknown) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === 'ERR_DLOPEN_FAILED') {
      try {
        unlinkSync(VERSION_MARKER_PATH);
      } catch (unlinkError) {
        if (unlinkError instanceof Error) {
          logger.debug('WORKER', 'Marker file cleanup failed (may not exist)', {}, unlinkError);
        } else {
          logger.debug('WORKER', 'Marker file cleanup failed (may not exist)', { error: String(unlinkError) });
        }
      }
      logger.error('WORKER', 'Native module rebuild needed - restart Claude Code to auto-fix');
      return null;
    }
    throw error;
  }
}

function renderEmptyState(project: string, forHuman: boolean, headerTime: string, panel: BranchPanel | null): string {
  return forHuman ? renderHumanEmptyState(project, headerTime, panel) : renderAgentEmptyState(project, headerTime, panel);
}

interface RenderedContext {
  text: string;
  timelineStart: number;
  timelineEnd: number;
  entries?: HumanTimelineEntry[];
  summaryEnd: number;
  previousEnd: number;
}

function buildContextOutput(
  project: string,
  observations: Observation[],
  summaries: SessionSummary[],
  config: ContextConfig,
  cwd: string,
  sessionId: string | undefined,
  forHuman: boolean,
  headerTime: string,
  panel: BranchPanel | null,
  source: string
): RenderedContext {
  const output: string[] = [];

  const economics = calculateTokenEconomics(observations);

  output.push(...renderHeader(project, economics, config, forHuman, headerTime, panel, source));

  const displaySummaries = summaries.slice(0, config.sessionCount);
  const summariesForTimeline = prepareSummariesForTimeline(displaySummaries, summaries);
  const timeline = buildTimeline(observations, summariesForTimeline);
  const fullObservationIds = getFullObservationIds(observations, config.fullObservationCount);

  const entries = forHuman ? buildHumanTimelineEntries(timeline, fullObservationIds, config, cwd) : undefined;
  const timelineStart = output.join('\n').length + 1;
  output.push(...(entries ? renderHumanTimelineEntries(entries) : renderAgentTimeline(timeline, fullObservationIds, config)));
  const timelineEnd = output.join('\n').length;

  const mostRecentSummary = summaries[0];
  // A global note must not stand in for the project's own latest work when deciding
  // whether the last summary is still current.
  const newestOf = (notes: Observation[]): Observation | undefined =>
    notes.reduce<Observation | undefined>((newest, note) => (!newest || note.created_at_epoch > newest.created_at_epoch ? note : newest), undefined);
  const mostRecentObservation = project.toLowerCase() === GLOBAL_PROJECT
    ? newestOf(observations)
    : newestOf(observations.filter(obs => obs.project?.toLowerCase() !== GLOBAL_PROJECT));
  if (shouldShowSummary(config, mostRecentSummary, mostRecentObservation)) {
    output.push(...renderSummaryFields(mostRecentSummary, forHuman));
  }
  const summaryEnd = output.join('\n').length;

  const priorMessages = getPriorSessionMessages(observations, config, sessionId, cwd);
  output.push(...renderPreviouslySection(priorMessages, forHuman));
  const previousEnd = output.join('\n').length;

  output.push(...renderFooter(economics, config, forHuman));

  return { text: output.join('\n').trimEnd(), timelineStart, timelineEnd, entries, summaryEnd, previousEnd };
}

export interface ContextInjectStats {
  observation_count: number;
  session_count: number;
  timeline_depth_days: number;
  has_session_summary: boolean;
  obs_type_bugfix: number;
  obs_type_discovery: number;
  obs_type_decision: number;
  obs_type_refactor: number;
  obs_type_other: number;
  tokens_injected: number;
  tokens_saved_vs_naive: number;
  search_strategy: string;
}

const STAT_TYPE_BUCKETS = new Set(['bugfix', 'discovery', 'decision', 'refactor']);

function buildInjectStats(
  observations: Observation[],
  summaries: SessionSummary[],
  full: boolean
): ContextInjectStats {
  const economics = calculateTokenEconomics(observations);
  const typeCounts: Record<string, number> = {
    bugfix: 0, discovery: 0, decision: 0, refactor: 0, other: 0,
  };
  const sessionIds = new Set<string>();
  let oldestEpoch = Number.POSITIVE_INFINITY;
  for (const obs of observations) {
    const bucket = STAT_TYPE_BUCKETS.has(obs.type) ? obs.type : 'other';
    typeCounts[bucket]++;
    if (obs.memory_session_id) sessionIds.add(obs.memory_session_id);
    if (obs.created_at_epoch && obs.created_at_epoch < oldestEpoch) {
      oldestEpoch = obs.created_at_epoch;
    }
  }
  const timelineDepthDays = Number.isFinite(oldestEpoch)
    ? Math.max(0, Math.floor((Date.now() - oldestEpoch) / 86_400_000))
    : 0;

  return {
    observation_count: observations.length,
    session_count: sessionIds.size,
    timeline_depth_days: timelineDepthDays,
    has_session_summary: summaries.length > 0,
    obs_type_bugfix: typeCounts.bugfix,
    obs_type_discovery: typeCounts.discovery,
    obs_type_decision: typeCounts.decision,
    obs_type_refactor: typeCounts.refactor,
    obs_type_other: typeCounts.other,
    tokens_injected: economics.totalReadTokens,
    tokens_saved_vs_naive: economics.savings,
    search_strategy: full ? 'full' : 'timeline',
  };
}

function paintRed(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.trim() ? `${colors.red}${line}${colors.reset}` : line))
    .join('\n');
}

export function withObserverHealthWarning(text: string, forHuman: boolean = false): string {
  return appendObserverHealthWarning(observerHealthWarning(forHuman), text);
}

export function observerHealthWarning(forHuman: boolean = false): string {
  const health = readObserverHealth();
  const cooldown = health?.quotaCooldown;
  let notice: string | null = null;
  if (isObserverUnhealthy(health)) {
    notice = renderObserverHealthWarning(health, Date.now(), readWorkerStartedAtMs());
  } else if (isObserverQuotaCooldownActive(health) && cooldown && cooldownAppliesToCurrentAccount(cooldown)) {
    notice = renderObserverQuotaCooldownNotice(health);
  }
  // Cloud sync health rides the same slot: a paused (401/403) or long-failing
  // sync is the other outage users otherwise discover only by missing memories.
  const syncNotice = renderSyncHealthWarning(readSyncHealth());
  if (syncNotice) {
    notice = notice ? `${notice}\n\n${syncNotice}` : syncNotice;
  }
  if (!notice) {
    return '';
  }
  return forHuman ? paintRed(notice) : notice;
}

export function healthWarningForContext(
  input: ContextInput | undefined,
  forHuman: boolean = false
): string {
  if (input?.includeHealthWarning === false) return '';
  return observerHealthWarning(forHuman);
}

function appendObserverHealthWarning(warning: string, text: string): string {
  if (!warning) return text;
  return text ? `${text}\n\n${warning}` : warning;
}

function truncateTerminalPreview(rendered: RenderedContext | string, limit: number): string {
  const { text, timelineStart, timelineEnd, entries, summaryEnd, previousEnd } = typeof rendered === 'string'
    ? { text: rendered, timelineStart: 0, timelineEnd: rendered.length,
        entries: undefined, summaryEnd: rendered.length, previousEnd: rendered.length }
    : rendered;
  if (text.length <= limit) return text;

  const prefixWithNotice = (omitted: boolean) => text.slice(0, timelineStart)
    + `${colors.reset}\n\n[Terminal preview truncated. The model received the full selected context; ${omitted
      ? 'additional observations are not shown here.'
      : 'some presentation text is not shown here.'}]\n`;
  const footer = text.slice(previousEnd);
  const summary = text.slice(timelineEnd, summaryEnd);
  const previous = text.slice(summaryEnd, previousEnd);
  if (!entries) return (prefixWithNotice(false) + text.slice(timelineStart)).slice(0, limit);

  let omitted = 0;
  let timeline = renderHumanTimelineEntries(entries).join('\n');
  const allVisiblePrefix = prefixWithNotice(false);
  const prefix = allVisiblePrefix.length + timeline.length + footer.length <= limit
    ? allVisiblePrefix : prefixWithNotice(true);
  while (omitted < entries.length && prefix.length + timeline.length + footer.length > limit) {
    omitted++;
    timeline = renderHumanTimelineEntries(entries.slice(omitted)).join('\n');
  }
  const room = limit - prefix.length - timeline.length - footer.length;
  const keptSummary = summary.length <= room ? summary : '';
  const previousRoom = room - keptSummary.length;
  let keptPrevious = '';
  if (previous.length <= previousRoom) {
    keptPrevious = previous;
  } else if (previousRoom > 24) {
    keptPrevious = previous.slice(0, previousRoom - 1 - colors.reset.length)
      + '…' + colors.reset;
  }
  return prefix + timeline + keptSummary + keptPrevious + footer;
}

export function fitContextForDelivery(
  observations: Observation[],
  summaries: SessionSummary[],
  config: ContextConfig,
  healthWarning: string,
  renderBlock: (items: Observation[], cfg: ContextConfig) => string,
  limit: number,
  full: boolean,
  renderPreview?: (items: Observation[], cfg: ContextConfig) => RenderedContext | string
): { text: string; stats: ContextInjectStats } {
  const budget = fitContextToBudget(
    observations,
    config,
    (items, cfg) => appendObserverHealthWarning(healthWarning, renderBlock(items, cfg)),
    limit
  );

  if (budget.reductions > 0) {
    logger.debug('HOOK', 'Trimmed context to fit the hook output limit', {
      reductions: budget.reductions,
      observations: budget.observationCount,
      sessions: budget.config.sessionCount,
      chars: budget.text.length,
      overBudget: budget.overBudget,
    });
  }

  const selected = observations.slice(0, budget.observationCount);
  let text = budget.text;
  if (renderPreview) {
    const warning = paintRed(healthWarning);
    const warningLength = warning ? warning.length + 2 : 0;
    text = appendObserverHealthWarning(warning, truncateTerminalPreview(
      renderPreview(selected, budget.config),
      limit - warningLength - TERMINAL_BANNER_RESERVE_CHARS
    ));
  }

  return {
    text,
    stats: buildInjectStats(
      selected,
      summaries.slice(0, budget.config.sessionCount),
      full
    ),
  };
}

function isGlobalScope(projects: string[]): boolean {
  return projects.some(project => project.toLowerCase() === GLOBAL_PROJECT);
}

interface ContextScope {
  config: ContextConfig;
  cwd: string;
  projects: string[];
  project: string;
  platformSource: string | undefined;
}

async function resolveContextScope(input: ContextInput | undefined, configSnapshot?: ContextConfig): Promise<ContextScope> {
  const config = configSnapshot ? { ...configSnapshot } : loadContextConfig();
  if (input?.includePriorMessage === false) config.showLastMessage = false;
  const cwd = input?.cwd ?? process.cwd();
  const projects = input?.projects?.length ? input.projects : (await getProjectContextAsync(cwd)).allProjects;
  const project = projects[projects.length - 1];

  if (input?.full) {
    config.totalObservationCount = 999999;
    config.sessionCount = 999999;
  }

  const platformSource = input?.platformSource
    ? normalizePlatformSource(input.platformSource)
    : undefined;
  return { config, cwd, projects, project, platformSource };
}

export function renderContextFromRows(
  rows: { observations: Observation[]; summaries: SessionSummary[]; panel?: BranchPanel | null },
  input: ContextInput | undefined,
  forHuman: boolean,
  scope: Pick<ContextScope, 'config' | 'cwd' | 'project'>,
): { text: string; stats: ContextInjectStats | null } {
  const { observations, summaries } = rows;
  const panel = rows.panel ?? null;
  const config = panel ? { ...scope.config, currentBranch: panel.branch } : scope.config;
  const { cwd, project } = scope;
  const source = input?.timePlaceholders ? CONTEXT_SOURCE_PLACEHOLDER : (input?.source ?? 'startup');
  const headerTime = input?.timePlaceholders ? CONTEXT_HEADER_TIME_PLACEHOLDER : formatHeaderDateTime();
  const headerTimeReserveChars = input?.timePlaceholders ? HEADER_TIME_EXPANSION_RESERVE_CHARS : 0;

  if (input?.terminalPanel) {
    return { text: renderTerminalPanel(project, observations, panel, config, headerTime, source, forHuman),
      stats: buildInjectStats(observations, summaries, Boolean(input.full)) };
  }

  if (observations.length === 0 && summaries.length === 0 && !panel?.pins.length) {
    return { text: appendObserverHealthWarning(healthWarningForContext(input, forHuman), renderEmptyState(project, forHuman, headerTime, panel)), stats: null };
  }

  return fitContextForDelivery(
    observations,
    summaries,
    config,
    healthWarningForContext(input),
    (items, cfg) =>
      buildContextOutput(project, items, summaries, cfg, cwd, input?.session_id, false, headerTime, panel, source).text,
    input?.full
      ? Number.POSITIVE_INFINITY
      : CONTEXT_OUTPUT_LIMIT - (input?.reserveChars ?? 0) - headerTimeReserveChars,
    Boolean(input?.full),
    forHuman ? (items, cfg) =>
      buildContextOutput(project, items, summaries, cfg, cwd, input?.session_id, true, headerTime, panel, source) : undefined
  );
}

interface ServerContextRead {
  scope: ContextScope;
  rows: ServerContextRows | null;
}

async function readServerContext(
  runtime: ServerRuntimeContext,
  input: ContextInput | undefined,
  timeoutMs?: number,
): Promise<ServerContextRead> {
  const scope = await resolveContextScope(input);
  scope.config.fetchByIdSupported = false;
  const rows = await fetchServerContextRows(runtime, {
    config: scope.config,
    project: scope.project,
    folderProjects: scope.projects,
    platformSource: scope.platformSource,
    branch: scope.config.branchMemory === false ? null : input?.branch !== undefined ? input.branch : currentBranch(scope.cwd),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { scope, rows };
}

function renderServerContext(
  read: ServerContextRead,
  input: ContextInput | undefined,
  forHuman: boolean,
): { text: string; stats: ContextInjectStats | null } {
  if (!read.rows) {
    return { text: healthWarningForContext(input, forHuman), stats: null };
  }
  const rendered = renderContextFromRows(read.rows, input, forHuman, read.scope);
  return read.rows.notice
    ? { ...rendered, text: `${rendered.text}${rendered.text ? '\n\n' : ''}${read.rows.notice}` }
    : rendered;
}

export async function generateServerContextWithStats(
  runtime: ServerRuntimeContext,
  input?: ContextInput,
  forHuman: boolean = false
): Promise<{ text: string; stats: ContextInjectStats | null }> {
  return renderServerContext(await readServerContext(runtime, input), input, forHuman);
}

export async function generateServerSessionStartContext(
  runtime: ServerRuntimeContext,
  input: ContextInput,
  options: { withTerminalRender: boolean; timeoutMs: number },
): Promise<{ model: string; terminal: string | null }> {
  const read = await readServerContext(runtime, input, options.timeoutMs);
  return {
    model: renderServerContext(read, input, false).text,
    terminal: options.withTerminalRender ? renderServerContext(read, { ...input, terminalPanel: true }, true).text : null,
  };
}

export async function generateContextWithStats(
  input?: ContextInput,
  forHuman: boolean = false,
  options: ContextReadOptions = {},
): Promise<ContextReadResult> {
  const runtime = resolveRuntimeContext();
  if (runtime.runtime === 'server') {
    return generateServerContextWithStats(runtime, input, forHuman);
  }

  if (options.execution === 'worker') {
    return (options.reader ?? getContextReadWorker()).render({
      context: input,
      forHuman,
      mode: ModeManager.getInstance().getActiveMode(),
      config: options.config ?? loadContextConfig(),
    });
  }

  const scope = await resolveContextScope(input, options.config);
  const rawDb = initializeDatabase();
  if (!rawDb) {
    return { text: healthWarningForContext(input, forHuman), stats: null };
  }

  try {
    const db = { db: rawDb };
    const queryProjects = projectReadKeys(rawDb, scope.projects.length > 1 ? scope.projects : [scope.project]);
    const total = scope.config.totalObservationCount;
    const globalScope = isGlobalScope(queryProjects);
    const branchOn = scope.config.branchMemory !== false;
    const branch = !branchOn ? null : input?.branch !== undefined ? input.branch : currentBranch(scope.cwd);
    const panel = branchOn ? readBranchPanel(rawDb, queryProjects, branch, globalScope ? queryProjects : [...queryProjects, GLOBAL_PROJECT]) : null;
    const pinned = new Set(panel?.pins.map(pin => pin.id) ?? []);
    const globalNotes = queryGlobalObservations(db, scope.config, globalScope ? total : globalNotesCap(total), scope.config.mainAgentOnly)
      .filter(note => !pinned.has(note.id));
    const projectTotal = globalScope ? total : total - globalNotes.length;
    const poolConfig = { ...scope.config, totalObservationCount: branchPoolSize(projectTotal, branch) };
    let projectNotes = queryObservationsMulti(db, queryProjects, poolConfig, scope.platformSource);
    if (panel) {
      const branches = readNoteBranches(rawDb, projectNotes.map(note => note.id));
      projectNotes = rankByBranch(
        withBranches(projectNotes.filter(note => !pinned.has(note.id)), branches),
        { current: branch, branchOf: note => note.branch, bonus: CONTEXT_BRANCH_BONUS },
      );
    }
    const observations = mergeByShare(projectNotes.slice(0, projectTotal), globalNotes).slice(0, total);
    const summaries = querySummariesMulti(db, queryProjects, scope.config, scope.platformSource);
    return { ...renderContextFromRows({ observations, summaries, panel }, input, forHuman, scope), readKeys: queryProjects };
  } finally {
    rawDb.close();
  }
}

export async function generateContext(
  input?: ContextInput,
  forHuman: boolean = false,
  options: ContextReadOptions = {},
): Promise<string> {
  return (await generateContextWithStats(input, forHuman, options)).text;
}
