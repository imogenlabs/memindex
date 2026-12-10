import { parseProjectList } from '../../../../shared/project-list.js';
import { listingOffsetCapMessage, capListingPage } from '../../../../shared/listing-offset-cap.js';
import { resolveDateBound } from '../../../../shared/date-bounds.js';
import { AppError } from '../../../server/ErrorHandler.js';
import type { StoredSummary, StoredUserPrompt } from '../../../sync/ChromaSync.js';
import { ChromaSyncState } from '../../../sync/ChromaSyncState.js';

import express, { Request, Response } from 'express';
import { z } from 'zod';
import path from 'path';
import { readFileSync, statSync, existsSync } from 'fs';
import { logger } from '../../../../utils/logger.js';
import { logChromaWriteFailure } from '../../search/errors.js';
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
import { moveProjectSessions } from '../../../infrastructure/ProjectSessionMove.js';
import { normalizePlatformSource } from '../../../../shared/platform-source.js';
import { getObservationsByFilePath } from '../../../sqlite/observations/get.js';
import { getFirstObservationCreatedAt } from '../../../sqlite/observations/recent.js';
import { getParkedSlotWaiterCount } from '../../../../supervisor/process-registry.js';
import { readObserverHealth } from '../../../../shared/observer-health.js';
import { getUptimeSeconds } from '../../../../shared/uptime.js';
import { projectReadKeysFor } from '../../search/project-where-filter.js';
import { assertCanonicalDecimal, type ContentKind } from '../../../sync/CanonicalContent.js';
import type { CloudSync } from '../../../sync/CloudSync.js';
import { emitContextInvalidation } from '../../../../shared/context-invalidation.js';
import { ChromaSync } from '../../../sync/ChromaSync.js';
import { parseStringListField } from '../../../sync/string-list-field.js';
import { scheduleChromaRowCleanup, type IndexedRowKind } from '../../../sync/chroma-row-cleanup.js';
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

// The MCP get_observations schema advertises `number | string` ids, so array
// elements may arrive as numeric strings; non-numeric strings stay invalid.
const numericStringToNumber = (item: unknown): unknown =>
  typeof item === 'string' && /^\d+$/.test(item.trim()) ? Number(item.trim()) : item;

const integerArrayLike = z.preprocess((value) => {
  if (Array.isArray(value)) return value.map(numericStringToNumber);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(numericStringToNumber);
    } catch {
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
    }
    return value.split(',').map((part) => part.trim()).filter(Boolean);
  }
  return value;
}, z.array(z.string()));

// Layer 3 of progressive disclosure: selected records by explicit id. The id
// array is bounded because every id is a full row (narrative, facts, concepts,
// file lists) on the way back — an unbounded list is a way to page the whole
// table in one request. 100 matches the ceiling the adapters already advertise
// (`pi-extension` maxItems, `recall-mcp-server` maxItems) and the server
// `/v1/observations/batch` schema.
const OBSERVATIONS_BATCH_MAX_IDS = 100;

const observationsBatchSchema = z.object({
  ids: integerArrayLike.pipe(z.array(z.number().int()).max(OBSERVATIONS_BATCH_MAX_IDS)),
  orderBy: z.enum(['date_desc', 'date_asc']).optional(),
  limit: z.number().int().positive().optional(),
  project: z.string().optional(),
  projects: stringArrayLike.optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
}).passthrough();

const sdkSessionsBatchSchema = z.object({
  memorySessionIds: stringArrayLike,
  promptIds: z.array(z.number().int().positive().safe()).optional(),
}).passthrough();

const TOOL_USES_BATCH_MAX_IDS = 100;

const toolUsesBatchSchema = z.object({
  ids: z.preprocess((value) => {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed;
      } catch {
      }
      return value.split(',').map((part) => part.trim()).filter(Boolean);
    }
    return value;
  }, z.array(z.union([z.number().int(), z.string()])).max(TOOL_USES_BATCH_MAX_IDS)),
  limit: z.number().int().positive().max(200).optional(),
  project: z.string().optional(),
  contentSessionId: z.string().optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
}).passthrough();

const projectMergeSchema = z.object({
  from: z.string().refine(value => value.trim().length > 0, 'Project must not be blank'),
  into: z.string().refine(value => value.trim().length > 0, 'Project must not be blank'),
  dryRun: z.boolean().optional(),
});

const projectMoveSessionsSchema = z.object({
  from: z.string().refine(value => value.trim().length > 0, 'Project must not be blank'),
  to: z.string().refine(value => value.trim().length > 0, 'Project must not be blank'),
  sessionIds: z.array(z.string().min(1)),
  dryRun: z.boolean().optional(),
}).refine(value => value.from !== value.to, { message: 'Source and target projects must differ' });

const importSchema = z.object({
  sessions: z.array(z.unknown()).optional(),
  summaries: z.array(z.preprocess(jsonStringifyFields(SUMMARY_JSON_FIELDS), z.unknown())).optional(),
  observations: z.array(z.preprocess(jsonStringifyFields(OBSERVATION_JSON_FIELDS), z.unknown())).optional(),
  prompts: z.array(z.unknown()).optional(),
}).passthrough();

const existingMemoryImportSchema = z.object({
  from: z.string().trim().min(1),
  dryRun: z.boolean().optional(),
});

const SEARCH_INDEX_CATCH_UP_ATTEMPTS = 10;
const SEARCH_INDEX_CATCH_UP_DELAY_MS = 60_000;

export class DataRoutes extends BaseRouteHandler {
  // SQLite commits before the checkpoint. Keep unscheduled work for an import retry.
  private readonly importChromaJobs: Array<() => Promise<void>> = [];
  private readonly importChromaPending = new Map<string, { observations: number[]; summaries: number[]; prompts: number[] }>();
  private chromaCleanupTail: Promise<void> = Promise.resolve();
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
    app.post('/api/projects/move-sessions', requireLocalhost, validateBody(projectMoveSessionsSchema), this.handleProjectMoveSessions.bind(this));
    app.get('/api/sessions', this.handleGetSessions.bind(this));
    app.delete('/api/sessions/:platformSource/:contentSessionId', this.handleDeleteSession.bind(this));

    app.get('/api/processing-status', this.handleGetProcessingStatus.bind(this));

    app.post('/api/import', validateBody(importSchema), this.handleImport.bind(this));
    app.get('/api/export', this.handleExport.bind(this));
    app.post('/api/memory/import-existing', requireLocalhost, validateBody(existingMemoryImportSchema), this.handleExistingMemoryImport.bind(this));
  }

  private handleGetObservations = this.wrapHandler((req: Request, res: Response): void => {
    const page = this.parsePaginationParams(req, res);
    if (!page) return;
    const { offset, limit, project, platformSource, contentSessionId } = page;
    res.json(capListingPage(this.paginationHelper.getObservations(offset, limit, project, platformSource, contentSessionId), offset, limit));
  });

  private handleGetSummaries = this.wrapHandler((req: Request, res: Response): void => {
    const page = this.parsePaginationParams(req, res);
    if (!page) return;
    const { offset, limit, project, platformSource, contentSessionId } = page;
    res.json(capListingPage(this.paginationHelper.getSummaries(offset, limit, project, platformSource, contentSessionId), offset, limit));
  });

  private handleGetPrompts = this.wrapHandler((req: Request, res: Response): void => {
    const page = this.parsePaginationParams(req, res);
    if (!page) return;
    const { offset, limit, project, platformSource, contentSessionId } = page;
    res.json(capListingPage(this.paginationHelper.getPrompts(offset, limit, project, platformSource, contentSessionId), offset, limit));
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
    const rawPath = req.query.path;
    const candidatePaths = (Array.isArray(rawPath) ? rawPath : [rawPath])
      .filter((p): p is string => typeof p === 'string' && p.length > 0);
    if (candidatePaths.length === 0) {
      this.badRequest(res, 'path query parameter is required');
      return;
    }

    const projects = req.query.projects === undefined ? undefined : parseProjectList(req.query.projects);
    const parsedLimit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const limit = Number.isFinite(parsedLimit) && parsedLimit! > 0 ? parsedLimit : undefined;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    const db = this.dbManager.getSessionStore().db;
    const observations = getObservationsByFilePath(db, candidatePaths, { projects, limit, platformSource });

    res.json({ observations, count: observations.length });
  });

  private handleGetObservationsByIds = this.wrapHandler((req: Request, res: Response): void => {
    const { ids, orderBy, limit, project, projects } = req.body as z.infer<typeof observationsBatchSchema>;

    if (ids.length === 0) {
      res.json([]);
      return;
    }

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const readKeys = projectReadKeysFor(store, project, projects);
    const observations = store.getObservationsByIds(ids, { orderBy, limit, projects: readKeys, platformSource });

    res.json(observations);
  });

  private handleListToolUses = this.wrapHandler((req: Request, res: Response): void => {
    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    const asString = (value: unknown): string | undefined =>
      typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
    const asNumber = (value: unknown): number | undefined => {
      const parsed = Number(asString(value));
      return Number.isFinite(parsed) ? parsed : undefined;
    };
    const asDateBound = (value: unknown, boundary: 'start' | 'end'): number | undefined => {
      if (value === undefined) return undefined;
      if (typeof value !== 'string') {
        throw new AppError(`date${boundary === 'start' ? 'Start' : 'End'} must be given once, as a date or epoch milliseconds`, 400, 'INVALID_DATE');
      }
      const text = value.trim();
      if (!text) return undefined;
      // Preserve the listing's numeric epoch-ms bounds, including 0 and decimals.
      return resolveDateBound(/^\d+(\.\d+)?$/.test(text) ? Number(text) : text, boundary);
    };

    const toolName = asString(req.query.tool_name ?? req.query.toolName);

    const requestedOffset = asNumber(req.query.offset);
    if (requestedOffset !== undefined && (!Number.isSafeInteger(requestedOffset) || requestedOffset < 0)) {
      this.badRequest(res, 'offset must be a non-negative integer');
      return;
    }
    const listingCap = listingOffsetCapMessage(requestedOffset);
    if (listingCap !== null) {
      this.badRequest(res, listingCap);
      return;
    }

    const rows = store.queryToolUseIndex({
      project: BaseRouteHandler.firstString(req.query.project),
      contentSessionId: asString(req.query.session ?? req.query.contentSessionId),
      memorySessionId: asString(req.query.memorySessionId),
      toolName: toolName ? toolName.split(',').map(part => part.trim()).filter(Boolean) : undefined,
      agentId: asString(req.query.agentId),
      platformSource,
      dateStart: asDateBound(req.query.dateStart, 'start'),
      dateEnd: asDateBound(req.query.dateEnd, 'end'),
      limit: asNumber(req.query.limit),
      offset: requestedOffset,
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
        tool_input_bytes: row.tool_input_bytes,
        tool_response_bytes: row.tool_response_bytes,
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
    const acknowledged = store.db.prepare(`
      SELECT 1 AS found FROM sync_entity_heads
      WHERE kind = ? AND origin_local_id = ? LIMIT 1
    `).get(kind, originLocalId) as { found: number } | undefined;
    if (acknowledged) {
      return { ok: false, status: 503, error: 'cloud sync unavailable; refusing an unreplicated delete' };
    }
    return { ok: true };
  }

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

  /**
   * Rows are committed gone — drop their fragments from the vector index too
   * (#4805). Backfill only walks SQLite rows, so nothing else would reclaim
   * them. Best-effort and in the background: rows are cleaned one at a time so
   * a large session delete doesn't flood chroma-mcp, and a Chroma failure is
   * logged per row and never blocks or undoes the delete.
   */
  private scheduleChromaRowCleanup(rows: ReadonlyArray<{ kind: IndexedRowKind; id: string }>): void {
    const chromaSync = this.dbManager.getChromaSync();
    if (!chromaSync || rows.length === 0) return;
    this.chromaCleanupTail = scheduleChromaRowCleanup(chromaSync, rows);
  }

  /** Production deletion surface: safety check and row delete for a single content row. */
  private deleteSyncedContent(
    req: Request,
    res: Response,
    kind: IndexedRowKind,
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

    this.scheduleChromaRowCleanup([{ kind, id: originLocalId }]);
    emitContextInvalidation('all', `delete-${kind}`, 'removal');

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
    const project = BaseRouteHandler.firstString(req.query.project);
    const requestedLimit = Number(BaseRouteHandler.firstString(req.query.limit));
    const requestedOffset = Number(BaseRouteHandler.firstString(req.query.offset));
    const listingCap = listingOffsetCapMessage(Number.isFinite(requestedOffset) ? requestedOffset : undefined);
    if (listingCap !== null) {
      this.badRequest(res, listingCap);
      return;
    }
    const offset = Number.isFinite(requestedOffset) && requestedOffset > 0 ? requestedOffset : undefined;
    const catalog = store.getSessionCatalog({
      project,
      platformSource: this.getOptionalPlatformSourceFromRequest(req),
      limit: Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : undefined,
      offset,
    });
    res.json(capListingPage(catalog, offset ?? 0, catalog.sessions.length));
  });

  private handleDeleteSession = this.wrapHandler((req: Request, res: Response): void => {
    const rawPlatformSource = this.toStringParam(req.params.platformSource);
    const contentSessionId = this.toStringParam(req.params.contentSessionId);
    if (!rawPlatformSource || !contentSessionId) {
      this.badRequest(res, 'platformSource and contentSessionId are required');
      return;
    }
    const platformSource = normalizePlatformSource(rawPlatformSource);

    const store = this.dbManager.getSessionStore();
    const deleted = store.db.transaction(() => {
      const sessionRow = store.db.prepare(`
        SELECT id, memory_session_id, project
        FROM sdk_sessions
        WHERE content_session_id = ? AND COALESCE(platform_source, 'claude') = ?
      `).get(contentSessionId, platformSource) as { id: number; memory_session_id: string | null; project: string } | undefined;

      if (!sessionRow) {
        this.notFound(res, `Session ${platformSource}/${contentSessionId} not found`);
        return;
      }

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

      type ChildRow = { kind: IndexedRowKind; table: 'observations' | 'session_summaries' | 'user_prompts'; id: string };
      const childRows: ChildRow[] = [];

      if (sessionRow.memory_session_id) {
        const observations = store.db.prepare(
          `SELECT CAST(id AS TEXT) AS id FROM observations WHERE memory_session_id = ? AND origin_device_id IS NULL`
        ).all(sessionRow.memory_session_id) as Array<{ id: string }>;
        childRows.push(...observations.map(row => ({ kind: 'observation' as const, table: 'observations' as const, id: row.id })));

        const summaries = store.db.prepare(
          `SELECT CAST(id AS TEXT) AS id FROM session_summaries WHERE memory_session_id = ? AND origin_device_id IS NULL`
        ).all(sessionRow.memory_session_id) as Array<{ id: string }>;
        childRows.push(...summaries.map(row => ({ kind: 'summary' as const, table: 'session_summaries' as const, id: row.id })));
      }

      const prompts = store.db.prepare(
        `SELECT CAST(id AS TEXT) AS id FROM user_prompts WHERE session_db_id = ? AND origin_device_id IS NULL`
      ).all(sessionRow.id) as Array<{ id: string }>;
      childRows.push(...prompts.map(row => ({ kind: 'prompt' as const, table: 'user_prompts' as const, id: row.id })));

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
      store.db.prepare(`
        INSERT INTO deleted_sessions (content_session_id, platform_source, memory_session_id, project, deleted_at_epoch, reason)
        VALUES (?, ?, ?, ?, ?, 'user')
        ON CONFLICT(platform_source, content_session_id) DO NOTHING
      `).run(contentSessionId, platformSource, sessionRow.memory_session_id, sessionRow.project, Date.now());
      for (const row of childRows) {
        this.commitRowDelete(cloudSync, store, row.kind, row.table, row.id);
        if (row.kind === 'observation') deletedCounts.observations++;
        else if (row.kind === 'summary') deletedCounts.summaries++;
        else deletedCounts.prompts++;
      }
      deletedCounts.toolUses = store.db.prepare(
        `DELETE FROM tool_uses WHERE session_db_id = ? OR (content_session_id = ? AND platform_source = ?)`
      ).run(sessionRow.id, contentSessionId, platformSource).changes;
      store.db.prepare(`DELETE FROM committed_observation_tool_uses WHERE content_session_id = ? AND platform_source = ?`).run(contentSessionId, platformSource);
      store.db.prepare(`DELETE FROM sdk_sessions WHERE id = ?`).run(sessionRow.id);
      return { deletedCounts, childRows };
    }).immediate();
    if (!deleted) return;
    emitContextInvalidation('all', 'delete-session', 'removal');
    this.scheduleChromaRowCleanup(deleted.childRows);

    this.sseBroadcaster.broadcast({ type: 'session_deleted', platformSource, contentSessionId });
    res.json({ success: true, platformSource, contentSessionId, deletedCounts: deleted.deletedCounts });
  });

  private handleGetProcessingStatus = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const isProcessing = await this.sessionManager.isAnySessionProcessing();
    const queueDepth = await this.sessionManager.getTotalActiveWork();
    const parkedSessions = getParkedSlotWaiterCount();
    const abandonedStallSessions = this.sessionManager.getAbandonedStallSessions();
    const lastSuccessfulStoreAt = readObserverHealth()?.lastSuccessAt ?? null;
    res.json({ isProcessing, queueDepth, parkedSessions, abandonedStallSessions, lastSuccessfulStoreAt });
  });

  private parsePaginationParams(req: Request, res: Response): { offset: number; limit: number; project?: string; platformSource?: string; contentSessionId?: string } | null {
    const requestedOffset = parseInt(req.query.offset as string, 10) || 0;
    const requestedLimit = parseInt(req.query.limit as string, 10) || 20;
    const offset = Math.max(Number.isSafeInteger(requestedOffset) ? requestedOffset : 0, 0);
    const listingCap = listingOffsetCapMessage(offset);
    if (listingCap !== null) {
      this.badRequest(res, listingCap);
      return null;
    }
    const limit = Math.min(Math.max(requestedLimit, 1), 100);
    const project = req.query.project as string | undefined;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const contentSessionId = req.query.contentSessionId as string | undefined;

    return { offset, limit, project, platformSource, contentSessionId };
  }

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

  private handleProjectMoveSessions = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Project session moves from a different localhost origin are not allowed' });
      return;
    }
    const { from, to, sessionIds, dryRun } = req.body as z.infer<typeof projectMoveSessionsSchema>;
    const moveResult = await moveProjectSessions({
      from, to, sessionIds, dryRun: dryRun ?? true,
      beforeApply: () => {
        const sessions = this.dbManager.getSessionStore().db.prepare(
          'SELECT id FROM sdk_sessions WHERE project = ? AND memory_session_id IN (SELECT value FROM json_each(?))'
        ).all(from, JSON.stringify(sessionIds)) as Array<{ id: number }>;
        if (sessions.some(session => this.sessionManager.getSession(session.id))) {
          throw new AppError('A selected session is still active; move it after it ends', 409);
        }
      },
    });
    if (!moveResult.dryRun && moveResult.totals.sessionsMoved > 0) {
      emitContextInvalidation('all', 'project-session-move', 'removal');
      this.dbManager.getCloudSync()?.notify();
    }
    res.json(moveResult);
  });

  private handleImport = this.wrapHandler((req: Request, res: Response): void => {
    const { sessions, summaries, observations, prompts } = req.body;

    const store = this.dbManager.getSessionStore();
    const importer = new MemoryRowImporter(store);
    const chromaSync = this.dbManager.getChromaSync();
    const chromaJobs = this.importChromaJobs;
    const pending = this.importChromaPending;
    const notePending = (project: string, kind: 'observations' | 'summaries' | 'prompts', id: number): void => {
      let ids = pending.get(project);
      if (!ids) { ids = { observations: [], summaries: [], prompts: [] }; pending.set(project, ids); }
      ids[kind].push(id);
    };

    importer.importSessions(sessions);
    importer.importSummaries(summaries);

    if (Array.isArray(observations)) {
      const importedObservations = importer.importObservations(observations);

      if (chromaSync && importedObservations.length > 0) {
        const safeParseJson = (val: string | null): string[] => {
          if (!val) return [];
          try { return JSON.parse(val); } catch { return []; }
        };

        const syncOne = async ({ id, obs }: { id: number; obs: any }, project: string) => {
          // Index the canonical string columns SQLite actually saved, including
          // accepted numeric/boolean legacy values coerced by its TEXT affinity.
          const lists = store.db.prepare('SELECT text, facts, concepts FROM observations WHERE id = ?')
            .get(id) as { text: string | null; facts: string | null; concepts: string | null } | undefined;
          if (!lists) return;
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
            text: lists.text,
            type: obs.type || 'discovery',
            title: obs.title || null,
            subtitle: obs.subtitle || null,
            facts: parseStringListField(lists.facts, 'facts', id),
            narrative: obs.narrative || null,
            concepts: parseStringListField(lists.concepts, 'concepts', id),
            files_read: safeParseJson(obs.files_read),
            files_modified: safeParseJson(obs.files_modified),
            // Keep the merge target so target-scoped semantic search finds the row.
            merged_into_project: typeof obs.merged_into_project === 'string' && obs.merged_into_project
              ? obs.merged_into_project : null,
          };

          await chromaSync.syncObservation(
            id,
            obs.memory_session_id,
            project,
            parsedObs,
            obs.prompt_number || 0,
            obs.created_at_epoch,
            platformSource
          ).catch(err => {
            logChromaWriteFailure('CHROMA', 'Import ChromaDB sync failed', { id }, err);
          });
        };

        for (const row of importedObservations) {
          const saved = store.db.query('SELECT project FROM observations WHERE id = ?').get(row.id) as { project: string };
          notePending(saved.project, 'observations', row.id);
          chromaJobs.push(() => syncOne(row, saved.project));
        }
      }
    }

    importer.importPrompts(prompts);

    if (chromaSync) {
      // Read committed SQLite values, including TEXT affinity and the local
      // session chosen during restore. Exported row/session IDs are not local IDs.
      const loadSummary = (id: number): StoredSummary | undefined => store.db.query(`
        SELECT ss.*, COALESCE(ss.prompt_number, 0) AS prompt_number,
          COALESCE(NULLIF(s.platform_source, ''), 'claude') AS platform_source
        FROM session_summaries ss LEFT JOIN sdk_sessions s ON s.memory_session_id = ss.memory_session_id
        WHERE ss.id = ?
      `).get(id) as StoredSummary | undefined;
      const loadPrompt = (id: number, platformSource: string): StoredUserPrompt | undefined => store.db.query(`
        SELECT up.*, COALESCE(s.memory_session_id, up.content_session_id) AS memory_session_id,
          COALESCE(s.project, 'unknown') AS project,
          COALESCE(NULLIF(s.platform_source, ''), ?) AS platform_source
        FROM user_prompts up LEFT JOIN sdk_sessions s ON s.id = up.session_db_id
        WHERE up.id = ?
      `).get(platformSource, id) as StoredUserPrompt | undefined;

      for (const id of importer.importedIds.summaries) {
        const row = loadSummary(id);
        if (!row) continue;
        // A later live write can advance the watermark while an import waits
        // or fails. Keep every accepted row retryable until its write succeeds.
        notePending(row.project, 'summaries', id);
        chromaJobs.push(async () => {
          const current = loadSummary(id);
          if (!current) return;
          await chromaSync.syncSummary(id, current.memory_session_id, current.project, current,
            current.prompt_number, current.created_at_epoch, normalizePlatformSource(current.platform_source), false,
            () => { const row = loadSummary(id); return row && { row, replaceExisting: false }; }
          ).catch(err => logChromaWriteFailure('CHROMA', 'Imported summary ChromaDB sync failed', { id }, err));
        });
      }
      for (const id of importer.importedIds.prompts) {
        const platformSource = 'claude';
        const row = loadPrompt(id, platformSource);
        if (!row) continue;
        notePending(row.project, 'prompts', id);
        chromaJobs.push(async () => {
          const current = loadPrompt(id, platformSource);
          if (!current) return;
          await chromaSync.syncUserPrompt(id, current.memory_session_id, current.project, current.prompt_text,
            current.prompt_number, current.created_at_epoch, current.platform_source,
            () => loadPrompt(id, platformSource)
          ).catch(err => logChromaWriteFailure('CHROMA', 'Imported prompt ChromaDB sync failed', { id }, err));
        });
      }
      // Persist each project's batch once, not once per imported row.
      for (const [project, ids] of pending) {
        if (ids.observations.length) ChromaSyncState.markPending(project, 'observations', ids.observations);
        if (ids.summaries.length) ChromaSyncState.markPending(project, 'summaries', ids.summaries);
        if (ids.prompts.length) ChromaSyncState.markPending(project, 'prompts', ids.prompts);
      }
      // Share the observation import's existing bound across all three kinds.
      const CHROMA_SYNC_CONCURRENCY = 8;
      const scheduledJobs = chromaJobs.splice(0);
      pending.clear();
      void (async () => {
        for (let i = 0; i < scheduledJobs.length; i += CHROMA_SYNC_CONCURRENCY) {
          await Promise.all(scheduledJobs.slice(i, i + CHROMA_SYNC_CONCURRENCY).map(job => job()));
        }
      })().catch(err => logger.error('CHROMA', 'Import ChromaDB batch sync failed', {}, err as Error));
    }


    const rejectedCounts = importer.rejectedCounts();
    if (Object.values(rejectedCounts).some(count => count > 0)) {
      logger.warn('HTTP', 'Import rejected rows', rejectedCounts);
    }

    emitContextInvalidation('all', 'import', 'removal');
    res.json({
      success: true,
      stats: { ...importer.stats, ...rejectedCounts },
      rejected: importer.rejected,
      sessionIdentities: importer.sessionIdentities(),
    });
  });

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
      emitContextInvalidation('all', 'import-existing-memory', 'removal');
      if (indexing) this.catchUpSearchIndex(store);
    }
    res.json(result);
  });

  private catchUpSearchIndex(store: SessionStore, attemptsLeft = SEARCH_INDEX_CATCH_UP_ATTEMPTS): void {
    ChromaSync.backfillAllProjects(store).then(completed => {
      if (completed || attemptsLeft <= 1) return;
      setTimeout(() => this.catchUpSearchIndex(store, attemptsLeft - 1), SEARCH_INDEX_CATCH_UP_DELAY_MS).unref?.();
    }).catch(error => {
      logger.error('CHROMA_SYNC', 'Search index catch-up after an import failed; the next worker start retries it', {}, error as Error);
    });
  }
}
