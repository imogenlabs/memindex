// SPDX-License-Identifier: Apache-2.0
import express, { type Application, type Request, type Response } from 'express';
import path from 'path';
import { existsSync, readFileSync } from 'fs';
import type { RouteHandler } from '../../services/server/Server.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { requirePostgresPermission } from '../middleware/postgres-auth.js';
import { getPackageRoot } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { capListingPage, listingOffsetCapMessage } from '../../shared/listing-offset-cap.js';
import { ServerProcessingStatusEvents } from './ServerProcessingStatusEvents.js';

const VIEWER_HTML_CANDIDATE_PATHS: readonly string[] = (() => {
  const packageRoot = getPackageRoot();
  return [
    path.join(packageRoot, 'ui', 'viewer.html'),
    path.join(packageRoot, 'plugin', 'ui', 'viewer.html'),
  ];
})();

const resolvedViewerHtmlPath: string | null =
  VIEWER_HTML_CANDIDATE_PATHS.find(candidate => existsSync(candidate)) ?? null;

const viewerHtmlBytes: Buffer | null = resolvedViewerHtmlPath
  ? readFileSync(resolvedViewerHtmlPath)
  : null;

if (resolvedViewerHtmlPath) {
  logger.info('SYSTEM', 'Cached viewer.html at boot (server runtime)', {
    path: resolvedViewerHtmlPath,
    bytes: viewerHtmlBytes!.byteLength,
  });
} else {
  logger.warn('SYSTEM', 'viewer.html not found for server runtime', {
    candidates: VIEWER_HTML_CANDIDATE_PATHS,
  });
}

// These defaults match the viewer's feed and session catalog requests. The
// ceiling matches the worker's page limit to bound every response's size.
const FEED_PAGE_SIZE = 50;
const SESSION_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;
// Stay below reverse proxies' usual 60-second idle read timeout.
export const STREAM_KEEPALIVE_MS = 15_000;

const OBSERVATION_PROJECT_LABEL =
  "COALESCE(NULLIF(o.metadata->>'project', ''), NULLIF(s.metadata->>'project', ''), p.name)";
const SESSION_PROJECT_LABEL = "COALESCE(NULLIF(s.metadata->>'project', ''), p.name)";
const PLATFORM_SOURCE = "COALESCE(NULLIF(s.platform_source, ''), 'claude')";
// Events can generate memories without opening a session. Derive their
// platform only from an event belonging to the same project and team. Manual
// memories without either link retain their explicitly supplied platform.
const OBSERVATION_PLATFORM_SOURCE = `COALESCE(NULLIF(s.platform_source, ''), (
  SELECT e.platform_source FROM observation_sources source
  JOIN agent_events e ON e.id = source.agent_event_id
  WHERE o.server_session_id IS NULL AND source.observation_id = o.id
    AND e.project_id = o.project_id AND e.team_id = o.team_id
    AND NULLIF(e.platform_source, '') IS NOT NULL
  ORDER BY source.created_at, source.id LIMIT 1
), CASE WHEN o.server_session_id IS NULL THEN NULLIF(o.metadata->>'platformSource', '') END, 'claude')`;

export interface ServerViewerRoutesOptions {
  pool?: PostgresPool;
  authMode?: string;
  allowLocalDevBypass?: boolean;
  localDevTeamId?: string | null;
}

interface ViewerScope {
  teamId: string;
  projectId: string | null;
}

class SqlParams {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

export class ServerViewerRoutes implements RouteHandler {
  constructor(private readonly options: ServerViewerRoutesOptions = {}) {}

  setupRoutes(app: Application): void {
    const packageRoot = getPackageRoot();
    app.use(express.static(path.join(packageRoot, 'ui')));
    app.use(express.static(path.join(packageRoot, 'plugin', 'ui')));

    app.get('/', (_req: Request, res: Response) => {
      if (!viewerHtmlBytes) {
        res.status(503).json({ error: 'ViewerUnavailable', message: 'Viewer UI not found at any expected location' });
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(viewerHtmlBytes);
    });

    if (this.options.pool) this.setupDataRoutes(app, this.options.pool);
  }

  static hasViewerHtml(): boolean {
    return viewerHtmlBytes !== null;
  }

  private setupDataRoutes(app: Application, pool: PostgresPool): void {
    const read = requirePostgresPermission(pool, 'memory.read', {
      authMode: this.options.authMode,
      allowLocalDevBypass: this.options.allowLocalDevBypass,
      localDevTeamId: this.options.localDevTeamId,
    });

    const processingEvents = new ServerProcessingStatusEvents(pool);
    app.get('/stream', read, this.handle(async (req, res, scope) => {
      let closed = false;
      let keepalive: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | undefined;
      // Register before querying: a disconnect during either opening read
      // must not leave a timer running after those reads finish.
      const onClose = () => {
        closed = true;
        unsubscribe?.();
        if (keepalive) clearInterval(keepalive);
        keepalive = null;
        res.off('close', onClose);
        res.off('error', onClose);
        res.socket?.off('close', onClose);
      };
      res.on('close', onClose);
      res.on('error', onClose);
      res.socket?.on('close', onClose);

      const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
      let initialized = false;
      let refreshing = false;
      let dirty = false;
      let lastDepth: number | undefined;
      const sendStatus = (status: { isProcessing: boolean; queueDepth: number }) => {
        if (closed || status.queueDepth === lastDepth) return;
        lastDepth = status.queueDepth;
        send({ type: 'processing_status', ...status });
      };
      const disconnect = () => {
        onClose();
        res.destroy();
      };
      const refresh = async () => {
        if (closed || refreshing || !initialized) return;
        refreshing = true;
        try {
          while (dirty && !closed) {
            dirty = false;
            sendStatus(await fetchProcessingStatus(pool, scope));
          }
        } catch {
          // A new connection establishes a new subscription and snapshot.
          disconnect();
        } finally {
          refreshing = false;
        }
      };
      const subscription = processingEvents.subscribe({
        scope,
        changed: () => { dirty = true; void refresh(); },
        disconnected: disconnect,
      });
      unsubscribe = subscription.unsubscribe;
      try {
        // LISTEN must be committed before the snapshot; an event received
        // during the opening queries marks the snapshot for another read.
        await subscription.ready;
        if (closed) return;
        const [catalog, status] = await Promise.all([
          fetchProjectCatalog(pool, scope),
          fetchProcessingStatus(pool, scope),
        ]);
        if (closed) return;

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
        send({ type: 'initial_load', ...catalog, timestamp: Date.now() });
        sendStatus(status);
        initialized = true;
        void refresh();
      } catch (error) {
        onClose();
        if (!res.destroyed) throw error;
        return;
      }

      // Transport keepalive only: never reads the database.
      keepalive = setInterval(() => res.write(': keepalive\n\n'), STREAM_KEEPALIVE_MS);
    }));

    app.get('/api/projects', read, this.handle(async (_req, res, scope) => {
      res.json(await fetchProjectCatalog(pool, scope));
    }));
    app.get('/api/observations', read, this.handle(async (req, res, scope) => {
      const page = parsePage(req, res, FEED_PAGE_SIZE);
      if (!page) return;
      res.json(toFeedPage(await queryFeed(pool, scope, req, page, false), page, toViewerObservation));
    }));
    app.get('/api/summaries', read, this.handle(async (req, res, scope) => {
      const page = parsePage(req, res, FEED_PAGE_SIZE);
      if (!page) return;
      res.json(toFeedPage(await queryFeed(pool, scope, req, page, true), page, toViewerSummary));
    }));
    app.get('/api/sessions', read, this.handle(async (req, res, scope) => {
      const page = parsePage(req, res, SESSION_PAGE_SIZE);
      if (!page) return;
      const { items, ...paging } = toFeedPage(await querySessions(pool, scope, req, page), page, toViewerSession);
      res.json({ sessions: items, ...paging });
    }));
    app.get('/api/processing-status', read, this.handle(async (_req, res, scope) => {
      res.json(await fetchProcessingStatus(pool, scope));
    }));

    // These panels have no corresponding server-side resource. Never fall
    // back to the host's worker settings, backups or captured prompts.
    app.get('/api/prompts', read, this.handle(async (_req, res) => { res.json({ items: [], hasMore: false }); }));
    app.get('/api/settings', read, this.handle(async (_req, res) => { res.json({}); }));
    app.get('/api/backup/status', read, this.handle(async (_req, res) => { res.json({ configured: false }); }));
    const logUnavailable = this.handle(async (_req, res) => {
      res.status(404).json({ error: 'NotFound', message: 'Server logs are shared across teams and can only be read on the host' });
    });
    app.get('/api/logs', read, logUnavailable);
    app.post('/api/logs/clear', read, logUnavailable);
  }

  private handle(fn: (req: Request, res: Response, scope: ViewerScope) => Promise<void>) {
    return (req: Request, res: Response): void => {
      const ctx = req.authContext;
      if (!ctx?.teamId) {
        res.status(403).json({ error: 'Forbidden', message: 'API key is not bound to a team' });
        return;
      }
      fn(req, res, { teamId: ctx.teamId, projectId: ctx.projectId ?? null }).catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('HTTP', 'Viewer query failed', { path: req.path }, err);
        if (!res.headersSent) res.status(500).json({ error: 'InternalError', message: 'Viewer query failed' });
        else res.end();
      });
    };
  }
}

interface Page { limit: number; offset: number }

function parsePage(req: Request, res: Response, defaultLimit: number): Page | null {
  const limit = req.query.limit === undefined ? defaultLimit : parseNonNegativeInt(req.query.limit);
  if (limit === null || limit < 1 || limit > MAX_PAGE_SIZE) {
    res.status(400).json({ error: 'BadRequest', message: `limit must be an integer from 1 to ${MAX_PAGE_SIZE}` });
    return null;
  }
  const offset = req.query.offset === undefined ? 0 : parseNonNegativeInt(req.query.offset);
  const listingCap = listingOffsetCapMessage(offset ?? undefined);
  if (offset === null || listingCap !== null) {
    res.status(400).json({
      error: 'BadRequest',
      message: offset === null ? 'offset must be a non-negative integer' : listingCap,
    });
    return null;
  }
  return { limit, offset };
}

function parseNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function queryString(req: Request, name: string): string | null {
  const value = req.query[name];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function toPage<Row, Item>(rows: Row[], limit: number, map: (row: Row) => Item) {
  return { items: rows.slice(0, limit).map(map), hasMore: rows.length > limit };
}

function toFeedPage<Row, Item>(rows: Row[], page: Page, map: (row: Row) => Item) {
  return capListingPage(toPage(rows, page.limit, map), page.offset, page.limit);
}

function scopeClause(scope: ViewerScope, params: SqlParams, alias: string): string {
  let clause = ` AND ${alias}.team_id = ${params.add(scope.teamId)}`;
  if (scope.projectId) clause += ` AND ${alias}.project_id = ${params.add(scope.projectId)}`;
  return clause;
}

async function fetchProjectCatalog(pool: PostgresPool, scope: ViewerScope) {
  const params = new SqlParams();
  const observationScope = scopeClause(scope, params, 'o');
  const sessionScope = scopeClause(scope, params, 's');
  const result = await pool.query<{ platform_source: string; project: string }>(
    `SELECT platform_source, project, max(last_seen) AS last_seen FROM (
      SELECT ${OBSERVATION_PLATFORM_SOURCE} AS platform_source, ${OBSERVATION_PROJECT_LABEL} AS project, max(o.created_at) AS last_seen
      FROM observations o
      JOIN projects p ON p.id = o.project_id AND p.team_id = o.team_id
      LEFT JOIN server_sessions s ON s.id = o.server_session_id AND s.project_id = o.project_id AND s.team_id = o.team_id
      WHERE TRUE${observationScope} GROUP BY 1, 2
      UNION ALL
      SELECT ${PLATFORM_SOURCE} AS platform_source, ${SESSION_PROJECT_LABEL} AS project, max(s.created_at) AS last_seen
      FROM server_sessions s
      JOIN projects p ON p.id = s.project_id AND p.team_id = s.team_id
      WHERE TRUE${sessionScope} GROUP BY 1, 2
    ) labels WHERE project IS NOT NULL
    GROUP BY platform_source, project ORDER BY last_seen DESC`, params.values,
  );
  const projects: string[] = [];
  const projectsBySource: Record<string, string[]> = Object.create(null);
  for (const row of result.rows) {
    if (!projects.includes(row.project)) projects.push(row.project);
    (projectsBySource[row.platform_source] ??= []).push(row.project);
  }
  return { projects, sources: Object.keys(projectsBySource), projectsBySource };
}

async function fetchProcessingStatus(pool: PostgresPool, scope: ViewerScope) {
  const params = new SqlParams();
  const where = scopeClause(scope, params, 'j');
  const result = await pool.query<{ depth: string }>(
    `SELECT count(*) AS depth FROM observation_generation_jobs j WHERE j.status IN ('queued', 'processing')${where}`,
    params.values,
  );
  const queueDepth = Number(result.rows[0]?.depth ?? 0);
  return { isProcessing: queueDepth > 0, queueDepth };
}

interface FeedRow {
  id: string;
  server_session_id: string | null;
  content_session_id: string | null;
  project: string;
  platform_source: string;
  kind: string;
  content: string;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

async function queryFeed(pool: PostgresPool, scope: ViewerScope, req: Request, page: Page, summaries: boolean) {
  const params = new SqlParams();
  let where = (summaries ? "o.kind = 'summary'" : "o.kind <> 'summary'") + scopeClause(scope, params, 'o');
  const project = queryString(req, 'project');
  if (project) where += ` AND ${OBSERVATION_PROJECT_LABEL} = ${params.add(project)}`;
  const platform = queryString(req, 'platformSource');
  if (platform) where += ` AND ${OBSERVATION_PLATFORM_SOURCE} = ${params.add(platform)}`;
  const session = queryString(req, 'contentSessionId');
  if (session) {
    const id = params.add(session);
    where += ` AND (s.content_session_id = ${id} OR o.server_session_id = ${id})`;
  }
  const result = await pool.query<FeedRow>(
    `SELECT o.id, o.server_session_id, s.content_session_id,
      ${OBSERVATION_PROJECT_LABEL} AS project, ${OBSERVATION_PLATFORM_SOURCE} AS platform_source,
      o.kind, o.content, o.metadata, o.created_at
    FROM observations o
    JOIN projects p ON p.id = o.project_id AND p.team_id = o.team_id
    LEFT JOIN server_sessions s ON s.id = o.server_session_id AND s.project_id = o.project_id AND s.team_id = o.team_id
    WHERE ${where} ORDER BY o.created_at DESC, o.id DESC
    LIMIT ${params.add(page.limit + 1)} OFFSET ${params.add(page.offset)}`, params.values,
  );
  return result.rows;
}

interface SessionRow {
  id: string;
  content_session_id: string | null;
  project: string;
  platform_source: string;
  custom_title: string | null;
  created_at: Date;
  item_count: string;
}

async function querySessions(pool: PostgresPool, scope: ViewerScope, req: Request, page: Page) {
  const params = new SqlParams();
  let where = `TRUE${scopeClause(scope, params, 's')}`;
  const project = queryString(req, 'project');
  if (project) where += ` AND ${SESSION_PROJECT_LABEL} = ${params.add(project)}`;
  const platform = queryString(req, 'platformSource');
  if (platform) where += ` AND ${PLATFORM_SOURCE} = ${params.add(platform)}`;
  const result = await pool.query<SessionRow>(
    `SELECT s.id, s.content_session_id, ${SESSION_PROJECT_LABEL} AS project, ${PLATFORM_SOURCE} AS platform_source,
      COALESCE(NULLIF(s.metadata->>'title', ''), LEFT(NULLIF(s.metadata->>'prompt', ''), 120)) AS custom_title,
      s.created_at, (SELECT count(*) FROM observations o
        WHERE o.server_session_id = s.id AND o.project_id = s.project_id AND o.team_id = s.team_id) AS item_count
    FROM server_sessions s JOIN projects p ON p.id = s.project_id AND p.team_id = s.team_id
    WHERE ${where} ORDER BY s.created_at DESC, s.id DESC
    LIMIT ${params.add(page.limit + 1)} OFFSET ${params.add(page.offset)}`, params.values,
  );
  return result.rows;
}

function metadataOf(row: FeedRow): Record<string, unknown> {
  return row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function jsonListOrNull(value: unknown): string | null {
  if (Array.isArray(value)) return value.length ? JSON.stringify(value) : null;
  return stringOrNull(value);
}

function toViewerObservation(row: FeedRow) {
  const meta = metadataOf(row);
  const createdAt = new Date(row.created_at);
  const promptNumber = Number(meta.prompt_number);
  return {
    id: row.id, memory_session_id: row.server_session_id ?? '', content_session_id: row.content_session_id ?? '',
    project: row.project, platform_source: row.platform_source, type: row.kind,
    title: stringOrNull(meta.title), subtitle: stringOrNull(meta.subtitle), narrative: stringOrNull(meta.narrative),
    text: row.content || null, facts: jsonListOrNull(meta.facts), concepts: jsonListOrNull(meta.concepts),
    files_read: jsonListOrNull(meta.files_read), files_modified: jsonListOrNull(meta.files_modified),
    prompt_number: Number.isSafeInteger(promptNumber) ? promptNumber : null,
    created_at: createdAt.toISOString(), created_at_epoch: createdAt.getTime(),
  };
}

function toViewerSummary(row: FeedRow) {
  const meta = metadataOf(row);
  const hasStructuredContent = ['request', 'investigated', 'learned', 'completed', 'next_steps', 'notes']
    .some(field => stringOrNull(meta[field]) !== null);
  return {
    id: row.id, session_id: row.server_session_id ?? '', content_session_id: row.content_session_id ?? '',
    project: row.project, platform_source: row.platform_source,
    request: stringOrNull(meta.request) ?? undefined, investigated: stringOrNull(meta.investigated) ?? undefined,
    learned: stringOrNull(meta.learned) ?? undefined, completed: stringOrNull(meta.completed) ?? undefined,
    next_steps: stringOrNull(meta.next_steps) ?? undefined,
    notes: stringOrNull(meta.notes) ?? (hasStructuredContent ? null : stringOrNull(row.content)),
    created_at_epoch: new Date(row.created_at).getTime(),
  };
}

function toViewerSession(row: SessionRow) {
  return {
    content_session_id: row.content_session_id ?? row.id, project: row.project, platform_source: row.platform_source,
    custom_title: row.custom_title, started_at_epoch: new Date(row.created_at).getTime(), item_count: Number(row.item_count),
  };
}
