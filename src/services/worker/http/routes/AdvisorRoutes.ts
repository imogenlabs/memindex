import express, { Request, Response } from 'express';
import { z } from 'zod';
import { DatabaseManager } from '../../DatabaseManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { logger } from '../../../../utils/logger.js';
import { ingestAdvisorCalls } from '../shared.js';
import { LISTING_OFFSET_CAP_MESSAGE, MAX_LISTING_OFFSET, capListingPage } from '../../../../shared/listing-offset-cap.js';

const advisorCallsIngestSchema = z.object({
  contentSessionId: z.string().min(1),
  platformSource: z.string().optional(),
  cwd: z.string().optional(),
  transcriptPath: z.string().optional(),
  calls: z.array(z.object({
    toolUseId: z.string().min(1),
    advice: z.string().min(1),
    advisorModel: z.string().nullable().optional(),
    occurredAtEpoch: z.number().int().nonnegative(),
    lastUserMessage: z.string().nullable().optional(),
    transcriptByteOffset: z.number().int().nonnegative().nullable().optional(),
  })).min(1).max(50),
}).passthrough();

export class AdvisorRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/advisor-calls', this.handleGetAdvisorCalls.bind(this));
    app.get('/api/advisor-call/:id', this.handleGetAdvisorCallById.bind(this));
    app.post('/api/advisor-calls', validateBody(advisorCallsIngestSchema), this.handleIngestAdvisorCalls.bind(this));
  }

  private handleGetAdvisorCalls = this.wrapHandler((req: Request, res: Response): void => {
    const requestedOffset = parseInt(req.query.offset as string, 10) || 0;
    const offset = Math.max(Number.isSafeInteger(requestedOffset) ? requestedOffset : 0, 0);
    if (offset > MAX_LISTING_OFFSET) {
      this.badRequest(res, LISTING_OFFSET_CAP_MESSAGE);
      return;
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 100);
    const project = req.query.project as string | undefined;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    res.json(capListingPage(
      this.dbManager.getSessionStore().getAdvisorCalls(offset, limit, project, platformSource),
      offset,
      limit,
    ));
  });

  private handleGetAdvisorCallById = this.wrapHandler((req: Request, res: Response): void => {
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;

    const store = this.dbManager.getSessionStore();
    const advisorCall = store.getAdvisorCallById(id);

    if (!advisorCall) {
      logger.debug('WORKER', 'Advisor call not found', { id });
      this.notFound(res, `Advisor call #${id} not found`);
      return;
    }

    res.json(advisorCall);
  });

  private handleIngestAdvisorCalls = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { contentSessionId, cwd, transcriptPath, calls } = req.body as z.infer<typeof advisorCallsIngestSchema>;
    res.json(await ingestAdvisorCalls({
      contentSessionId,
      platformSource: this.getPlatformSourceFromRequest(req),
      cwd,
      transcriptPath,
      calls,
    }, this.dbManager));
  });
}
