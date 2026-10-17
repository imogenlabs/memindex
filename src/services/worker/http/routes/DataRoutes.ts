
import express, { Request, Response } from 'express';
import { z } from 'zod';
import path from 'path';
import { readFileSync, statSync, existsSync } from 'fs';
import { logger } from '../../../../utils/logger.js';
import { getPackageRoot, paths } from '../../../../shared/paths.js';
import { getWorkerPort } from '../../../../shared/worker-utils.js';
import { PaginationHelper } from '../../PaginationHelper.js';
import { DatabaseManager } from '../../DatabaseManager.js';
import { SessionManager } from '../../SessionManager.js';
import { SSEBroadcaster } from '../../SSEBroadcaster.js';
import type { WorkerService } from '../../../worker-service.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { requireLocalhost } from '../middleware.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { mergeProjectInto } from '../../../infrastructure/ProjectMerge.js';
import { normalizePlatformSource } from '../../../../shared/platform-source.js';
import { getObservationsByFilePath } from '../../../sqlite/observations/get.js';
import { getFirstObservationCreatedAt } from '../../../sqlite/observations/recent.js';
import { getParkedSlotWaiterCount } from '../../../../supervisor/process-registry.js';
import { getUptimeSeconds } from '../../../../shared/uptime.js';
import { assertCanonicalDecimal, type ContentKind } from '../../../sync/CanonicalContent.js';
import type { CloudSync } from '../../../sync/CloudSync.js';
import { emitContextInvalidation } from '../../../../shared/context-invalidation.js';
import { ChromaSync } from '../../../sync/ChromaSync.js';
import type { SessionStore } from '../../../sqlite/SessionStore.js';
import {
  jsonStringifyFields,
  MemoryRowImporter,
  OBSERVATION_JSON_FIELDS,
  SUMMARY_JSON_FIELDS,
} from '../../../import/row-importer.js';
import { importedAnything, importExistingMemory, markImportedRowsForSearchIndex } from '../../../import/memory-import.js';
import { ImportSourceError } from '../../../import/import-payload.js';
import { ExportSourceError, defaultExportFileName, openMemoryExport } from '../../../import/memory-export.js';
import { writeLinesToResponse } from '../../../../shared/stream-lines.js';

const integerArrayLike = z.preprocess((value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // not JSON, fall through to comma split
    }
    return value.split(',').map((part) => Number(part.trim()));
  }
  return value;
}, z.array(z.number().int()));

const stringArrayLike = z.preprocess((value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // not JSON, fall through to comma split
    }
    return value.split(',').map((part) => part.trim()).filter(Boolean);
  }
  return value;
}, z.array(z.string()));

const observationsBatchSchema = z.object({
  ids: integerArrayLike,
  orderBy: z.enum(['date_desc', 'date_asc']).optional(),
  limit: z.number().int().positive().optional(),
  project: z.string().optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
}).passthrough();

const sdkSessionsBatchSchema = z.object({
  memorySessionIds: stringArrayLike,
  promptIds: z.array(z.number().int().positive().safe()).optional(),
}).passthrough();

// Layer 4 of progressive disclosure: raw tool bodies, by explicit id only.
// `ids` accepts numeric tool_uses.id AND opaque tool_use_id strings, because a
// caller may hold either (search/list hands back the former, a transcript or an
// observation ref the latter). Required and non-empty on purpose — this route
// must never be a way to page the whole table of raw payloads.
const toolUsesBatchSchema = z.object({
  ids: z.preprocess((value) => {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // not JSON, fall through to comma split
      }
      return value.split(',').map((part) => part.trim()).filter(Boolean);
    }
    return value;
  }, z.array(z.union([z.number().int(), z.string()]))),
  limit: z.number().int().positive().max(200).optional(),
  project: z.string().optional(),
  contentSessionId: z.string().optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
}).passthrough();

const projectMergeSchema = z.object({
  from: z.string().trim().min(1),
  into: z.string().trim().min(1),
  dryRun: z.boolean().optional(),
});

const importSchema = z.object({
  sessions: z.array(z.unknown()).optional(),
  summaries: z.array(z.preprocess(jsonStringifyFields(SUMMARY_JSON_FIELDS), z.unknown())).optional(),
  observations: z.array(z.preprocess(jsonStringifyFields(OBSERVATION_JSON_FIELDS), z.unknown())).optional(),
  prompts: z.array(z.unknown()).optional(),
}).passthrough();

const existingMemoryImportSchema = z.object({
  from: z.string().trim().min(1).optional(),
  dryRun: z.boolean().optional(),
});

/** How often, and how far apart, a busy search-index sweep is retried after an import. */
const SEARCH_INDEX_CATCH_UP_ATTEMPTS = 10;
const SEARCH_INDEX_CATCH_UP_DELAY_MS = 60_000;

export class DataRoutes extends BaseRouteHandler {
  constructor(
    private paginationHelper: PaginationHelper,
    private dbManager: DatabaseManager,
    private sessionManager: SessionManager,
    private sseBroadcaster: SSEBroadcaster,
    private workerService: WorkerService,
    private startTime: number
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/observations', this.handleGetObservations.bind(this));
    app.get('/api/summaries', this.handleGetSummaries.bind(this));
    app.get('/api/prompts', this.handleGetPrompts.bind(this));

    app.get('/api/observation/:id', this.handleGetObservationById.bind(this));
    app.get('/api/observations/by-file', this.handleGetObservationsByFile.bind(this));
    app.post('/api/observations/batch', validateBody(observationsBatchSchema), this.handleGetObservationsByIds.bind(this));
    app.get('/api/session/:id', this.handleGetSessionById.bind(this));
    app.post('/api/sdk-sessions/batch', validateBody(sdkSessionsBatchSchema), this.handleGetSdkSessionsByIds.bind(this));
    app.get('/api/tool-uses', this.handleListToolUses.bind(this));
    app.post('/api/tool-uses/batch', validateBody(toolUsesBatchSchema), this.handleGetToolUsesByIds.bind(this));
    app.get('/api/prompt/:id', this.handleGetPromptById.bind(this));
    app.delete('/api/observation/:id', this.handleDeleteObservation.bind(this));
    app.delete('/api/summary/:id', this.handleDeleteSummary.bind(this));
    app.delete('/api/prompt/:id', this.handleDeletePrompt.bind(this));

    app.get('/api/stats', this.handleGetStats.bind(this));
    app.get('/api/projects', this.handleGetProjects.bind(this));
    app.post('/api/projects/merge', requireLocalhost, validateBody(projectMergeSchema), this.handleProjectMerge.bind(this));
    app.get('/api/sessions', this.handleGetSessions.bind(this));
    app.delete('/api/sessions/:platformSource/:contentSessionId', this.handleDeleteSession.bind(this));

    app.get('/api/processing-status', this.handleGetProcessingStatus.bind(this));

    app.post('/api/import', validateBody(importSchema), this.handleImport.bind(this));
    app.get('/api/export', this.handleExport.bind(this));
    app.post('/api/memory/import-existing', requireLocalhost, validateBody(existingMemoryImportSchema), this.handleExistingMemoryImport.bind(this));
  }

  private handleGetObservations = this.wrapHandler((req: Request, res: Response): void => {
    const { offset, limit, project, platformSource, contentSessionId } = this.parsePaginationParams(req);
    const result = this.paginationHelper.getObservations(offset, limit, project, platformSource, contentSessionId);
    res.json(result);
  });

  private handleGetSummaries = this.wrapHandler((req: Request, res: Response): void => {
    const { offset, limit, project, platformSource, contentSessionId } = this.parsePaginationParams(req);
    const result = this.paginationHelper.getSummaries(offset, limit, project, platformSource, contentSessionId);
    res.json(result);
  });

  private handleGetPrompts = this.wrapHandler((req: Request, res: Response): void => {
    const { offset, limit, project, platformSource, contentSessionId } = this.parsePaginationParams(req);
    const result = this.paginationHelper.getPrompts(offset, limit, project, platformSource, contentSessionId);
    res.json(result);
  });

  private handleGetObservationById = this.wrapHandler((req: Request, res: Response): void => {
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const observation = store.getObservationById(id, platformSource);

    if (!observation) {
      this.notFound(res, `Observation #${id} not found`);
      return;
    }

    res.json(observation);
  });

  private handleGetObservationsByFile = this.wrapHandler((req: Request, res: Response): void => {
    // #2691 — `path` may be repeated (?path=abs&path=rel) to carry multiple
    // candidate forms (absolute, project-root-relative, cwd-relative) so the
    // query matches however PostToolUse stored the path. Paths can contain
    // commas, so we rely on repeated query params rather than comma-splitting.
    const rawPath = req.query.path;
    const candidatePaths = (Array.isArray(rawPath) ? rawPath : [rawPath])
      .filter((p): p is string => typeof p === 'string' && p.length > 0);
    if (candidatePaths.length === 0) {
      this.badRequest(res, 'path query parameter is required');
      return;
    }

    const projectsParam = req.query.projects as string | undefined;
    const projects = projectsParam ? projectsParam.split(',').filter(Boolean) : undefined;
    const parsedLimit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const limit = Number.isFinite(parsedLimit) && parsedLimit! > 0 ? parsedLimit : undefined;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    const db = this.dbManager.getSessionStore().db;
    const observations = getObservationsByFilePath(db, candidatePaths, { projects, limit, platformSource });

    res.json({ observations, count: observations.length });
  });

  private handleGetObservationsByIds = this.wrapHandler((req: Request, res: Response): void => {
    const { ids, orderBy, limit, project } = req.body as z.infer<typeof observationsBatchSchema>;

    if (ids.length === 0) {
      res.json([]);
      return;
    }

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const observations = store.getObservationsByIds(ids, { orderBy, limit, project, platformSource });

    res.json(observations);
  });

  /**
   * Index/tally listing for `tool_uses` — Receipt's read path and the way a
   * caller finds ids worth disclosing. Deliberately projects a CHEAP shape:
   * identity + sizes, never `tool_input` / `tool_response`. Full bodies come
   * only from POST /api/tool-uses/batch with explicit ids.
   */
  private handleListToolUses = this.wrapHandler((req: Request, res: Response): void => {
    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    const asString = (value: unknown): string | undefined =>
      typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
    const asNumber = (value: unknown): number | undefined => {
      const parsed = Number(asString(value));
      return Number.isFinite(parsed) ? parsed : undefined;
    };

    const toolName = asString(req.query.tool_name ?? req.query.toolName);

    const rows = store.queryToolUses({
      project: asString(req.query.project),
      contentSessionId: asString(req.query.session ?? req.query.contentSessionId),
      memorySessionId: asString(req.query.memorySessionId),
      toolName: toolName ? toolName.split(',').map(part => part.trim()).filter(Boolean) : undefined,
      agentId: asString(req.query.agentId),
      platformSource,
      dateStart: asNumber(req.query.dateStart),
      dateEnd: asNumber(req.query.dateEnd),
      limit: asNumber(req.query.limit),
      offset: asNumber(req.query.offset),
      orderBy: req.query.orderBy === 'date_asc' ? 'date_asc' : 'date_desc',
    });

    res.json({
      count: rows.length,
      toolUses: rows.map(row => ({
        id: row.id,
        tool_use_id: row.tool_use_id,
        tool_name: row.tool_name,
        project: row.project,
        content_session_id: row.content_session_id,
        memory_session_id: row.memory_session_id,
        platform_source: row.platform_source,
        agent_id: row.agent_id,
        agent_type: row.agent_type,
        observation_id: row.observation_id,
        or_generation_id: row.or_generation_id,
        or_session_id: row.or_session_id,
        prompt_number: row.prompt_number,
        created_at: row.created_at,
        created_at_epoch: row.created_at_epoch,
        // Size hints so a caller can budget tokens before disclosing a body.
        tool_input_bytes: row.tool_input ? Buffer.byteLength(row.tool_input, 'utf8') : 0,
        tool_response_bytes: row.tool_response ? Buffer.byteLength(row.tool_response, 'utf8') : 0,
      })),
    });
  });

  private handleGetToolUsesByIds = this.wrapHandler((req: Request, res: Response): void => {
    const { ids, limit, project, contentSessionId } = req.body as z.infer<typeof toolUsesBatchSchema>;

    if (ids.length === 0) {
      res.json([]);
      return;
    }

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    res.json(store.getToolUsesByIds(ids, { limit, project, contentSessionId, platformSource }));
  });

  private handleGetSessionById = this.wrapHandler((req: Request, res: Response): void => {
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const project = DataRoutes.firstString(req.query.project);
    const sessions = store.getSessionSummariesByIds([id], { project, platformSource });

    if (sessions.length === 0) {
      this.notFound(res, `Session #${id} not found`);
      return;
    }

    res.json(sessions[0]);
  });

  private handleGetSdkSessionsByIds = this.wrapHandler((req: Request, res: Response): void => {
    const { memorySessionIds, promptIds } = req.body as z.infer<typeof sdkSessionsBatchSchema>;

    const store = this.dbManager.getSessionStore();
    const sessions = promptIds === undefined
      ? store.getSdkSessionsBySessionIds(memorySessionIds)
      : store.getSdkSessionsBySessionIds(memorySessionIds, promptIds);
    res.json(sessions);
  });

  private handleGetPromptById = this.wrapHandler((req: Request, res: Response): void => {
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const project = DataRoutes.firstString(req.query.project);
    const prompts = store.getUserPromptsByIds([id], { project, platformSource });

    if (prompts.length === 0) {
      this.notFound(res, `Prompt #${id} not found`);
      return;
    }

    res.json(prompts[0]);
  });

  private handleDeleteObservation = this.wrapHandler((req: Request, res: Response): void => {
    this.deleteSyncedContent(req, res, 'observation', 'observations');
  });

  private handleDeleteSummary = this.wrapHandler((req: Request, res: Response): void => {
    this.deleteSyncedContent(req, res, 'summary', 'session_summaries');
  });

  private handleDeletePrompt = this.wrapHandler((req: Request, res: Response): void => {
    this.deleteSyncedContent(req, res, 'prompt', 'user_prompts');
  });

  /** Pure safety check: can this row be deleted right now without stranding a replica? No mutation. */
  private assertRowDeletable(
    cloudSync: CloudSync | null,
    store: ReturnType<DatabaseManager['getSessionStore']>,
    kind: ContentKind,
    originLocalId: string,
  ): { ok: true } | { ok: false; status: number; error: string } {
    if (cloudSync?.isConfigured()) {
      if (!cloudSync.status().deviceId) {
        return { ok: false, status: 503, error: 'cloud sync identity unavailable; refusing an unreplicated delete' };
      }
      return { ok: true };
    }
    // A row with an acknowledged entity head must never be silently deleted
    // while its sync identity is unavailable: that would strand replicas.
    const acknowledged = store.db.prepare(`
      SELECT 1 AS found FROM sync_entity_heads
      WHERE kind = ? AND origin_local_id = ? LIMIT 1
    `).get(kind, originLocalId) as { found: number } | undefined;
    if (acknowledged) {
      return { ok: false, status: 503, error: 'cloud sync unavailable; refusing an unreplicated delete' };
    }
    return { ok: true };
  }

  /** Mutation only — caller must have already called assertRowDeletable for this row. */
  private commitRowDelete(
    cloudSync: CloudSync | null,
    store: ReturnType<DatabaseManager['getSessionStore']>,
    kind: ContentKind,
    table: 'observations' | 'session_summaries' | 'user_prompts',
    originLocalId: string,
  ): string | null {
    if (cloudSync?.isConfigured()) {
      return cloudSync.queueDelete(kind, originLocalId);
    }
    store.db.prepare(
      `DELETE FROM ${table} WHERE id = ? AND origin_device_id IS NULL`
    ).run(originLocalId);
    return null;
  }

  /** Production deletion surface: safety check and row delete for a single content row. */
  private deleteSyncedContent(
    req: Request,
    res: Response,
    kind: ContentKind,
    table: 'observations' | 'session_summaries' | 'user_prompts',
  ): void {
    let originLocalId: string;
    try {
      originLocalId = assertCanonicalDecimal(req.params.id, { positive: true });
    } catch {
      this.badRequest(res, 'id must be a positive canonical decimal string');
      return;
    }

    const store = this.dbManager.getSessionStore();
    const row = store.db.prepare(`
      SELECT CAST(id AS TEXT) AS id FROM ${table}
      WHERE id = ? AND origin_device_id IS NULL
    `).get(originLocalId) as { id: string } | undefined;
    if (!row) {
      this.notFound(res, `${kind} #${originLocalId} not found`);
      return;
    }

    const cloudSync = this.dbManager.getCloudSync();
    const check = this.assertRowDeletable(cloudSync, store, kind, originLocalId);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }

    const entityRev = this.commitRowDelete(cloudSync, store, kind, table, originLocalId);
    emitContextInvalidation('all', `delete-${kind}`, 'removal');

    // Only after the delete committed: open viewer tabs drop the row live.
    this.sseBroadcaster.broadcast({ type: 'item_deleted', itemType: kind, id: Number(originLocalId) });
    res.json({ success: true, id: originLocalId, kind, entity_rev: entityRev });
  }

  private handleGetStats = this.wrapHandler((req: Request, res: Response): void => {
    const db = this.dbManager.getSessionStore().db;

    const packageRoot = getPackageRoot();
    const packageJsonPath = path.join(packageRoot, 'package.json');
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8'));
    const version = packageJson.version;

    const totalObservations = db.prepare('SELECT COUNT(*) as count FROM observations').get() as { count: number };
    const totalSessions = db.prepare('SELECT COUNT(*) as count FROM sdk_sessions').get() as { count: number };
    const totalSummaries = db.prepare('SELECT COUNT(*) as count FROM session_summaries').get() as { count: number };
    const firstObservationAt = getFirstObservationCreatedAt(db);

    const dbPath = paths.database();
    let dbSize = 0;
    if (existsSync(dbPath)) {
      dbSize = statSync(dbPath).size;
    }

    const uptime = getUptimeSeconds(this.startTime);
    const activeSessions = this.sessionManager.getActiveSessionCount();
    const sseClients = this.sseBroadcaster.getClientCount();

    res.json({
      worker: {
        version,
        uptime,
        activeSessions,
        sseClients,
        port: getWorkerPort()
      },
      database: {
        path: dbPath,
        size: dbSize,
        observations: totalObservations.count,
        sessions: totalSessions.count,
        summaries: totalSummaries.count,
        firstObservationAt
      }
    });
  });

  private handleGetProjects = this.wrapHandler((req: Request, res: Response): void => {
    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    if (platformSource) {
      const projects = store.getAllProjects(platformSource);
      res.json({
        projects,
        sources: [platformSource],
        projectsBySource: { [platformSource]: projects }
      });
      return;
    }

    res.json(store.getProjectCatalog());
  });

  private handleGetSessions = this.wrapHandler((req: Request, res: Response): void => {
    const store = this.dbManager.getSessionStore();
    const project = BaseRouteHandler.firstString(req.query.project)?.trim() || undefined;
    const requestedLimit = Number(BaseRouteHandler.firstString(req.query.limit));
    const requestedOffset = Number(BaseRouteHandler.firstString(req.query.offset));
    // { sessions, hasMore }: the viewer pages through older sessions with offset.
    res.json(store.getSessionCatalog({
      project,
      platformSource: this.getOptionalPlatformSourceFromRequest(req),
      limit: Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : undefined,
      offset: Number.isFinite(requestedOffset) && requestedOffset > 0 ? requestedOffset : undefined,
    }));
  });

  /**
   * Delete one session and everything captured in it. A session is identified
   * by (platform_source, content_session_id): the same content id can exist
   * under two hosts. Sync-safe like the per-row deletes: every local child row
   * is tombstoned for cloud sync, and the session row is removed only after its
   * children are gone, so the FK cascade never drops a replicated row.
   */
  private handleDeleteSession = this.wrapHandler((req: Request, res: Response): void => {
    const rawPlatformSource = this.toStringParam(req.params.platformSource);
    const contentSessionId = this.toStringParam(req.params.contentSessionId);
    if (!rawPlatformSource || !contentSessionId) {
      this.badRequest(res, 'platformSource and contentSessionId are required');
      return;
    }
    const platformSource = normalizePlatformSource(rawPlatformSource);

    const store = this.dbManager.getSessionStore();
    const sessionRow = store.db.prepare(`
      SELECT id, memory_session_id
      FROM sdk_sessions
      WHERE content_session_id = ? AND COALESCE(platform_source, 'claude') = ?
    `).get(contentSessionId, platformSource) as { id: number; memory_session_id: string | null } | undefined;

    if (!sessionRow) {
      this.notFound(res, `Session ${platformSource}/${contentSessionId} not found`);
      return;
    }

    // Deleting a live session would cascade its pending work out from under
    // the running generator.
    if (this.sessionManager.getSession(sessionRow.id)) {
      res.status(409).json({ error: 'session is still active; delete it after it ends' });
      return;
    }

    // Rows synced from another device belong to that device: the FK cascade
    // would drop them here without a tombstone. Refuse instead.
    const remoteChildren = store.db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM observations WHERE memory_session_id = ? AND origin_device_id IS NOT NULL)
        + (SELECT COUNT(*) FROM session_summaries WHERE memory_session_id = ? AND origin_device_id IS NOT NULL)
        + (SELECT COUNT(*) FROM user_prompts WHERE session_db_id = ? AND origin_device_id IS NOT NULL) AS n
    `).get(sessionRow.memory_session_id, sessionRow.memory_session_id, sessionRow.id) as { n: number };
    if (remoteChildren.n > 0) {
      res.status(409).json({
        error: 'session holds memories synced from another device; delete those on that device first',
        remoteItemCount: remoteChildren.n,
      });
      return;
    }

    type ChildRow = { kind: ContentKind; table: 'observations' | 'session_summaries' | 'user_prompts'; id: string };
    const childRows: ChildRow[] = [];

    if (sessionRow.memory_session_id) {
      const observations = store.db.prepare(
        `SELECT CAST(id AS TEXT) AS id FROM observations WHERE memory_session_id = ? AND origin_device_id IS NULL`
      ).all(sessionRow.memory_session_id) as Array<{ id: string }>;
      childRows.push(...observations.map(row => ({ kind: 'observation' as ContentKind, table: 'observations' as const, id: row.id })));

      const summaries = store.db.prepare(
        `SELECT CAST(id AS TEXT) AS id FROM session_summaries WHERE memory_session_id = ? AND origin_device_id IS NULL`
      ).all(sessionRow.memory_session_id) as Array<{ id: string }>;
      childRows.push(...summaries.map(row => ({ kind: 'summary' as ContentKind, table: 'session_summaries' as const, id: row.id })));
    }

    const prompts = store.db.prepare(
      `SELECT CAST(id AS TEXT) AS id FROM user_prompts WHERE session_db_id = ? AND origin_device_id IS NULL`
    ).all(sessionRow.id) as Array<{ id: string }>;
    childRows.push(...prompts.map(row => ({ kind: 'prompt' as ContentKind, table: 'user_prompts' as const, id: row.id })));

    const cloudSync = this.dbManager.getCloudSync();

    // Pre-flight: validate every row can be safely deleted BEFORE mutating any of them.
    for (const row of childRows) {
      const check = this.assertRowDeletable(cloudSync, store, row.kind, row.id);
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }
    }

    const deletedCounts = { observations: 0, summaries: 0, prompts: 0, toolUses: 0 };
    // One transaction for the whole session: queueDelete's own transaction
    // nests as a savepoint, so a failure part-way rolls back every tombstone
    // and row delete instead of leaving a half-deleted session.
    store.db.transaction(() => {
      for (const row of childRows) {
        this.commitRowDelete(cloudSync, store, row.kind, row.table, row.id);
        if (row.kind === 'observation') deletedCounts.observations++;
        else if (row.kind === 'summary') deletedCounts.summaries++;
        else deletedCounts.prompts++;
      }
      // The raw tool I/O backup is device-local (never synced); a deleted
      // session must not leave its captured tool inputs and outputs behind.
      deletedCounts.toolUses = store.db.prepare(
        `DELETE FROM tool_uses WHERE session_db_id = ? OR (content_session_id = ? AND platform_source = ?)`
      ).run(sessionRow.id, contentSessionId, platformSource).changes;
      store.db.prepare(`DELETE FROM sdk_sessions WHERE id = ?`).run(sessionRow.id);
    })();
    emitContextInvalidation('all', 'delete-session', 'removal');

    // Only after the delete committed: open viewer tabs drop the session live.
    this.sseBroadcaster.broadcast({ type: 'session_deleted', platformSource, contentSessionId });
    res.json({ success: true, platformSource, contentSessionId, deletedCounts });
  });

  private handleGetProcessingStatus = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const isProcessing = await this.sessionManager.isAnySessionProcessing();
    const queueDepth = await this.sessionManager.getTotalActiveWork();
    // #2756 — additive: sessions currently parked in waitForSlot, never a
    // breaking change to existing isProcessing/queueDepth consumers.
    const parkedSessions = getParkedSlotWaiterCount();
    res.json({ isProcessing, queueDepth, parkedSessions });
  });

  private parsePaginationParams(req: Request): { offset: number; limit: number; project?: string; platformSource?: string; contentSessionId?: string } {
    const requestedOffset = parseInt(req.query.offset as string, 10) || 0;
    const requestedLimit = parseInt(req.query.limit as string, 10) || 20;
    const offset = Math.max(Number.isSafeInteger(requestedOffset) ? requestedOffset : 0, 0);
    // SQLite interprets a negative LIMIT as unbounded, including limit + 1
    // used by PaginationHelper to detect whether another page exists.
    const limit = Math.min(Math.max(requestedLimit, 1), 100);
    const project = req.query.project as string | undefined;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const contentSessionId = req.query.contentSessionId as string | undefined;

    return { offset, limit, project, platformSource, contentSessionId };
  }

  /**
   * `memindex project merge <from> <into>` runs here so its Chroma patch can
   * land: this process holds the Chroma writer lock, and a merge run in the CLI
   * process was refused by it (gate P2-4). The merge re-keys memory on every
   * synced device, so other localhost pages may not trigger it.
   */
  private handleProjectMerge = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Project merges from a different localhost origin are not allowed' });
      return;
    }
    const { from, into, dryRun } = req.body as z.infer<typeof projectMergeSchema>;
    const mergeResult = await mergeProjectInto({ from, into, dryRun: dryRun ?? false });
    if (!dryRun) emitContextInvalidation('all', 'project-merge', 'removal');
    res.json(mergeResult);
  });

  private handleImport = this.wrapHandler((req: Request, res: Response): void => {
    const { sessions, summaries, observations, prompts } = req.body;

    const store = this.dbManager.getSessionStore();
    const importer = new MemoryRowImporter(store);

    importer.importSessions(sessions);
    importer.importSummaries(summaries);

    if (Array.isArray(observations)) {
      const importedObservations = importer.importObservations(observations);

      if (importer.stats.observationsImported > 0) {
        store.rebuildObservationsFTSIndex();
      }

      const chromaSync = this.dbManager.getChromaSync();
      if (chromaSync && importedObservations.length > 0) {
        const CHROMA_SYNC_CONCURRENCY = 8;
        const safeParseJson = (val: string | null): string[] => {
          if (!val) return [];
          try { return JSON.parse(val); } catch { return []; }
        };

        const syncOne = async ({ id, obs }: { id: number; obs: any }) => {
          const sourceRow = store.db.prepare(`
            SELECT COALESCE(NULLIF(platform_source, ''), 'claude') as platform_source
            FROM sdk_sessions
            WHERE memory_session_id = ?
            LIMIT 1
          `).get(obs.memory_session_id) as { platform_source?: string } | undefined;
          const platformSource = typeof obs.platform_source === 'string'
            ? normalizePlatformSource(obs.platform_source)
            : normalizePlatformSource(sourceRow?.platform_source);
          const parsedObs = {
            type: obs.type || 'discovery',
            title: obs.title || null,
            subtitle: obs.subtitle || null,
            facts: safeParseJson(obs.facts),
            narrative: obs.narrative || null,
            concepts: safeParseJson(obs.concepts),
            files_read: safeParseJson(obs.files_read),
            files_modified: safeParseJson(obs.files_modified),
          };

          await chromaSync.syncObservation(
            id,
            obs.memory_session_id,
            obs.project,
            parsedObs,
            obs.prompt_number || 0,
            obs.created_at_epoch,
            platformSource
          ).catch(err => {
            logger.error('CHROMA', 'Import ChromaDB sync failed', { id }, err as Error);
          });
        };

        (async () => {
          for (let i = 0; i < importedObservations.length; i += CHROMA_SYNC_CONCURRENCY) {
            const batch = importedObservations.slice(i, i + CHROMA_SYNC_CONCURRENCY);
            await Promise.all(batch.map(syncOne));
          }
        })().catch(err => {
          logger.error('CHROMA', 'Import ChromaDB batch sync failed', {}, err as Error);
        });
      }
    }

    importer.importPrompts(prompts);

    const rejectedCounts = importer.rejectedCounts();
    if (Object.values(rejectedCounts).some(count => count > 0)) {
      logger.warn('HTTP', 'Import rejected rows', rejectedCounts);
    }

    // 'removal': an import can re-key or replace rows a cached block shows.
    emitContextInvalidation('all', 'import', 'removal');
    res.json({
      success: true,
      stats: { ...importer.stats, ...rejectedCounts },
      rejected: importer.rejected,
    });
  });

  /**
   * `memindex import` (AMEM-69): copy memory from the old plugin's data folder
   * or a MemIndex export file. The worker reads the source itself, so the
   * request carries only where to read from. A refused source answers 422 with
   * a message written for the person running the command.
   */
  /**
   * GET /api/export[?project=<name>] (AMEM-70): all of this machine's memory,
   * or one project's, as a MemIndex export file, streamed as it is read. The
   * viewer's Export button and `memindex export` write the same file. Read on
   * its own query-only connection, so it never joins the worker's writes.
   */
  private handleExport = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const project = this.toStringParam(req.query.project as string | string[] | undefined).trim() || null;
    const store = this.dbManager.getSessionStore();
    let exported;
    try {
      exported = openMemoryExport(store.db.filename, { project });
    } catch (error) {
      if (error instanceof ExportSourceError) {
        res.status(422).json({ error: error.message });
        return;
      }
      throw error;
    }
    try {
      res.status(200);
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${defaultExportFileName(project)}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-MemIndex-Export-Counts', JSON.stringify(exported.header.counts));
      const finished = await writeLinesToResponse(res, exported.lines());
      logger.info('SYSTEM', finished ? 'Memory exported' : 'Memory export stopped: the client went away', {
        project,
        counts: exported.header.counts,
      });
    } catch (error) {
      logger.error('SYSTEM', 'Memory export failed part-way', { project }, error as Error);
      // The status line is gone already; cutting the stream is the only honest answer left.
      res.destroy(error as Error);
    } finally {
      exported.close();
    }
  });

  private handleExistingMemoryImport = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Imports from a different localhost origin are not allowed' });
      return;
    }
    const { from, dryRun } = req.body as z.infer<typeof existingMemoryImportSchema>;
    const store = this.dbManager.getSessionStore();
    const indexing = this.dbManager.getChromaSync() !== null;
    let result;
    try {
      result = await importExistingMemory({
        from,
        dryRun: dryRun ?? false,
        store,
        dbPath: store.db.filename,
        onRowsWritten: indexing ? ids => markImportedRowsForSearchIndex(store, ids) : undefined,
      });
    } catch (error) {
      if (error instanceof ImportSourceError) {
        res.status(422).json({ error: error.message });
        return;
      }
      throw error;
    }
    if (!result.dryRun && importedAnything(result)) {
      // 'removal', as for /api/import: an existing session can take an imported id.
      emitContextInvalidation('all', 'import-existing-memory', 'removal');
      if (indexing) this.catchUpSearchIndex(store);
    }
    res.json(result);
  });

  /**
   * Imported rows are marked pending for the search index (above), so the
   * backfill sweep embeds them. A sweep already running (one starts with the
   * worker) may have passed their project, so a busy sweep is retried later.
   */
  private catchUpSearchIndex(store: SessionStore, attemptsLeft = SEARCH_INDEX_CATCH_UP_ATTEMPTS): void {
    ChromaSync.backfillAllProjects(store).then(completed => {
      if (completed || attemptsLeft <= 1) return;
      setTimeout(() => this.catchUpSearchIndex(store, attemptsLeft - 1), SEARCH_INDEX_CATCH_UP_DELAY_MS).unref?.();
    }).catch(error => {
      logger.error('CHROMA_SYNC', 'Search index catch-up after an import failed; the next worker start retries it', {}, error as Error);
    });
  }
}
