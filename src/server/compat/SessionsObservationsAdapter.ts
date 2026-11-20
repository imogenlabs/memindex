import type { Application, Request, Response } from 'express';
import { z } from 'zod';
import type { RouteHandler } from '../../services/server/Server.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { PostgresServerSessionsRepository } from '../../storage/postgres/server-sessions.js';
import { logger } from '../../utils/logger.js';
import { requirePostgresPermission } from '../middleware/postgres-auth.js';
import { serverUsageGuards } from '../middleware/usage-guards.js';
import { IngestEventsService } from '../services/IngestEventsService.js';
import type { CreatePostgresAgentEventInput } from '../../storage/postgres/agent-events.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';

const COMPAT_SOURCE_ADAPTER = 'claude-code-compat';
const COMPAT_EVENT_TYPE = 'tool_use';

const observationsSchema = z.object({
  contentSessionId: z.string().min(1),
  tool_name: z.string().min(1),
  tool_input: z.unknown().optional(),
  tool_response: z.unknown().optional(),
  cwd: z.string().optional(),
  agentId: z.string().optional(),
  agentType: z.string().optional(),
  platformSource: z.string().optional(),
  tool_use_id: z.string().optional(),
  toolUseId: z.string().optional(),
}).passthrough();

export interface SessionsObservationsAdapterOptions {
  pool: PostgresPool;
  ingestEvents: IngestEventsService;
  authMode?: string;
  allowLocalDevBypass?: boolean;
}

export class SessionsObservationsAdapter implements RouteHandler {
  constructor(private readonly options: SessionsObservationsAdapterOptions) {}

  setupRoutes(app: Application): void {
    const writeAuth = [requirePostgresPermission(this.options.pool, 'memory.write', {
      authMode: this.options.authMode,
      allowLocalDevBypass: this.options.allowLocalDevBypass,
    }), ...serverUsageGuards(this.options.pool, { write: true })];

    app.post('/api/sessions/observations', writeAuth, this.asyncHandler(async (req, res) => {
      const parsed = observationsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'ValidationError', issues: parsed.error.issues });
        return;
      }
      const teamId = req.authContext?.teamId ?? null;
      const projectId = req.authContext?.projectId ?? null;
      if (!teamId) {
        res.status(403).json({ error: 'Forbidden', message: 'API key is not bound to a team' });
        return;
      }
      if (!projectId) {
        res.status(400).json({
          error: 'BadRequest',
          message: 'Legacy /api/sessions/observations requires a project-scoped API key',
        });
        return;
      }

      try {
        await this.ingestCompatObservation(req, res, parsed.data, teamId, projectId);
      } catch (error) {
        logger.error('SYSTEM', 'compat observations adapter failed', {
          error: error instanceof Error ? error.message : String(error),
          contentSessionId: parsed.data.contentSessionId,
        });
        res.status(500).json({ stored: false, reason: 'internal_error' });
      }
    }));
  }

  private async ingestCompatObservation(
    req: Request,
    res: Response,
    data: z.infer<typeof observationsSchema>,
    teamId: string,
    projectId: string,
  ): Promise<void> {
    const platformSource = normalizePlatformSource(
      typeof data.platformSource === 'string'
        ? data.platformSource
        : DEFAULT_PLATFORM_SOURCE,
    );
    const session = await resolveServerSession({
      pool: this.options.pool,
      teamId,
      projectId,
      contentSessionId: data.contentSessionId,
      platformSource,
      agentId: typeof data.agentId === 'string' ? data.agentId : null,
      agentType: typeof data.agentType === 'string' ? data.agentType : null,
    });

    const toolUseId = typeof data.tool_use_id === 'string'
      ? data.tool_use_id
      : (typeof data.toolUseId === 'string' ? data.toolUseId : null);

    const input: CreatePostgresAgentEventInput = {
      projectId,
      teamId,
      serverSessionId: session.id,
      sourceAdapter: COMPAT_SOURCE_ADAPTER,
      sourceEventId: toolUseId,
      eventType: COMPAT_EVENT_TYPE,
      platformSource,
      payload: {
        contentSessionId: data.contentSessionId,
        tool_name: data.tool_name,
        tool_input: data.tool_input ?? null,
        tool_response: data.tool_response ?? null,
        cwd: data.cwd ?? null,
        platformSource,
        agentId: data.agentId ?? null,
        agentType: data.agentType ?? null,
        toolUseId,
      },
      metadata: { compat: 'sessions/observations' },
      occurredAt: new Date(),
    };

    const result = await this.options.ingestEvents.ingestOne(input, {
      source: 'http_post_api_sessions_observations',
      apiKeyId: req.authContext?.apiKeyId ?? null,
      actorId: null,
      sourceAdapter: COMPAT_SOURCE_ADAPTER,
    });
    res.json({
      status: 'queued',
      observationCount: 1,
      sessionId: session.id,
      serverSessionId: session.id,
      eventId: result.event.id,
      generationJobId: result.outbox?.id ?? null,
      transport: result.enqueueState,
    });
  }

  private asyncHandler(fn: (req: Request, res: Response) => Promise<void> | void) {
    return (req: Request, res: Response, next: (err?: unknown) => void): void => {
      Promise.resolve(fn(req, res)).catch(next);
    };
  }
}

export async function resolveServerSession(input: {
  pool: PostgresPool;
  teamId: string;
  projectId: string;
  contentSessionId: string;
  platformSource: string | null;
  agentId: string | null;
  agentType: string | null;
}): Promise<{ id: string; projectId: string; teamId: string }> {
  const repo = new PostgresServerSessionsRepository(input.pool);
  const platformSource = input.platformSource
    ? normalizePlatformSource(input.platformSource)
    : null;
  const existing = await repo.findByExternalIdForScope({
    externalSessionId: input.contentSessionId,
    projectId: input.projectId,
    teamId: input.teamId,
    platformSource,
  });
  if (existing) {
    return { id: existing.id, projectId: existing.projectId, teamId: existing.teamId };
  }
  const createInput = {
    projectId: input.projectId,
    teamId: input.teamId,
    externalSessionId: input.contentSessionId,
    contentSessionId: input.contentSessionId,
    agentId: input.agentId,
    agentType: input.agentType,
    platformSource,
  };
  try {
    const created = await repo.create(createInput);
    return { id: created.id, projectId: created.projectId, teamId: created.teamId };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    if ((err as Error & { code?: string }).code === '23505') {
      const racedRow = await repo.findByExternalIdForScope({
        externalSessionId: input.contentSessionId,
        projectId: input.projectId,
        teamId: input.teamId,
        platformSource,
      });
      if (racedRow) {
        return { id: racedRow.id, projectId: racedRow.projectId, teamId: racedRow.teamId };
      }
    }
    throw error;
  }
}
