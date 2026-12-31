import type { Application, Request, RequestHandler, Response } from 'express';
import { z, type ZodTypeAny } from 'zod';
import { setTimeout as delay } from 'node:timers/promises';
import type { RouteHandler } from '../../../services/server/Server.js';
import { AppError } from '../../../services/server/ErrorHandler.js';
import { listingOffsetCapMessage } from '../../../shared/listing-offset-cap.js';
import { CreateAgentEventSchema } from '../../../core/schemas/agent-event.js';
import { withPostgresTransaction, type PostgresPool } from '../../../storage/postgres/pool.js';
import {
  PostgresAgentEventsRepository,
  type CreatePostgresAgentEventInput,
  type PostgresAgentEvent,
} from '../../../storage/postgres/agent-events.js';
import {
  PostgresObservationGenerationJobEventsRepository,
  PostgresObservationGenerationJobRepository,
  type PostgresObservationGenerationJob,
} from '../../../storage/postgres/generation-jobs.js';
import { PostgresAuthRepository } from '../../../storage/postgres/auth.js';
import { PostgresObservationRepository, PostgresObservationSourcesRepository, type PostgresObservation } from '../../../storage/postgres/observations.js';
import { EmptyMemoryContentError } from '../../../storage/postgres/content-privacy.js';
import { sanitizeSpoolValue } from '../../../shared/spool-privacy.js';
import { PostgresProjectsRepository } from '../../../storage/postgres/projects.js';
import { logger } from '../../../utils/logger.js';
import { isValidAdvertisedHost } from '../../middleware/request-auth-helpers.js';
import { apiKeyPrefix, hashApiKeyAsync } from '../../auth/api-key-hash.js';
import { requirePostgresPermission } from '../../middleware/postgres-auth.js';
import { PERMISSIONS, WRITE_SCOPE, type PermissionAction } from '../../auth/permissions.js';
import { PostgresDataDeletionRepository } from '../../../storage/postgres/data-deletion.js';
import { requestIdMiddleware } from '../../middleware/request-id.js';
import type { ActiveServerQueueManager } from '../../runtime/ActiveServerQueueManager.js';
import type { ServerQueueManager } from '../../runtime/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createRecallMcpServer, type RecallBackend } from '../../mcp/recall-mcp-server.js';
import { serverUsageGuards } from '../../middleware/usage-guards.js';
import { PostgresUsageRepository } from '../../../storage/postgres/usage.js';
import type { GenerationLedger, GenerationStatus } from '../../generation/ledger.js';
import { ensureQueuedJobPublished } from '../../generation/reconcileQueuedJobs.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { PostgresServerSessionsRepository, type PostgresServerSession } from '../../../storage/postgres/server-sessions.js';
import { IngestEventsService, type EnqueueOutcome } from '../../services/IngestEventsService.js';
import { EndSessionService } from '../../services/EndSessionService.js';
import { ReindexObservationService } from '../../services/ReindexObservationService.js';
import { openHostedMemoryExport } from '../../services/HostedMemoryExport.js';
import { defaultExportFileName } from '../../../services/import/export-file-name.js';
import { writeLinesToResponse } from '../../../shared/stream-lines.js';
import { laneForSourceType, type ServerGenerationJobKind } from '../../jobs/types.js';
import type { ObservationGenerationJobSourceType } from '../../../storage/postgres/generation-jobs.js';
import { normalizePlatformSource, normalizePlatformSourceOrNull } from '../../../shared/platform-source.js';
import { resolveDateBound } from '../../../shared/date-bounds.js';
import { branchOfMetadata, normalizeBranch } from '../../../shared/branch-name.js';
import { hostedProjectName } from '../../../shared/hosted-project-name.js';
import { CONTEXT_BRANCH_BONUS, SEARCH_BRANCH_BONUS, rankByBranch } from '../../../shared/branch-rank.js';

import {
  SERVER_CONTEXT_MAX_LIMIT,
  SERVER_CONTEXT_QUERY_DEFAULT_LIMIT,
  SERVER_CONTEXT_RECENT_DEFAULT_LIMIT,
} from '../../../shared/server-context-limits.js';

const BRANCH_SEARCH_POOL = 100;
const MEMORY_EARLIEST_EPOCH_MS = Date.UTC(2000, 0, 1);
const MEMORY_FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

const SOURCE_ADAPTER_DEFAULT = 'api';
const PostgresCreateAgentEventSchema = CreateAgentEventSchema.extend({
  sourceEventId: z.string().min(1).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

declare const __DEFAULT_PACKAGE_VERSION__: string;
const MCP_SERVER_VERSION =
  typeof __DEFAULT_PACKAGE_VERSION__ !== 'undefined' ? __DEFAULT_PACKAGE_VERSION__ : '0.0.0-dev';

export function mcpConnectUrl(req: Pick<Request, 'protocol' | 'get'>): string | null {
  const configured = (process.env.MEMINDEX_PUBLIC_URL ?? '').trim();
  if (configured) return `${configured.replace(/\/+$/, '')}/v1/mcp`;
  const hostHeader = req.get('host');
  const host = hostHeader === undefined ? 'localhost' : hostHeader.trim();
  if (!isValidAdvertisedHost(host)) return null;
  // Behind a trusted proxy the protocol comes from a request header, so it gets the same care as the Host.
  if (req.protocol !== 'http' && req.protocol !== 'https') return null;
  return `${req.protocol}://${host}/v1/mcp`;
}
/** Where an OAuth client learns how to sign in; null (no challenge) when the server has no public address. */
export function mcpResourceMetadataUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const base = (env.MEMINDEX_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  return base ? `${base}/.well-known/oauth-protected-resource/v1/mcp` : null;
}
export function mcpConnectCommand(mcpUrl: string, key: string): string {
  return `claude mcp add --transport http memindex ${mcpUrl} --header "Authorization: Bearer ${key}"`;
}

export interface ServerV1PostgresRoutesOptions {
  pool: PostgresPool;
  queueManager: ServerQueueManager;
  authMode?: string;
  allowLocalDevBypass?: boolean;
  /** Where MEMINDEX_PUBLIC_URL is read from; the process environment when not given. */
  env?: NodeJS.ProcessEnv;
  getEventQueue?: () => ReturnType<ActiveServerQueueManager['getQueue']> | null;
  getSummaryQueue?: () => ReturnType<ActiveServerQueueManager['getQueue']> | null;
  getReindexQueue?: () => ReturnType<ActiveServerQueueManager['getQueue']> | null;
  /** Adds the team's plan and any waiting notes to its usage and its session-start context. */
  ledger?: GenerationLedger | undefined;
}

interface BatchPreValidationFailure {
  status: number;
  body: { error: string; message: string };
}

const EVENT_QUERY_SCHEMA = z.object({
  generate: z.union([z.literal('true'), z.literal('false')]).optional(),
  wait: z.union([z.literal('true'), z.literal('false')]).optional(),
});

const EXPORT_QUERY_SCHEMA = z.object({
  projectId: z.string().trim().min(1).max(200).optional(),
  project: z.string().trim().min(1).max(500).optional(),
});

const WAIT_TIMEOUT_MS = 30_000;
const WAIT_POLL_INTERVAL_MS = 100;
const TERMINAL_JOB_STATUSES: readonly PostgresObservationGenerationJob['status'][] = [
  'completed',
  'failed',
  'cancelled',
];

async function waitForTerminalJob(
  jobRepo: PostgresObservationGenerationJobRepository,
  job: PostgresObservationGenerationJob,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ job: PostgresObservationGenerationJob; timedOut: boolean }> {
  if (TERMINAL_JOB_STATUSES.includes(job.status)) {
    return { job, timedOut: false };
  }
  const deadline = Date.now() + (options.timeoutMs ?? WAIT_TIMEOUT_MS);
  const { signal } = options;
  let current = job;
  while (Date.now() < deadline && !signal?.aborted) {
    try {
      await delay(WAIT_POLL_INTERVAL_MS, undefined, { signal });
    } catch (error) {
      if (signal?.aborted) break;
      throw error;
    }
    if (signal?.aborted) break;
    const refreshed = await jobRepo.getByIdForScope({
      id: job.id,
      projectId: job.projectId,
      teamId: job.teamId,
    });
    if (!refreshed) {
      return { job: current, timedOut: false };
    }
    current = refreshed;
    if (TERMINAL_JOB_STATUSES.includes(refreshed.status)) {
      return { job: refreshed, timedOut: false };
    }
  }
  return { job: current, timedOut: !signal?.aborted };
}

function responseWaitSignal(res: Response): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const socket = res.socket;
  const onClose = () => controller.abort();
  res.once('close', onClose);
  socket?.once('close', onClose);
  if (res.destroyed || res.writableEnded || socket?.destroyed) onClose();
  return {
    signal: controller.signal,
    dispose: () => {
      res.off('close', onClose);
      socket?.off('close', onClose);
    },
  };
}

// SQLSTATE class 22 (data exception: bad encoding, value out of range, invalid
// text representation...) means the row can never be stored as sent. Answer 4xx
// so the hook spool quarantines it, instead of a 500 it replays on every hook
// for the whole retry window.
export function isPostgresDataException(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('22');
}

function buildRequestGuards(pool: PostgresPool): { guards: RequestHandler[]; writeGuards: RequestHandler[] } {
  return { guards: serverUsageGuards(pool), writeGuards: serverUsageGuards(pool, { write: true }) };
}

export function permissionChain(options: {
  pool: PostgresPool;
  authMode?: string;
  allowLocalDevBypass?: boolean;
}): (action: PermissionAction, extra?: { bearerChallenge?: () => string | null }) => RequestHandler[] {
  const { guards, writeGuards } = buildRequestGuards(options.pool);
  return (action, extra) => [
    requirePostgresPermission(options.pool, action, {
      authMode: options.authMode,
      allowLocalDevBypass: options.allowLocalDevBypass,
      bearerChallenge: extra?.bearerChallenge,
    }),
    ...(PERMISSIONS[action].scope === WRITE_SCOPE ? writeGuards : guards),
  ];
}

export class ServerV1PostgresRoutes implements RouteHandler {
  private readonly ingestEvents: IngestEventsService;
  private readonly endSession: EndSessionService;
  private readonly reindexObservation: ReindexObservationService;

  /** What the ledger says about this team; never an error for the caller, since the notes are safe either way. */
  private async generationStatus(teamId: string): Promise<GenerationStatus | null> {
    try {
      return await this.options.ledger?.status?.(this.options.pool, teamId) ?? null;
    } catch (error) {
      logger.warn('SYSTEM', 'generation status could not be read', { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  constructor(private readonly options: ServerV1PostgresRoutesOptions) {
    this.ingestEvents = new IngestEventsService({
      pool: options.pool,
      resolveEventQueue: () => this.resolveQueue('event') as never,
    });
    this.endSession = new EndSessionService({
      pool: options.pool,
      resolveSummaryQueue: () => this.resolveQueue('summary') as never,
    });
    this.reindexObservation = new ReindexObservationService({
      pool: options.pool,
      resolveReindexQueue: () => this.resolveQueue('reindex') as never,
    });
  }

  getIngestEventsService(): IngestEventsService {
    return this.ingestEvents;
  }

  getEndSessionService(): EndSessionService {
    return this.endSession;
  }

  setupRoutes(app: Application): void {
    app.use('/v1', requestIdMiddleware());
    const can = permissionChain(this.options);

    app.get('/v1/usage', can('usage.read'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
      const usage = await new PostgresUsageRepository(this.options.pool).summarize({ teamId, since: monthStart });
      const generation = await this.generationStatus(teamId);
      res.status(200).json({ since: monthStart.toISOString(), usage, ...(generation ? { generation } : {}) });
    }));

    app.post('/v1/keys', can('key.create'), this.handleCreate(
      z.object({
        label: z.string().max(120).optional(),
        expiresInDays: z.number().int().positive().max(365).optional(),
      }),
      async (req, res, body) => {
        const teamId = this.requireTeamId(req, res);
        if (!teamId) return;
        const actorId = req.authContext?.userId ?? null;
        if (!actorId) {
          res.status(403).json({ error: 'Forbidden', message: 'A key must belong to a team member; sign in with your API key' });
          return;
        }
        const mcpUrl = mcpConnectUrl(req);
        if (mcpUrl === null) {
          res.status(400).json({
            error: 'InvalidHost',
            message: 'The Host header is not a usable hostname. Set MEMINDEX_PUBLIC_URL or send a valid Host header.',
          });
          return;
        }
        const raw = `mi_${randomBytes(24).toString('hex')}`;
        const keyHash = await hashApiKeyAsync(raw);
        const expiresAt = body.expiresInDays
          ? new Date(Date.now() + body.expiresInDays * 86_400_000)
          : null;
        let key;
        try {
          key = await withPostgresTransaction(this.options.pool, client => new PostgresAuthRepository(client).createApiKeyWithPrefix({
            keyHash,
            keyPrefix: apiKeyPrefix(raw),
            teamId,
            projectId: req.authContext?.projectId ?? null,
            actorId,
            scopes: ['memories:read'],
            expiresAt,
          }));
        } catch (error) {
          if (error instanceof Error && error.message === 'actor_id must be a member of team_id') {
            res.status(403).json({ error: 'Forbidden', message: 'Your role does not allow this action' });
            return;
          }
          throw error;
        }
        await this.auditWrite(req, 'api_key.created', key.id, key.projectId, {
          scopes: key.scopes, expiresAt: expiresAt?.toISOString() ?? null, member: actorId,
        });
        void body.label;
        res.status(201).json({
          id: key.id,
          apiKey: raw,
          scopes: ['memories:read'],
          expiresAt: expiresAt?.toISOString() ?? null,
          mcpUrl,
          connectCommand: mcpConnectCommand(mcpUrl, raw),
        });
      },
    ));

    app.get('/v1/connect', can('memory.read'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const mcpUrl = mcpConnectUrl(req);
      if (mcpUrl === null) {
        res.status(400).json({
          error: 'InvalidHost',
          message: 'The Host header is not a usable hostname. Set MEMINDEX_PUBLIC_URL or send a valid Host header.',
        });
        return;
      }
      res.status(200).json({
        mcpUrl,
        connectCommand: mcpConnectCommand(mcpUrl, '<YOUR_API_KEY>'),
        hint: 'POST /v1/keys (an admin or owner, with read and write scopes) to mint a read-only key for this link.',
      });
    }));

    app.post('/v1/events', can('memory.write'), this.asyncHandler(async (req, res) => {
      const parsedQuery = EVENT_QUERY_SCHEMA.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: 'ValidationError', issues: parsedQuery.error.issues });
        return;
      }
      const generate = parsedQuery.data.generate !== 'false';
      const wait = parsedQuery.data.wait === 'true';

      const result = PostgresCreateAgentEventSchema.safeParse(req.body);
      if (!result.success) {
        res.status(400).json({ error: 'ValidationError', issues: result.error.issues });
        return;
      }
      const body = result.data;
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      if (!this.ensureProjectAllowed(req, res, body.projectId)) return;

      const insertInput = this.toAgentEventInput(body, teamId, (req.body as Record<string, unknown> | null)?.branch);
      await this.applyContentSessionLinks([insertInput], [req.body], teamId, !req.authContext?.projectId);
      let event: PostgresAgentEvent;
      let outbox: PostgresObservationGenerationJob | null = null;
      let enqueueState: EnqueueOutcome = 'skipped';
      const ingestOptions = {
        generate,
        source: 'http_post_v1_events',
        apiKeyId: req.authContext?.apiKeyId ?? null,
        actorId: await this.resolveActorId(req),
        sourceAdapter: insertInput.sourceAdapter,
        requestId: req.requestId ?? null,
      };
      try {
        const result = await this.ingestEvents.ingestOne(insertInput, ingestOptions);
        event = result.event;
        outbox = result.outbox;
        enqueueState = result.enqueueState;
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'event.write ingest failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'event.write');
        return;
      }

      await this.auditWrite(req, 'event.received', event.id, event.projectId, {
        sourceAdapter: event.sourceAdapter,
        sourceEventId: event.sourceEventId,
        eventType: event.eventType,
        serverSessionId: event.serverSessionId,
        generationJobId: outbox?.id ?? null,
      });

      if (wait) {
        const waiting = responseWaitSignal(res);
        try {
          let resolved = outbox;
          let waitTimedOut = false;
          if (outbox) {
            const jobRepo = new PostgresObservationGenerationJobRepository(this.options.pool);
            const result = await waitForTerminalJob(jobRepo, outbox, { signal: waiting.signal });
            resolved = result.job;
            waitTimedOut = result.timedOut;
          }
          if (waiting.signal.aborted) return;
          res.status(201).json({
            event: serializeEvent(event, canReadMemories(req)),
            generationJob: resolved ? serializeJobStatusResponse(resolved, enqueueState) : null,
            ...(waitTimedOut ? { waitTimedOut: true } : {}),
          });
        } finally {
          waiting.dispose();
        }
        return;
      }

      res.status(201).json({
        event: serializeEvent(event, canReadMemories(req)),
        ...(outbox
          ? { generationJob: serializeGenerationJob(outbox, enqueueState) }
          : {}),
      });
    }));

    app.post('/v1/events/batch', can('memory.write'), this.asyncHandler(async (req, res) => {
      const parsedQuery = EVENT_QUERY_SCHEMA.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: 'ValidationError', issues: parsedQuery.error.issues });
        return;
      }
      const generate = parsedQuery.data.generate !== 'false';
      const wait = parsedQuery.data.wait === 'true';

      const batchSchema = z.array(PostgresCreateAgentEventSchema).min(1).max(500);
      const result = batchSchema.safeParse(req.body);
      if (!result.success) {
        res.status(400).json({ error: 'ValidationError', issues: result.error.issues });
        return;
      }
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const failure = preValidateBatch(req, result.data);
      if (failure) {
        res.status(failure.status).json(failure.body);
        return;
      }

      const rawItems: unknown[] = Array.isArray(req.body) ? req.body : [];
      const inputs = result.data.map((item, index) => this.toAgentEventInput(
        item,
        teamId,
        (rawItems[index] as Record<string, unknown> | null | undefined)?.branch,
      ));
      await this.applyContentSessionLinks(
        inputs,
        Array.isArray(req.body) ? req.body : result.data,
        teamId,
        !req.authContext?.projectId,
      );

      let inserted: { event: PostgresAgentEvent; outbox: PostgresObservationGenerationJob | null }[] = [];
      let enqueueResults: EnqueueOutcome[] = [];
      const batchIngestOptions = {
        generate,
        source: 'http_post_v1_events_batch',
        apiKeyId: req.authContext?.apiKeyId ?? null,
        actorId: await this.resolveActorId(req),
        sourceAdapter: null,
        requestId: req.requestId ?? null,
      };
      try {
        const ingested = await this.ingestEvents.ingestBatch(inputs, batchIngestOptions);
        inserted = ingested.map(({ event, outbox }) => ({ event, outbox }));
        enqueueResults = ingested.map(({ enqueueState }) => enqueueState);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'event.batch_write ingest failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'event.batch_write');
        return;
      }

      await this.auditWrite(req, 'event.batch_received', null, null, {
        eventCount: inserted.length,
        generationJobIds: inserted.map(({ outbox }) => outbox?.id ?? null).filter(Boolean),
      });

      if (wait) {
        const waiting = responseWaitSignal(res);
        try {
          const jobRepo = new PostgresObservationGenerationJobRepository(this.options.pool);
          const waitDeadline = Date.now() + WAIT_TIMEOUT_MS;
          const resolved: { event: PostgresAgentEvent; outbox: PostgresObservationGenerationJob | null; timedOut: boolean }[] = [];
          for (const item of inserted) {
            if (waiting.signal.aborted) return;
            if (!item.outbox) {
              resolved.push({ event: item.event, outbox: null, timedOut: false });
              continue;
            }
            const remaining = Math.max(0, waitDeadline - Date.now());
            const result = await waitForTerminalJob(jobRepo, item.outbox, { timeoutMs: remaining, signal: waiting.signal });
            resolved.push({ event: item.event, outbox: result.job, timedOut: result.timedOut });
          }
          if (waiting.signal.aborted) return;
          const anyTimedOut = resolved.some(r => r.timedOut);
          res.status(201).json({
            events: resolved.map(({ event, outbox, timedOut }, index) => ({
              event: serializeEvent(event, canReadMemories(req)),
              generationJob: outbox
                ? serializeJobStatusResponse(outbox, enqueueResults[index]!)
                : null,
              ...(timedOut ? { waitTimedOut: true } : {}),
            })),
            ...(anyTimedOut ? { waitTimedOut: true } : {}),
          });
        } finally {
          waiting.dispose();
        }
        return;
      }

      res.status(201).json({
        events: inserted.map(({ event, outbox }, index) => ({
          event: serializeEvent(event, canReadMemories(req)),
          ...(outbox
            ? { generationJob: serializeGenerationJob(outbox, enqueueResults[index]!) }
            : {}),
        })),
      });
    }));

    app.get('/v1/events/:id', can('memory.read'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const id = this.routeParam(req.params.id);
      const eventsRepo = new PostgresAgentEventsRepository(this.options.pool);
      const fullEvent = await this.loadScopedById(req, res, {
        id,
        teamId,
        table: 'agent_events',
        notFound: 'Event not found',
        load: (projectId) => eventsRepo.getByIdForScope({ id, projectId, teamId }),
      });
      if (!fullEvent) return;
      res.json({ event: serializeEvent(fullEvent) });
    }));

    app.get('/v1/events/:id/observations', can('memory.read'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const id = this.routeParam(req.params.id);

      const eventResult = await this.options.pool.query(
        `SELECT id, project_id FROM agent_events WHERE id = $1 AND team_id = $2`,
        [id, teamId],
      );
      const eventRow = eventResult.rows[0] as undefined | { id: string; project_id: string };
      if (!eventRow || this.isOutsideKeyProject(req, eventRow.project_id)) {
        res.status(404).json({ error: 'NotFound', message: 'Event not found' });
        return;
      }

      const obsResult = await this.options.pool.query(
        `
          SELECT o.id, o.project_id, o.team_id, o.server_session_id, o.kind, o.content,
                 o.metadata, o.generation_key, o.created_by_job_id, o.created_at, o.updated_at,
                 os.id AS source_id_pk, os.source_type, os.source_id, os.generation_job_id, os.created_at AS source_created_at
          FROM observation_sources os
          INNER JOIN observations o ON o.id = os.observation_id
          WHERE os.source_type = 'agent_event'
            AND os.source_id = $1
            AND o.team_id = $2
            AND o.project_id = $3
          ORDER BY o.created_at ASC
        `,
        [eventRow.id, teamId, eventRow.project_id],
      );

      await this.auditWrite(req, 'observation.read', eventRow.id, eventRow.project_id, {
        mode: 'event_observations',
        eventId: eventRow.id,
        resultCount: obsResult.rows.length,
        observationIds: obsResult.rows.map(r => r.id),
      });

      res.json({
        eventId: eventRow.id,
        observations: obsResult.rows.map(serializeObservationWithSource),
      });
    }));

    app.get('/v1/teams/:teamId/jobs', can('memory.read'), this.asyncHandler(async (req, res) => {
      const callerTeamId = this.requireTeamId(req, res);
      if (!callerTeamId) return;
      const targetTeamId = this.routeParam(req.params.teamId);
      if (!targetTeamId) {
        res.status(400).json({ error: 'ValidationError', message: 'teamId required' });
        return;
      }
      if (targetTeamId !== callerTeamId) {
        res.status(404).json({ error: 'NotFound', message: 'Team not found' });
        return;
      }
      const callerProjectId = req.authContext?.projectId ?? null;
      const { status, limit, offset } = parseJobListingQuery(req);
      let jobs: JobListRow[] = [];
      let total = 0;
      try {
        ({ jobs, total } = await this.listJobsForScope({
          teamId: callerTeamId,
          projectId: callerProjectId,
          status,
          limit,
          offset,
        }));
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'team.jobs.list query failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'team.jobs.list');
        return;
      }
      await this.auditWrite(req, 'observation.read', null, callerProjectId, {
        mode: 'team_jobs',
        teamId: callerTeamId,
        projectId: callerProjectId,
        status,
        limit,
        offset,
        resultCount: jobs.length,
      });
      res.status(200).json({
        jobs: jobs.map(row => serializeJobListEntry(row)),
        total,
        limit,
        offset,
      });
    }));

    app.get('/v1/projects/:projectId/jobs', can('memory.read'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const projectId = this.routeParam(req.params.projectId);
      if (!projectId) {
        res.status(400).json({ error: 'ValidationError', message: 'projectId required' });
        return;
      }
      const projectResult = await this.options.pool.query<{ id: string }>(
        'SELECT id FROM projects WHERE id = $1 AND team_id = $2',
        [projectId, teamId],
      );
      if (projectResult.rows.length === 0) {
        res.status(404).json({ error: 'NotFound', message: 'Project not found' });
        return;
      }
      const callerProjectId = req.authContext?.projectId ?? null;
      if (callerProjectId && callerProjectId !== projectId) {
        res.status(404).json({ error: 'NotFound', message: 'Project not found' });
        return;
      }

      const { status, limit, offset } = parseJobListingQuery(req);
      let jobs: JobListRow[] = [];
      let total = 0;
      try {
        ({ jobs, total } = await this.listJobsForScope({
          teamId,
          projectId,
          status,
          limit,
          offset,
        }));
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'project.jobs.list query failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'project.jobs.list');
        return;
      }
      await this.auditWrite(req, 'observation.read', null, projectId, {
        mode: 'project_jobs',
        teamId,
        projectId,
        status,
        limit,
        offset,
        resultCount: jobs.length,
      });
      res.status(200).json({
        jobs: jobs.map(row => serializeJobListEntry(row)),
        total,
        limit,
        offset,
      });
    }));

    app.get('/v1/jobs', can('memory.read'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const callerProjectId = req.authContext?.projectId ?? null;
      const includeRaw = typeof req.query.include === 'string' ? req.query.include : '';
      const includePayload = includeRaw.split(',').map(p => p.trim()).includes('payload');
      const callerScopes = req.authContext?.scopes ?? [];
      const isAdmin = callerScopes.includes('*') || callerScopes.includes('admin')
        || callerScopes.includes('memories:admin');
      if (includePayload && !isAdmin) {
        res.status(403).json({
          error: 'Forbidden',
          message: '`include=payload` requires admin scope',
        });
        return;
      }
      const { status, sourceType, limit, offset, since } = parseGenericJobListingQuery(req);
      let jobs: JobListRow[] = [];
      let total = 0;
      try {
        ({ jobs, total } = await this.listJobsForScope({
          teamId, projectId: callerProjectId, status, sourceType, limit, offset, since,
        }));
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'jobs.list query failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'jobs.list');
        return;
      }
      await this.auditWrite(req, 'observation.read', null, callerProjectId, {
        mode: 'jobs_list',
        teamId,
        projectId: callerProjectId,
        status,
        sourceType,
        limit,
        offset,
        since: since ? since.toISOString() : null,
        resultCount: jobs.length,
        includePayload,
        requestId: req.requestId ?? null,
      });
      res.status(200).json({
        jobs: jobs.map(row => serializeJobListEntry(row, { includePayload })),
        total,
        limit,
        offset,
        requestId: req.requestId ?? null,
      });
    }));

    app.get('/v1/jobs/:id', can('memory.read'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const id = this.routeParam(req.params.id);
      const repo = new PostgresObservationGenerationJobRepository(this.options.pool);
      const job = await this.loadScopedById(req, res, {
        id,
        teamId,
        table: 'observation_generation_jobs',
        notFound: 'Generation job not found',
        load: (projectId) => repo.getByIdForScope({ id, projectId, teamId }),
      });
      if (!job) return;
      res.json({ generationJob: serializeGenerationJobStatus(job) });
    }));

    app.post('/v1/jobs/:id/retry', can('memory.write'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const id = this.routeParam(req.params.id);
      const result = await this.retryGenerationJob(req, res, id, teamId);
      if (!result) return;
      res.status(200).json({
        generationJob: serializeGenerationJobStatus(result.job),
        retriedCount: result.retriedCount,
        alreadyQueued: result.alreadyQueued,
        requestId: req.requestId ?? null,
      });
    }));

    app.post('/v1/jobs/:id/cancel', can('memory.write'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const id = this.routeParam(req.params.id);
      const result = await this.cancelGenerationJob(req, res, id, teamId);
      if (!result) return;
      res.status(200).json({
        generationJob: serializeGenerationJobStatus(result.job),
        alreadyCancelled: result.alreadyCancelled,
        requestId: req.requestId ?? null,
      });
    }));

    app.post('/v1/sessions/start', can('memory.write'), this.handleCreate(
      z.object({
        projectId: z.string().min(1),
        externalSessionId: z.string().min(1).optional(),
        contentSessionId: z.string().min(1).nullable().optional(),
        agentId: z.string().min(1).nullable().optional(),
        agentType: z.string().min(1).nullable().optional(),
        platformSource: z.string().min(1).nullable().optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
      async (req, res, body) => {
        const teamId = this.requireTeamId(req, res);
        if (!teamId) return;
        if (!this.ensureProjectAllowed(req, res, body.projectId)) return;
        const repo = new PostgresServerSessionsRepository(this.options.pool);
        const platformSource = normalizePlatformSourceOrNull(body.platformSource);
        try {
          const projects = new PostgresProjectsRepository(this.options.pool);
          if (!await projects.getByIdForTeam(body.projectId, teamId)) {
            res.status(403).json({ error: 'Forbidden', message: 'project_id must belong to team_id' });
            return;
          }
          const localProject = body.metadata?.project;
          const routeByName = !req.authContext?.projectId && typeof localProject === 'string' && !!localProject.trim();
          const projectId = routeByName
            ? (await withPostgresTransaction(this.options.pool, client =>
              new PostgresProjectsRepository(client).findOrCreateByName({
                teamId, name: hostedProjectName(localProject),
              }))).id
            : body.projectId;
          const metadata = { ...(body.metadata ?? {}) };
          // Hooks keep sending their configured project id after session start.
          // Only this server-written link may redirect those later writes.
          delete metadata.hostedSourceProjectId;
          if (routeByName) metadata.hostedSourceProjectId = body.projectId;
          if (body.externalSessionId) {
            const existing = await repo.findByExternalIdForScope({
              externalSessionId: body.externalSessionId,
              projectId,
              teamId,
              platformSource,
              // Stop repeats session start without the project metadata sent by
              // the prompt hook. Keep its named session and full metadata.
              allowProjectRouting: !routeByName && !req.authContext?.projectId,
            });
            if (existing) {
              res.status(200).json({ session: serializeSessionWriteReceipt(req, existing) });
              return;
            }
          }
          const createInput = {
            projectId,
            teamId,
            externalSessionId: body.externalSessionId ?? null,
            contentSessionId: body.contentSessionId ?? null,
            agentId: body.agentId ?? null,
            agentType: body.agentType ?? null,
            platformSource,
            metadata,
          };
          let session;
          try {
            session = await repo.create(createInput);
          } catch (error) {
            const pgCode = error instanceof Error
              ? (error as Error & { code?: string }).code
              : (error as { code?: string } | null)?.code;
            if (body.externalSessionId && pgCode === '23505') {
              const racedRow = await repo.findByExternalIdForScope({
                externalSessionId: body.externalSessionId,
                projectId,
                teamId,
                platformSource,
              });
              if (racedRow) {
                res.status(200).json({ session: serializeSessionWriteReceipt(req, racedRow) });
                return;
              }
            }
            throw error;
          }
          await this.auditWrite(req, 'session.write', session.id, session.projectId);
          res.status(201).json({ session: serializeSessionWriteReceipt(req, session) });
        } catch (error) {
          this.handleDbError(error, res, 'session.write');
        }
      },
    ));

    app.get('/v1/sessions/:id', can('memory.read'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const id = this.routeParam(req.params.id);
      const repo = new PostgresServerSessionsRepository(this.options.pool);
      const session = await this.loadScopedById(req, res, {
        id,
        teamId,
        table: 'server_sessions',
        notFound: 'Session not found',
        load: (projectId) => repo.getByIdForScope({ id, projectId, teamId }),
      });
      if (!session) return;
      res.json({ session: serializeSession(session) });
    }));

    app.post('/v1/sessions/:id/end', can('memory.write'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const id = this.routeParam(req.params.id);
      const projectId = await this.loadScopedById(req, res, {
        id,
        teamId,
        table: 'server_sessions',
        notFound: 'Session not found',
        load: async (rowProjectId) => rowProjectId,
      });
      if (!projectId) return;

      let endedSession: Awaited<ReturnType<PostgresServerSessionsRepository['endSession']>> = null;
      let summaryOutbox: PostgresObservationGenerationJob | null = null;
      let enqueueState: EnqueueOutcome = 'skipped';
      const endInput = {
        sessionId: id,
        projectId,
        teamId,
        source: 'http_post_v1_sessions_end',
        apiKeyId: req.authContext?.apiKeyId ?? null,
        actorId: await this.resolveActorId(req),
        sourceAdapter: 'api',
      };
      try {
        const result = await this.endSession.end(endInput);
        endedSession = result.session;
        summaryOutbox = result.outbox;
        enqueueState = result.enqueueState;
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'session.end failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'session.end');
        return;
      }

      if (!endedSession) {
        res.status(404).json({ error: 'NotFound', message: 'Session not found' });
        return;
      }

      await this.auditWrite(req, 'session.end', endedSession.id, endedSession.projectId);

      res.status(200).json({
        session: serializeSessionWriteReceipt(req, endedSession),
        ...(summaryOutbox
          ? { generationJob: serializeGenerationJob(summaryOutbox, enqueueState) }
          : {}),
      });
    }));

    app.post('/v1/memories', can('memory.write'), this.handleCreate(
      z.object({
        projectId: z.string().min(1),
        serverSessionId: z.string().min(1).nullable().optional(),
        contentSessionId: z.string().min(1).nullable().optional(),
        platformSource: z.string().min(1).nullable().optional(),
        kind: z.string().min(1).optional(),
        content: z.string().min(1),
        generationKey: z.string().min(1).max(200)
          .refine(key => !key.startsWith('generation:'), 'generationKey prefix "generation:" is reserved')
          .optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        branch: z.unknown().optional(),
        createdAtEpoch: z.number().int()
          .min(MEMORY_EARLIEST_EPOCH_MS, 'createdAtEpoch is before 2000')
          .refine(epoch => epoch <= Date.now() + MEMORY_FUTURE_SLACK_MS, 'createdAtEpoch is in the future')
          .optional(),
      }),
      async (req, res, body) => {
        const teamId = this.requireTeamId(req, res);
        if (!teamId) return;
        if (!this.ensureProjectAllowed(req, res, body.projectId)) return;
        const content = sanitizeSpoolValue(body.content);
        if (content.trim().length === 0) {
          res.status(400).json({
            error: 'ValidationError',
            message: 'Observation content must not be empty after removing private tags',
          });
          return;
        }
        const metadata = body.metadata !== undefined
          ? sanitizeSpoolValue(body.metadata)
          : undefined;
        const sessionLink = await this.resolveMemorySessionLink({
          serverSessionId: body.serverSessionId ?? null,
          contentSessionId: body.contentSessionId ?? null,
          projectId: body.projectId,
          teamId,
          allowProjectRouting: !req.authContext?.projectId,
          ...this.sessionLookupPlatformScope(req.body),
        });
        const createInput = {
          id: randomUUID(),
          generationKey: body.generationKey,
          projectId: sessionLink?.projectId ?? body.projectId,
          teamId,
          serverSessionId: sessionLink?.id ?? body.serverSessionId ?? null,
          kind: body.kind ?? 'manual',
          content,
          metadata: {
            ...(metadata ?? {}),
            ...(normalizePlatformSourceOrNull(body.platformSource)
              ? { platformSource: normalizePlatformSourceOrNull(body.platformSource) } : {}),
            ...(sessionLink?.project ? { project: sessionLink.project } : {}),
            ...(normalizeBranch(body.branch) ? { branch: normalizeBranch(body.branch) } : {}),
          },
          createdAt: body.createdAtEpoch === undefined ? null : new Date(body.createdAtEpoch),
        };
        try {
          const repo = new PostgresObservationRepository(this.options.pool);
          const observation = await repo.create(createInput);
          if (observation.id === createInput.id) {
            await this.auditWrite(req, 'memory.write', observation.id, observation.projectId);
            res.status(201).json({ memory: serializeObservation(observation) });
            return;
          }
          await this.auditWrite(req, 'memory.write', observation.id, observation.projectId, {
            outcome: 'existing_generation_key',
          });
          const scopes = req.authContext?.scopes ?? [];
          const canRead = req.authContext?.mode === 'local-dev'
            || scopes.includes('memories:read') || scopes.includes('*');
          res.status(200).json(canRead
            ? { memory: serializeObservation(observation), existing: true }
            : { memory: { id: observation.id, projectId: observation.projectId }, existing: true });
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          logger.warn('SYSTEM', 'memory.write failed', { requestId: req.requestId ?? null }, err);
          this.handleDbError(err, res, 'memory.write');
        }
      },
    ));

    app.post('/v1/search', can('memory.read'), this.handleCreate(
      z.object({
        projectId: z.string().min(1),
        query: z.string().min(1),
        limit: z.number().int().positive().max(100).optional(),
        platformSource: z.string().min(1).nullable().optional(),
        branch: z.unknown().optional(),
      }),
      async (req, res, body) => {
        const teamId = this.requireTeamId(req, res);
        if (!teamId) return;
        if (!this.ensureProjectAllowed(req, res, body.projectId)) return;
        const platformSource = normalizePlatformSourceOrNull(body.platformSource);
        let results;
        try {
          const repo = new PostgresObservationRepository(this.options.pool);
          const searchBranch = normalizeBranch(body.branch);
          const searchLimit = body.limit ?? 20;
          results = await repo.search({
            projectId: body.projectId,
            teamId,
            query: body.query,
            limit: searchBranch ? Math.max(searchLimit, BRANCH_SEARCH_POOL) : searchLimit,
            platformSource,
          });
          results = rankByBranch(results, {
            current: searchBranch,
            branchOf: observation => branchOfMetadata(observation.metadata),
            bonus: SEARCH_BRANCH_BONUS,
          }).slice(0, searchLimit);
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          logger.warn('SYSTEM', 'observation.search failed', { requestId: req.requestId ?? null }, err);
          this.handleDbError(err, res, 'observation.search');
          return;
        }
        await this.auditWrite(req, 'observation.read', null, body.projectId, {
          mode: 'search',
          query: body.query,
          limit: body.limit ?? 20,
          platformSource,
          resultCount: results.length,
          observationIds: results.map(o => o.id),
        });
        res.status(200).json({
          observations: results.map(serializeObservation),
        });
      },
    ));

    app.post('/v1/context', can('memory.read'), this.handleCreate(
      z.object({
        projectId: z.string().min(1),
        query: z.string().min(1).optional(),
        limit: z.number().int().positive().max(SERVER_CONTEXT_MAX_LIMIT).optional(),
        summaryLimit: z.number().int().nonnegative().max(SERVER_CONTEXT_MAX_LIMIT).optional(),
        platformSource: z.string().min(1).nullable().optional(),
        folderProjects: z.array(z.string().min(1)).min(1).max(20).optional(),
        excludeSubagents: z.boolean().optional(),
        observationTypes: z.array(z.string().min(1)).optional(),
        observationConcepts: z.array(z.string().min(1)).optional(),
        branch: z.unknown().optional(),
      }).refine(body => body.summaryLimit === undefined || (
        body.query === undefined
        && body.summaryLimit <= (body.limit ?? SERVER_CONTEXT_RECENT_DEFAULT_LIMIT)
      ), { message: 'summaryLimit requires recency mode and must not exceed limit' }),
      async (req, res, body) => {
        const teamId = this.requireTeamId(req, res);
        if (!teamId) return;
        if (!this.ensureProjectAllowed(req, res, body.projectId)) return;
        const platformSource = normalizePlatformSourceOrNull(body.platformSource);
        const limit = body.limit
          ?? (body.query ? SERVER_CONTEXT_QUERY_DEFAULT_LIMIT : SERVER_CONTEXT_RECENT_DEFAULT_LIMIT);
        const branch = normalizeBranch(body.branch);
        const widened = (wanted: number): number => (
          branch ? Math.min(wanted * 3, SERVER_CONTEXT_MAX_LIMIT) : wanted
        );
        let results;
        let branchCounts: { onBranch: number; onProject: number };
        let contextProjectId = body.projectId;
        try {
          if (!req.authContext?.projectId && body.folderProjects?.length) {
            // Local context lists legacy aliases first and its primary name last.
            // Keep released hooks working after writes leave their configured pool.
            const routed = await new PostgresProjectsRepository(this.options.pool).findForSessionContext({
              teamId, sourceProjectId: body.projectId,
              name: hostedProjectName(body.folderProjects[body.folderProjects.length - 1]),
            });
            if (routed) contextProjectId = routed.id;
          }
          const repo = new PostgresObservationRepository(this.options.pool);
          const searchInput = {
            projectId: contextProjectId,
            teamId,
            query: body.query ?? null,
            limit,
            platformSource,
            folderProjects: body.folderProjects ?? null,
            excludeSubagents: body.excludeSubagents === true,
            observationTypes: body.observationTypes,
            concepts: body.observationConcepts,
          };
          if (body.summaryLimit === undefined) {
            results = await repo.search({ ...searchInput, limit: widened(limit) });
          } else {
            const observationLimit = limit - body.summaryLimit;
            const [observations, summaries] = await Promise.all([
              observationLimit > 0
                ? repo.search({ ...searchInput, limit: widened(observationLimit), summary: false })
                : Promise.resolve([]),
              body.summaryLimit > 0
                ? repo.search({ ...searchInput, limit: body.summaryLimit, summary: true })
                : Promise.resolve([]),
            ]);
            const merged = [...observations, ...summaries].sort((a, b) =>
              b.createdAtEpoch - a.createdAtEpoch || b.updatedAtEpoch - a.updatedAtEpoch);
            results = branch
              ? placeRanked(merged, rankByBranch(observations, {
                current: branch,
                branchOf: observation => branchOfMetadata(observation.metadata),
                bonus: CONTEXT_BRANCH_BONUS,
              }).slice(0, observationLimit))
              : merged;
          }
          if (branch && body.summaryLimit === undefined) {
            const ranked = rankByBranch(results.filter(row => row.kind !== 'summary'), {
              current: branch,
              branchOf: observation => branchOfMetadata(observation.metadata),
              bonus: CONTEXT_BRANCH_BONUS,
            });
            results = placeRanked(results, ranked).slice(0, limit);
          }
          branchCounts = await repo.countBranches({ ...searchInput, branch });
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          logger.warn('SYSTEM', 'observation.context failed', { requestId: req.requestId ?? null }, err);
          this.handleDbError(err, res, 'observation.context');
          return;
        }
        const context = results
          .map(observation => observation.content)
          .filter(text => typeof text === 'string' && text.length > 0)
          .join('\n\n');
        await this.auditWrite(req, 'observation.read', null, contextProjectId, {
          mode: 'context',
          ...(body.summaryLimit === undefined ? {} : { summaryLimit: body.summaryLimit }),
          query: body.query ?? null,
          limit,
          platformSource,
          folderProjects: body.folderProjects ?? null,
          excludeSubagents: body.excludeSubagents === true,
          resultCount: results.length,
          observationIds: results.map(o => o.id),
        });
        const generation = await this.generationStatus(teamId);
        res.status(200).json({
          observations: results.map(serializeObservation),
          branchCounts,
          context: generation?.notice ? `${context}${context ? '\n\n' : ''}${generation.notice}` : context,
          ...(generation?.notice ? { notice: generation.notice } : {}),
        });
      },
    ));

    const mcpHandler = this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const projectScope = req.authContext?.projectId ?? null;
      const repo = new PostgresObservationRepository(this.options.pool);
      const projects = new PostgresProjectsRepository(this.options.pool);
      const projectNames = new Map<string, Promise<string>>();
      const serializeRecall = async (observation: PostgresObservation) => {
        let name = projectNames.get(observation.projectId);
        if (!name) {
          name = projects.getByIdForTeam(observation.projectId, teamId)
            .then(project => project?.name ?? observation.projectId);
          projectNames.set(observation.projectId, name);
        }
        const title = typeof observation.metadata.title === 'string' && observation.metadata.title.trim()
          ? observation.metadata.title.trim()
          : observation.content.split('\n')[0].slice(0, 120) || 'Untitled memory';
        return {
          ...serializeObservation(observation),
          title,
          // There is no hosted account page that opens an individual note yet.
          url: null,
          project: { id: observation.projectId, name: await name },
        };
      };
      const allowedProject = (projectId?: string): string | null => {
        if (projectScope && projectId && projectScope !== projectId) {
          throw new Error('API key is scoped to a different project');
        }
        return projectScope ?? projectId ?? null;
      };
      const backend: RecallBackend = {
        search: async ({ projectId, query, limit, branch, ...range }) => {
          const scope = allowedProject(projectId);
          const candidates = await repo.search({ projectId: scope, teamId, query, limit: branch ? Math.max(limit, BRANCH_SEARCH_POOL) : limit, ...range });
          const rows = rankByBranch(candidates, {
            current: branch,
            branchOf: observation => branchOfMetadata(observation.metadata),
            bonus: SEARCH_BRANCH_BONUS,
          }).slice(0, limit);
          await this.auditWrite(req, 'observation.read', null, scope, {
            mode: 'search', via: 'mcp', query, limit, ...range,
            resultCount: rows.length, observationIds: rows.map(o => o.id),
          });
          return Promise.all(rows.map(serializeRecall));
        },
        context: async ({ projectId, query, limit, branch }) => {
          const scope = allowedProject(projectId);
          const candidates = await repo.search({ projectId: scope, teamId, query, limit: branch ? Math.min(limit * 3, 100) : limit });
          const rows = rankByBranch(candidates, {
            current: branch,
            branchOf: observation => branchOfMetadata(observation.metadata),
            bonus: CONTEXT_BRANCH_BONUS,
          }).slice(0, limit);
          await this.auditWrite(req, 'observation.read', null, scope, {
            mode: 'context', via: 'mcp', query, limit,
            resultCount: rows.length, observationIds: rows.map(o => o.id),
          });
          return Promise.all(rows.map(serializeRecall));
        },
        recent: async ({ projectId, limit, offset, ...range }) => {
          const scope = allowedProject(projectId);
          const rows = await repo.search({ projectId: scope, teamId, limit, offset, ...range });
          await this.auditWrite(req, 'observation.read', null, scope, {
            mode: 'recent', via: 'mcp', limit, offset, ...range,
            resultCount: rows.length, observationIds: rows.map(o => o.id),
          });
          return Promise.all(rows.map(serializeRecall));
        },
        projects: async ({ projectId }) => {
          const scope = allowedProject(projectId);
          const rows = await projects.listForScope(teamId, scope);
          await this.auditWrite(req, 'observation.read', null, scope, {
            mode: 'projects', via: 'mcp', resultCount: rows.length,
          });
          return rows;
        },
        fetch: async ({ id, projectId }) => {
          const observation = await repo.getByIdForScope({ id, teamId, projectId: allowedProject(projectId) });
          if (!observation) return null;
          const sources = await new PostgresObservationSourcesRepository(this.options.pool)
            .listByObservationForScope({ observationId: id, teamId, projectId: observation.projectId });
          await this.auditWrite(req, 'observation.read', id, observation.projectId, {
            mode: 'fetch', via: 'mcp', observationIds: [id], resultCount: 1,
          });
          return {
            ...await serializeRecall(observation),
            text: observation.content,
            type: observation.kind,
            date: new Date(observation.createdAtEpoch).toISOString(),
            sources,
          };
        },
      };
      const server = createRecallMcpServer(backend, MCP_SERVER_VERSION, projectScope);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });
    app.post('/v1/mcp', can('memory.read', { bearerChallenge: () => mcpResourceMetadataUrl(this.options.env) }), mcpHandler);
    app.get('/v1/mcp', can('memory.read', { bearerChallenge: () => mcpResourceMetadataUrl(this.options.env) }), mcpHandler);

    app.post('/v1/observations/:id/reindex', can('memory.write'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      let result;
      try {
        result = await this.reindexObservation.request({
          observationId: this.routeParam(req.params.id),
          teamId,
          apiKeyId: req.authContext?.apiKeyId ?? null,
          actorId: await this.resolveActorId(req),
          requestId: req.requestId ?? null,
          allowedProjectId: req.authContext?.projectId ?? null,
        });
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'observation.reindex failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'observation.reindex');
        return;
      }
      if (result.kind === 'not_found' || result.kind === 'forbidden') {
        res.status(404).json({ error: 'NotFound', message: 'Observation not found' });
        return;
      }
      await this.auditWrite(req, 'observation.reindex_requested', result.outbox.sourceId, result.outbox.projectId, {
        generationJobId: result.outbox.id,
      });
      res.status(202).json({
        generationJob: serializeGenerationJob(result.outbox, result.enqueueState),
      });
    }));

    app.delete('/v1/memories/:id', can('memory.delete'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const id = String(req.params.id);
      const projectScope = req.authContext?.projectId ?? null;
      try {
        const deleted = await this.deleteObservationForScope(id, teamId, projectScope);
        if (!deleted) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        await this.auditWrite(req, 'observation.deleted', id, projectScope, { via: 'api' });
        res.status(200).json({ deleted: true, id });
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'observation.delete failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'observation.delete');
      }
    }));

    app.delete('/v1/projects/:projectId/memory', can('project.purge'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const projectId = String(req.params.projectId);
      if (!this.ensureProjectAllowed(req, res, projectId)) return;
      try {
        const project = await new PostgresProjectsRepository(this.options.pool).getByIdForTeam(projectId, teamId);
        if (!project) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const counts = await new PostgresDataDeletionRepository(this.options.pool)
          .purgeProjectMemory({ projectId, teamId });
        await this.auditWrite(req, 'project.memory_purged', projectId, projectId, { ...counts, via: 'api' });
        res.status(200).json({ purged: true, projectId, counts });
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'project.purge failed', { requestId: req.requestId ?? null }, err);
        this.handleDbError(err, res, 'project.purge');
      }
    }));

    app.get('/v1/export', can('memory.export'), this.asyncHandler(async (req, res) => {
      const teamId = this.requireTeamId(req, res);
      if (!teamId) return;
      const parsedQuery = EXPORT_QUERY_SCHEMA.safeParse(req.query);
      if (!parsedQuery.success) {
        res.status(400).json({ error: 'ValidationError', issues: parsedQuery.error.issues });
        return;
      }
      const keyProjectId = req.authContext?.projectId ?? null;
      const requestedProjectId = parsedQuery.data.projectId ?? null;
      if (requestedProjectId) {
        if (!this.ensureProjectAllowed(req, res, requestedProjectId)) return;
        const project = await new PostgresProjectsRepository(this.options.pool).getByIdForTeam(requestedProjectId, teamId);
        if (!project) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
      }
      const scope = {
        teamId,
        projectId: requestedProjectId ?? keyProjectId,
        folder: parsedQuery.data.project ?? null,
      };
      const exported = await openHostedMemoryExport(this.options.pool, scope);
      let finished = false;
      try {
        res.status(200);
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${defaultExportFileName(scope.folder)}"`);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-MemIndex-Export-Counts', JSON.stringify(exported.header.counts));
        finished = await writeLinesToResponse(res, exported.lines());
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'memory.export failed', { requestId: req.requestId ?? null }, err);
        if (res.headersSent) res.destroy(err);
        else res.status(500).json({ error: 'InternalError', message: 'Export failed' });
      } finally {
        await exported.close();
      }
      try {
        await this.auditWrite(req, 'memory.exported', null, scope.projectId, {
          folder: scope.folder,
          counts: exported.header.counts,
          finished,
        });
      } catch (error) {
        logger.warn('SYSTEM', 'memory.export audit failed', { requestId: req.requestId ?? null },
          error instanceof Error ? error : new Error(String(error)));
      }
    }));
  }

  private async resolveActorId(req: Request): Promise<string | null> {
    const apiKeyId = req.authContext?.apiKeyId ?? null;
    if (!apiKeyId) return null;
    try {
      const result = await this.options.pool.query<{ actor_id: string | null }>(
        'SELECT actor_id FROM api_keys WHERE id = $1',
        [apiKeyId],
      );
      return result.rows[0]?.actor_id ?? null;
    } catch (error) {
      logger.warn('SYSTEM', 'failed to resolve actor_id for audit', {
        apiKeyId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private resolveQueue(lane: ServerGenerationJobKind): ReturnType<ActiveServerQueueManager['getQueue']> | null {
    const override = lane === 'summary'
      ? this.options.getSummaryQueue
      : lane === 'reindex' ? this.options.getReindexQueue : this.options.getEventQueue;
    if (override) {
      return override();
    }
    const manager = this.options.queueManager as Partial<ActiveServerQueueManager>;
    if (typeof manager.getQueue === 'function') {
      try {
        return manager.getQueue(lane);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('SYSTEM', 'queue lane resolution failed; enqueue will be skipped', { lane }, err);
        return null;
      }
    }
    return null;
  }

  private toAgentEventInput(body: z.infer<typeof PostgresCreateAgentEventSchema>, teamId: string, rawBranch?: unknown): CreatePostgresAgentEventInput {
    const sourceAdapter = body.sourceType ?? SOURCE_ADAPTER_DEFAULT;
    const occurredAtEpoch = typeof body.occurredAtEpoch === 'number' ? body.occurredAtEpoch : Date.now();
    return {
      projectId: body.projectId,
      teamId,
      serverSessionId: body.serverSessionId ?? null,
      contentSessionId: body.contentSessionId ?? null,
      sourceAdapter,
      sourceEventId: body.sourceEventId ?? null,
      eventType: body.eventType,
      platformSource: normalizePlatformSourceOrNull(body.platformSource),
      payload: (body.payload ?? {}) as object,
      metadata: {
        ...(body.metadata ?? {}),
        ...(normalizeBranch(rawBranch) ? { branch: normalizeBranch(rawBranch) } : {}),
      },
      occurredAt: new Date(occurredAtEpoch),
    };
  }

  private requireTeamId(req: Request, res: Response): string | null {
    const teamId = req.authContext?.teamId ?? null;
    if (!teamId) {
      res.status(403).json({ error: 'Forbidden', message: 'API key is not bound to a team' });
      return null;
    }
    return teamId;
  }


  private async resolveMemorySessionLink(input: {
    serverSessionId: string | null;
    contentSessionId: string | null;
    projectId: string;
    teamId: string;
    allowProjectRouting: boolean;
    platformSource?: string | null;
  }): Promise<{ id: string; projectId: string; project: string | null } | null> {
    try {
      return await new PostgresServerSessionsRepository(this.options.pool)
        .findForWrite(input);
    } catch (err) {
      logger.warn('HTTP', 'session linkage lookup failed; storing memory unlinked', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  private async applyContentSessionLinks(
    inputs: CreatePostgresAgentEventInput[],
    rawBodies: unknown[],
    teamId: string,
    allowProjectRouting: boolean,
  ): Promise<void> {
    const repo = new PostgresServerSessionsRepository(this.options.pool);
    const lookups = new Map<string, Promise<{ id: string; projectId: string } | null>>();

    await Promise.all(inputs.map(async (input, index) => {
      if (!input.serverSessionId && !input.contentSessionId) return;

      const platformScope = this.sessionLookupPlatformScope(rawBodies[index]);
      const hasPlatformScope = Object.prototype.hasOwnProperty.call(platformScope, 'platformSource');
      const cacheKey = JSON.stringify([
        input.projectId,
        teamId,
        input.serverSessionId ?? null,
        input.contentSessionId,
        hasPlatformScope,
        hasPlatformScope ? platformScope.platformSource ?? null : null,
      ]);
      let lookup = lookups.get(cacheKey);
      if (!lookup) {
        lookup = repo.findForWrite({
          serverSessionId: input.serverSessionId ?? null,
          contentSessionId: input.contentSessionId ?? null,
          projectId: input.projectId,
          teamId,
          allowProjectRouting,
          ...platformScope,
        }).catch((err: unknown) => {
          logger.warn('HTTP', 'session linkage lookup failed; storing event unlinked', {
            error: err instanceof Error ? err.message : String(err),
          });
          return null;
        });
        lookups.set(cacheKey, lookup);
      }

      const linked = await lookup;
      if (linked) {
        input.serverSessionId = linked.id;
        input.projectId = linked.projectId;
      }
    }));
  }

  private sessionLookupPlatformScope(body: unknown): { platformSource?: string | null } {
    if (!body || typeof body !== 'object') return {};
    if (!Object.prototype.hasOwnProperty.call(body, 'platformSource')) return {};

    const value = (body as { platformSource?: unknown }).platformSource;
    return {
      platformSource: typeof value === 'string'
        ? normalizePlatformSource(value)
        : null,
    };
  }

  private ensureProjectAllowed(req: Request, res: Response, projectId: string): boolean {
    if (this.isOutsideKeyProject(req, projectId)) {
      res.status(403).json({ error: 'Forbidden', message: 'API key is scoped to a different project' });
      return false;
    }
    return true;
  }

  /** A row in another project is answered exactly like a row that does not exist. */
  private isOutsideKeyProject(req: Request, projectId: string): boolean {
    return !!req.authContext?.projectId && req.authContext.projectId !== projectId;
  }

  private async loadScopedById<T>(
    req: Request,
    res: Response,
    input: {
      id: string;
      teamId: string;
      table: 'agent_events' | 'server_sessions' | 'observation_generation_jobs';
      notFound: string;
      load: (projectId: string) => Promise<T | null>;
    },
  ): Promise<T | null> {
    const probe = await this.options.pool.query(
      `SELECT project_id FROM ${input.table} WHERE id = $1 AND team_id = $2`,
      [input.id, input.teamId],
    );
    const row = probe.rows[0] as undefined | { project_id: string };
    if (!row || this.isOutsideKeyProject(req, row.project_id)) {
      res.status(404).json({ error: 'NotFound', message: input.notFound });
      return null;
    }
    const loaded = await input.load(row.project_id);
    if (!loaded) {
      res.status(404).json({ error: 'NotFound', message: input.notFound });
      return null;
    }
    return loaded;
  }

  private async deleteObservationForScope(
    id: string,
    teamId: string,
    projectScope: string | null,
  ): Promise<boolean> {
    const deletion = new PostgresDataDeletionRepository(this.options.pool);
    if (projectScope) {
      return deletion.deleteObservation({ id, projectId: projectScope, teamId });
    }
    const byTeam = await this.options.pool.query(
      `DELETE FROM observations WHERE id = $1 AND team_id = $2`,
      [id, teamId],
    );
    return (byTeam.rowCount ?? 0) > 0;
  }

  private handleDbError(error: unknown, res: Response, action: string): void {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof EmptyMemoryContentError) {
      res.status(400).json({ error: 'ValidationError', message });
      return;
    }
    if (
      message.includes('project_id must belong to team_id')
      || message.includes('server_session_id must belong')
      || message.includes('agent_event source_id must belong')
    ) {
      res.status(403).json({ error: 'Forbidden', message });
      return;
    }
    if (isPostgresDataException(error)) {
      logger.warn('SYSTEM', `${action} rejected: invalid data`, { error: message, code: (error as { code: string }).code });
      res.status(400).json({ error: 'InvalidData', message: 'Invalid data' });
      return;
    }
    logger.error('SYSTEM', `${action} failed`, { error: message });
    res.status(500).json({ error: 'InternalError', message: 'Failed to persist event' });
  }

  private async auditWrite(
    req: Request,
    action: string,
    targetId: string | null,
    projectId: string | null,
    details?: Record<string, unknown>,
  ): Promise<void> {
    const repo = new PostgresAuthRepository(this.options.pool);
    const actorId = await this.resolveActorId(req);
    const detailsWithRequestId: Record<string, unknown> = {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(details ?? {}),
    };
    const auditInput = {
      teamId: req.authContext?.teamId ?? null,
      projectId: projectId ?? req.authContext?.projectId ?? null,
      actorId,
      apiKeyId: req.authContext?.apiKeyId ?? null,
      action,
      resourceType: resolveAuditResourceType(action),
      resourceId: targetId,
      details: detailsWithRequestId,
    };
    try {
      await repo.createAuditLog(auditInput);
    } catch (error) {
      logger.warn('SYSTEM', 'audit log insert failed', {
        action,
        requestId: req.requestId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async listJobsForScope(input: {
    teamId: string;
    projectId: string | null;
    status: string | null;
    sourceType?: string | null;
    limit: number;
    offset: number;
    since?: Date | null;
  }): Promise<{ jobs: JobListRow[]; total: number }> {
    const params: Array<string | number | Date> = [input.teamId];
    let where = 'WHERE team_id = $1';
    if (input.projectId) {
      params.push(input.projectId);
      where += ` AND project_id = $${params.length}`;
    }
    if (input.status) {
      params.push(input.status);
      where += ` AND status = $${params.length}`;
    }
    if (input.sourceType) {
      params.push(input.sourceType);
      where += ` AND source_type = $${params.length}`;
    }
    if (input.since) {
      params.push(input.since);
      where += ` AND created_at >= $${params.length}`;
    }
    const totalResult = await this.options.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM observation_generation_jobs ${where}`,
      params,
    );
    const total = Number.parseInt(totalResult.rows[0]?.total ?? '0', 10);
    params.push(input.limit, input.offset);
    const limitParamIndex = params.length - 1;
    const offsetParamIndex = params.length;
    const result = await this.options.pool.query<JobListRow>(
      `
        SELECT id, project_id, team_id, source_type, source_id, status, attempts,
               max_attempts, created_at, completed_at, failed_at, last_error, payload
        FROM observation_generation_jobs
        ${where}
        ORDER BY created_at DESC
        LIMIT $${limitParamIndex} OFFSET $${offsetParamIndex}
      `,
      params,
    );
    return { jobs: result.rows, total };
  }

  private async retryGenerationJob(
    req: Request,
    res: Response,
    id: string,
    teamId: string,
  ): Promise<{ job: PostgresObservationGenerationJob; retriedCount: number; alreadyQueued: boolean } | null> {
    if (!id) {
      res.status(400).json({ error: 'ValidationError', message: 'job id required' });
      return null;
    }
    const repo = new PostgresObservationGenerationJobRepository(this.options.pool);
    const visible = await this.loadScopedById(req, res, {
      id,
      teamId,
      table: 'observation_generation_jobs',
      notFound: 'Generation job not found',
      load: (projectId) => repo.getByIdForScope({ id, projectId, teamId }),
    });
    if (!visible) return null;

    const transition = await withPostgresTransaction(this.options.pool, async client => {
      const current = await new PostgresObservationGenerationJobRepository(client).getByIdForScopeForUpdate({
        id, projectId: visible.projectId, teamId,
      });
      if (!current) return { kind: 'missing' as const };
      if (current.status === 'queued') return { kind: 'unchanged' as const, current };
      if (current.status === 'processing' || current.status === 'completed') {
        return { kind: 'conflict' as const, current };
      }
      const retriedCount = extractRetriedCount(current.payload) + 1;
      const retryAttemptId = randomUUID();
      const persistedBullmqPayload = (current.payload && typeof current.payload === 'object'
        ? current.payload
        : {}) as Record<string, unknown>;
      const newPayload = {
        ...persistedBullmqPayload,
        retried_count: retriedCount,
        retry_attempt_id: retryAttemptId,
        last_retried_by_actor: req.authContext?.apiKeyId ?? null,
        last_retried_request_id: req.requestId ?? null,
      };
      const retryBullmqPayload = {
        ...persistedBullmqPayload,
        request_id: req.requestId ?? (persistedBullmqPayload as { request_id?: unknown }).request_id ?? null,
      };
      const updated = await client.query(
        `
          UPDATE observation_generation_jobs
          SET status = 'queued',
              locked_at = NULL,
              locked_by = NULL,
              failed_at = NULL,
              cancelled_at = NULL,
              completed_at = NULL,
              last_error = NULL,
              attempts = LEAST(attempts, max_attempts - 1),
              payload = $4::jsonb,
              updated_at = now()
          WHERE id = $1 AND project_id = $2 AND team_id = $3
            AND status IN ('failed', 'cancelled')
          RETURNING *
        `,
        [id, current.projectId, teamId, JSON.stringify(newPayload)],
      );
      return { kind: 'updated' as const, current, updatedRow: updated.rows[0], retriedCount, retryAttemptId, retryBullmqPayload };
    });
    if (transition.kind === 'missing') {
      res.status(404).json({ error: 'NotFound', message: 'Generation job not found' });
      return null;
    }
    if (transition.kind === 'unchanged') {
      const current = transition.current;
      let repaired: boolean;
      try {
        repaired = await ensureQueuedJobPublished(current, this.resolveEventQueueForRetry({ source_type: current.sourceType }));
      } catch (error) {
        logger.warn('SYSTEM', 'failed to repair queued generation job on operator retry', {
          jobId: id,
          error: error instanceof Error ? error.message : String(error),
        });
        res.status(503).json({ error: 'ServiceUnavailable', message: 'The queue is unavailable. The job is saved and will be retried automatically.' });
        return null;
      }
      await this.auditWrite(req, 'generation_job.retried_by_operator', current.id, current.projectId, {
        outcome: repaired ? 'repaired_missing_message' : 'noop_already_queued',
        currentAttempts: current.attempts,
        requestId: req.requestId ?? null,
      });
      return { job: current, retriedCount: extractRetriedCount(current.payload), alreadyQueued: !repaired };
    }
    if (transition.kind === 'conflict') {
      res.status(409).json({
        error: 'Conflict',
        message: transition.current.status === 'processing'
          ? 'Generation job is currently processing; cancel or wait for completion before retrying'
          : 'Generation job already completed; retrying would duplicate observations',
      });
      return null;
    }
    const { current, updatedRow, retriedCount, retryAttemptId, retryBullmqPayload } = transition;

    const eventsRepo = new PostgresObservationGenerationJobEventsRepository(this.options.pool);
    await eventsRepo.append({
      generationJobId: id,
      projectId: current.projectId,
      teamId,
      eventType: 'queued',
      statusAfter: 'queued',
      attempt: (updatedRow as { attempts: number }).attempts,
      details: {
        source: 'operator_retry',
        requestId: req.requestId ?? null,
        retriedCount,
      },
    });

    const queue = this.resolveEventQueueForRetry(updatedRow as { source_type: string });
    let heldBullmqJobId: string | null = null;
    if (queue && updatedRow) {
      try {
        const bullmqJobId = (updatedRow as { bullmq_job_id: string | null }).bullmq_job_id;
        if (bullmqJobId) {
          // Remove first so a terminal-state slot doesn't block. A job
          // cancelled while processing stays with its worker until the
          // provider call returns: BullMQ keeps it and ignores an add() with
          // the same id, and nothing delivers the job again when that run ends.
          let removed = true;
          // Only an explicit false means BullMQ kept the job; a queue whose
          // remove() reports nothing is taken as having removed it.
          try { removed = (await queue.remove(bullmqJobId)) !== false; } catch { /* terminal slot may be missing — ok */ }
          if (removed) await queue.add(bullmqJobId, retryBullmqPayload as never);
          else heldBullmqJobId = bullmqJobId;
        }
      } catch (error) {
        logger.warn('SYSTEM', 'failed to re-enqueue generation job on operator retry', {
          jobId: id,
          requestId: req.requestId ?? null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (heldBullmqJobId !== null) {
      // A retry answers a `queued` row as already queued, so a row left there
      // could not be retried again. Move it back to `failed`, as the CLI retry
      // and the stale-lock reclaim do when they cannot republish. Guard on this
      // retry's attempt identity + queued status so a metadata-only upsert
      // bumping updated_at does not block rollback, while a worker claim or
      // newer retry still does.
      const reason = `a worker still holds BullMQ job ${heldBullmqJobId} from the run before`;
      const unpublished = await this.options.pool.query(
        `
          UPDATE observation_generation_jobs
          SET status = 'failed',
              failed_at = now(),
              last_error = $4::jsonb,
              updated_at = now()
          WHERE id = $1 AND project_id = $2 AND team_id = $3
            AND status = 'queued'
            AND payload->>'retry_attempt_id' = $5
            AND attempts = $6
          RETURNING attempts
        `,
        [
          id, current.projectId, teamId,
          JSON.stringify({ reason: 'retry_republish_failed', error: reason }),
          retryAttemptId,
          (updatedRow as { attempts: number }).attempts,
        ],
      );
      if (unpublished.rows.length > 0) {
        await eventsRepo.append({
          generationJobId: id,
          projectId: current.projectId,
          teamId,
          eventType: 'failed',
          statusAfter: 'failed',
          attempt: (unpublished.rows[0] as { attempts: number }).attempts,
          details: {
            source: 'operator_retry',
            reason: 'retry_republish_failed',
            error: reason,
            requestId: req.requestId ?? null,
          },
        });
        await this.auditWrite(req, 'generation_job.retried_by_operator', id, current.projectId, {
          outcome: 'republish_failed',
          previousStatus: current.status,
          currentStatus: 'failed',
          retriedCount,
          requestId: req.requestId ?? null,
        });
        res.status(409).json({
          error: 'Conflict',
          message: 'A worker still holds this generation job from the run before; it was not requeued and is failed again. Retry once that run has ended',
        });
        return null;
      }
    }

    const refreshed = await repo.getByIdForScope({ id, projectId: current.projectId, teamId });
    if (!refreshed) {
      res.status(404).json({ error: 'NotFound', message: 'Generation job not found' });
      return null;
    }

    await this.auditWrite(req, 'generation_job.retried_by_operator', refreshed.id, refreshed.projectId, {
      previousStatus: current.status,
      currentStatus: refreshed.status,
      retriedCount,
      requestId: req.requestId ?? null,
    });

    return { job: refreshed, retriedCount, alreadyQueued: false };
  }

  private async cancelGenerationJob(
    req: Request,
    res: Response,
    id: string,
    teamId: string,
  ): Promise<{ job: PostgresObservationGenerationJob; alreadyCancelled: boolean } | null> {
    if (!id) {
      res.status(400).json({ error: 'ValidationError', message: 'job id required' });
      return null;
    }
    const repo = new PostgresObservationGenerationJobRepository(this.options.pool);
    const visible = await this.loadScopedById(req, res, {
      id,
      teamId,
      table: 'observation_generation_jobs',
      notFound: 'Generation job not found',
      load: (projectId) => repo.getByIdForScope({ id, projectId, teamId }),
    });
    if (!visible) return null;
    const transition = await withPostgresTransaction(this.options.pool, async client => {
      const current = await new PostgresObservationGenerationJobRepository(client).getByIdForScopeForUpdate({
        id, projectId: visible.projectId, teamId,
      });
      if (!current) return { kind: 'missing' as const };
      if (current.status === 'cancelled' || current.status === 'completed') {
        return { kind: 'unchanged' as const, current };
      }
      const updateResult = await client.query(
        `
          UPDATE observation_generation_jobs
          SET status = 'cancelled',
              cancelled_at = now(),
              updated_at = now()
          WHERE id = $1 AND project_id = $2 AND team_id = $3
          RETURNING *
        `,
        [id, current.projectId, teamId],
      );
      return { kind: 'updated' as const, current, updatedRow: updateResult.rows[0] };
    });
    if (transition.kind === 'missing') {
      res.status(404).json({ error: 'NotFound', message: 'Generation job not found' });
      return null;
    }
    const { current } = transition;
    if (transition.kind === 'unchanged') {
      if (current.status === 'completed') {
        res.status(409).json({
          error: 'Conflict', message: 'Generation job already completed; cannot cancel',
        });
        return null;
      }
      await this.auditWrite(req, 'generation_job.cancelled_by_operator', current.id, current.projectId, {
        outcome: 'noop_already_cancelled',
        requestId: req.requestId ?? null,
      });
      return { job: current, alreadyCancelled: true };
    }
    const { updatedRow } = transition;

    const eventsRepo = new PostgresObservationGenerationJobEventsRepository(this.options.pool);
    await eventsRepo.append({
      generationJobId: id,
      projectId: current.projectId,
      teamId,
      eventType: 'cancelled',
      statusAfter: 'cancelled',
      attempt: (updatedRow as { attempts: number }).attempts,
      details: {
        source: 'operator_cancel',
        requestId: req.requestId ?? null,
      },
    });

    const queue = this.resolveEventQueueForRetry(updatedRow as { source_type: string });
    if (queue) {
      const bullmqJobId = (updatedRow as { bullmq_job_id: string | null }).bullmq_job_id;
      if (bullmqJobId) {
        try { await queue.remove(bullmqJobId); } catch {
        }
      }
    }

    const refreshed = await repo.getByIdForScope({ id, projectId: current.projectId, teamId });
    if (!refreshed) {
      res.status(404).json({ error: 'NotFound', message: 'Generation job not found' });
      return null;
    }

    await this.auditWrite(req, 'generation_job.cancelled_by_operator', refreshed.id, refreshed.projectId, {
      previousStatus: current.status,
      currentStatus: refreshed.status,
      requestId: req.requestId ?? null,
    });

    return { job: refreshed, alreadyCancelled: false };
  }

  private resolveEventQueueForRetry(row: { source_type: string }):
    { add: (jobId: string, payload: unknown, options?: unknown) => Promise<unknown>; remove: (jobId: string) => Promise<boolean | void>; getJob: (jobId: string) => Promise<unknown> } | null {
    const lane = laneForSourceType(row.source_type as ObservationGenerationJobSourceType);
    const queue = this.resolveQueue(lane);
    if (!queue) return null;
    return queue as never;
  }

  private routeParam(value: string | string[] | undefined): string {
    if (Array.isArray(value)) {
      return value[0] ?? '';
    }
    return value ?? '';
  }

  private handleCreate<S extends ZodTypeAny, T = z.infer<S>>(
    schema: S,
    handler: (req: Request, res: Response, body: T) => Promise<void> | void,
  ) {
    return this.asyncHandler(async (req: Request, res: Response) => {
      const result = schema.safeParse(req.body);
      if (!result.success) {
        res.status(400).json({ error: 'ValidationError', issues: result.error.issues });
        return;
      }
      await handler(req, res, result.data as T);
    });
  }

  private asyncHandler(fn: (req: Request, res: Response) => Promise<void> | void) {
    return (req: Request, res: Response, next: (err?: unknown) => void): void => {
      Promise.resolve(fn(req, res)).catch(next);
    };
  }
}

interface JobListRow {
  id: string;
  project_id: string;
  team_id: string;
  source_type: string;
  source_id: string;
  status: string;
  attempts: number;
  max_attempts: number;
  created_at: Date;
  completed_at: Date | null;
  failed_at: Date | null;
  last_error: unknown;
  payload?: unknown;
}

const SOURCE_TYPE_VALUES = new Set(['agent_event', 'session_summary', 'observation_reindex']);

export function parseGenericJobListingQuery(req: Request): {
  status: string | null;
  sourceType: string | null;
  limit: number;
  offset: number;
  since: Date | null;
} {
  const status = parseJobListFilter('status', req.query.status, JOB_LIST_STATUS_VALUES);
  const sourceType = parseJobListFilter('source_type', req.query.source_type, SOURCE_TYPE_VALUES);
  const limit = clampInt(req.query.limit, JOB_LIST_DEFAULT_LIMIT, 1, JOB_LIST_MAX_LIMIT);
  const offset = parseJobListOffset(req.query.offset);
  const sinceRaw = typeof req.query.since === 'string' ? req.query.since.trim() : '';
  const since = sinceRaw ? new Date(resolveDateBound(sinceRaw, 'start')) : null;
  return { status, sourceType, limit, offset, since };
}

function extractRetriedCount(payload: Record<string, unknown> | null | undefined): number {
  if (!payload || typeof payload !== 'object') return 0;
  const value = (payload as { retried_count?: unknown }).retried_count;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return 0;
}

const JOB_LIST_STATUS_VALUES = new Set(['queued', 'processing', 'completed', 'failed', 'cancelled']);
const JOB_LIST_DEFAULT_LIMIT = 50;
const JOB_LIST_MAX_LIMIT = 200;

export function parseJobListingQuery(req: Request): {
  status: string | null;
  limit: number;
  offset: number;
} {
  const status = parseJobListFilter('status', req.query.status, JOB_LIST_STATUS_VALUES);
  const limit = clampInt(req.query.limit, JOB_LIST_DEFAULT_LIMIT, 1, JOB_LIST_MAX_LIMIT);
  const offset = parseJobListOffset(req.query.offset);
  return { status, limit, offset };
}

// An unknown or repeated value answers 400. Read as "no filter" it listed every job.
function parseJobListFilter(name: string, value: unknown, allowed: Set<string>): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') {
    throw new AppError(`${name} must be one of ${[...allowed].join(', ')}`, 400, 'INVALID_FILTER');
  }
  const raw = value.trim();
  if (!raw) return null;
  if (!allowed.has(raw)) {
    throw new AppError(`${name} must be one of ${[...allowed].join(', ')}`, 400, 'INVALID_FILTER');
  }
  return raw;
}

function parseJobListOffset(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new AppError('offset must be a non-negative integer', 400, 'INVALID_PAGINATION');
  }
  const offset = Number(value);
  const listingCap = listingOffsetCapMessage(offset);
  if (listingCap !== null) throw new AppError(listingCap, 400, 'INVALID_PAGINATION');
  return offset;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'string') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function serializeJobListEntry(
  row: JobListRow,
  options: { includePayload?: boolean } = {},
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: row.id,
    projectId: row.project_id,
    teamId: row.team_id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    createdAtEpoch: new Date(row.created_at).getTime(),
    completedAtEpoch: row.completed_at ? new Date(row.completed_at).getTime() : null,
    failedAtEpoch: row.failed_at ? new Date(row.failed_at).getTime() : null,
    lastError: row.last_error && typeof row.last_error === 'object' ? row.last_error : null,
  };
  if (options.includePayload && row.payload && typeof row.payload === 'object') {
    base.payload = row.payload;
  }
  return base;
}

function resolveAuditResourceType(action: string): string {
  const map: Record<string, string> = {
    'event.received': 'agent_event',
    'event.batch_received': 'agent_event',
    'event.write': 'agent_event',
    'event.batch_write': 'agent_event',
    'session.write': 'server_session',
    'session.end': 'server_session',
    'memory.write': 'observation',
    'observation.read': 'observation',
    'observation.search': 'observation',
    'observation.context': 'observation',
    'observation.generated': 'observation',
    'session_summary.generated': 'observation',
    'generation_job.queued': 'observation_generation_job',
    'generation_job.enqueued': 'observation_generation_job',
    'generation_job.processing': 'observation_generation_job',
    'generation_job.completed': 'observation_generation_job',
    'generation_job.failed': 'observation_generation_job',
    'generation_job.scope_violation': 'observation_generation_job',
    'generation_job.revoked_key': 'observation_generation_job',
    'generation_job.retried_by_operator': 'observation_generation_job',
    'generation_job.cancelled_by_operator': 'observation_generation_job',
    'generation_job.stalled': 'observation_generation_job',
    'api_key.created': 'api_key',
  };
  if (map[action]) return map[action]!;
  return action.split('.')[0] ?? 'unknown';
}

function preValidateBatch(
  req: Request,
  events: { projectId: string }[],
): BatchPreValidationFailure | null {
  const apiKeyProjectId = req.authContext?.projectId ?? null;
  const teamId = req.authContext?.teamId ?? null;
  if (!teamId) {
    return {
      status: 403,
      body: { error: 'Forbidden', message: 'API key is not bound to a team' },
    };
  }
  if (!apiKeyProjectId) {
    return null;
  }
  for (const event of events) {
    if (event.projectId !== apiKeyProjectId) {
      return {
        status: 403,
        body: {
          error: 'Forbidden',
          message: 'API key is scoped to a different project',
        },
      };
    }
  }
  return null;
}

function serializeSession(session: {
  id: string;
  projectId: string;
  teamId: string;
  externalSessionId: string | null;
  contentSessionId: string | null;
  agentId: string | null;
  agentType: string | null;
  platformSource: string | null;
  generationStatus: string;
  metadata: Record<string, unknown>;
  startedAtEpoch: number;
  endedAtEpoch: number | null;
  lastGeneratedAtEpoch: number | null;
  createdAtEpoch: number;
  updatedAtEpoch: number;
}): Record<string, unknown> {
  return {
    id: session.id,
    projectId: session.projectId,
    teamId: session.teamId,
    externalSessionId: session.externalSessionId,
    contentSessionId: session.contentSessionId,
    agentId: session.agentId,
    agentType: session.agentType,
    platformSource: session.platformSource,
    generationStatus: session.generationStatus,
    metadata: session.metadata,
    startedAtEpoch: session.startedAtEpoch,
    endedAtEpoch: session.endedAtEpoch,
    lastGeneratedAtEpoch: session.lastGeneratedAtEpoch,
    createdAtEpoch: session.createdAtEpoch,
    updatedAtEpoch: session.updatedAtEpoch,
  };
}

function canReadMemories(req: Request): boolean {
  const scopes = req.authContext?.scopes ?? [];
  return req.authContext?.mode === 'local-dev' || scopes.includes('memories:read') || scopes.includes('*');
}

function serializeSessionWriteReceipt(req: Request, session: PostgresServerSession): Record<string, unknown> {
  if (canReadMemories(req)) return serializeSession(session);
  return {
    id: session.id, projectId: session.projectId, teamId: session.teamId,
    externalSessionId: session.externalSessionId, contentSessionId: session.contentSessionId,
    platformSource: session.platformSource, generationStatus: session.generationStatus,
    endedAtEpoch: session.endedAtEpoch,
  };
}

function serializeEvent(event: PostgresAgentEvent, includeContent = true): Record<string, unknown> {
  return {
    id: event.id,
    projectId: event.projectId,
    teamId: event.teamId,
    serverSessionId: event.serverSessionId,
    sourceAdapter: event.sourceAdapter,
    sourceEventId: event.sourceEventId,
    eventType: event.eventType,
    platformSource: event.platformSource,
    ...(includeContent ? { payload: event.payload, metadata: event.metadata } : {}),
    occurredAtEpoch: event.occurredAtEpoch,
    receivedAtEpoch: event.receivedAtEpoch,
    createdAtEpoch: event.createdAtEpoch,
  };
}

function placeRanked<T extends { kind: string }>(rows: T[], ranked: T[]): T[] {
  const queue = [...ranked];
  const placed: T[] = [];
  for (const row of rows) {
    if (row.kind === 'summary') {
      placed.push(row);
      continue;
    }
    const next = queue.shift();
    if (next) placed.push(next);
  }
  return placed;
}

function serializeObservation(observation: {
  id: string;
  projectId: string;
  teamId: string;
  serverSessionId: string | null;
  contentSessionId?: string | null;
  platformSource?: string | null;
  kind: string;
  content: string;
  metadata: Record<string, unknown>;
  createdAtEpoch: number;
  updatedAtEpoch: number;
}): Record<string, unknown> {
  return {
    id: observation.id,
    projectId: observation.projectId,
    teamId: observation.teamId,
    serverSessionId: observation.serverSessionId,
    ...(observation.contentSessionId !== undefined ? { contentSessionId: observation.contentSessionId } : {}),
    ...(observation.platformSource !== undefined ? { platformSource: observation.platformSource } : {}),
    kind: observation.kind,
    content: observation.content,
    metadata: observation.metadata,
    branch: branchOfMetadata(observation.metadata),
    createdAtEpoch: observation.createdAtEpoch,
    updatedAtEpoch: observation.updatedAtEpoch,
  };
}

interface ObservationWithSourceRow {
  id: string;
  project_id: string;
  team_id: string;
  server_session_id: string | null;
  kind: string;
  content: string;
  metadata: unknown;
  generation_key: string | null;
  created_by_job_id: string | null;
  created_at: Date;
  updated_at: Date;
  source_id_pk: string;
  source_type: string;
  source_id: string;
  generation_job_id: string | null;
  source_created_at: Date;
}

function serializeObservationWithSource(row: ObservationWithSourceRow): Record<string, unknown> {
  return {
    id: row.id,
    projectId: row.project_id,
    teamId: row.team_id,
    serverSessionId: row.server_session_id,
    kind: row.kind,
    content: row.content,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    generationKey: row.generation_key,
    createdByJobId: row.created_by_job_id,
    createdAtEpoch: new Date(row.created_at).getTime(),
    updatedAtEpoch: new Date(row.updated_at).getTime(),
    source: {
      id: row.source_id_pk,
      sourceType: row.source_type,
      sourceId: row.source_id,
      generationJobId: row.generation_job_id,
      createdAtEpoch: new Date(row.source_created_at).getTime(),
    },
  };
}

function serializeGenerationJob(
  job: PostgresObservationGenerationJob,
  enqueueState: 'enqueued' | 'queued_only' | 'skipped',
): Record<string, unknown> {
  return {
    id: job.id,
    status: job.status,
    bullmqJobId: job.bullmqJobId,
    sourceType: job.sourceType,
    sourceId: job.sourceId,
    transport: enqueueState,
    createdAtEpoch: job.createdAtEpoch,
    updatedAtEpoch: job.updatedAtEpoch,
  };
}

function serializeJobStatusResponse(
  job: PostgresObservationGenerationJob,
  enqueueState: 'enqueued' | 'queued_only' | 'skipped',
): Record<string, unknown> {
  return {
    id: job.id,
    status: job.status,
    transport: enqueueState,
    bullmqJobId: job.bullmqJobId,
    sourceType: job.sourceType,
    sourceId: job.sourceId,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    createdAtEpoch: job.createdAtEpoch,
    updatedAtEpoch: job.updatedAtEpoch,
  };
}

function serializeGenerationJobStatus(
  job: PostgresObservationGenerationJob,
): Record<string, unknown> {
  return {
    id: job.id,
    projectId: job.projectId,
    teamId: job.teamId,
    sourceType: job.sourceType,
    sourceId: job.sourceId,
    agentEventId: job.agentEventId,
    serverSessionId: job.serverSessionId,
    jobType: job.jobType,
    status: job.status,
    bullmqJobId: job.bullmqJobId,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    nextAttemptAtEpoch: job.nextAttemptAtEpoch,
    completedAtEpoch: job.completedAtEpoch,
    failedAtEpoch: job.failedAtEpoch,
    cancelledAtEpoch: job.cancelledAtEpoch,
    lastError: job.lastError,
    createdAtEpoch: job.createdAtEpoch,
    updatedAtEpoch: job.updatedAtEpoch,
  };
}
