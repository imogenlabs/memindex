import type express from 'express';
import { z } from 'zod';
import type { HookSpoolDrainer } from '../../hook-spool-drain.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import type { SessionManager } from '../../SessionManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { PRECOMPACT_SUMMARY_TIMEOUT_MS } from '../../../../shared/hook-constants.js';
import { logger } from '../../../../utils/logger.js';

const nudgeSchema = z.object({
  waitForSummary: z.boolean().optional(),
  contentSessionId: z.string().min(1).optional(),
  platformSource: z.string().optional(),
}).default({}).refine(body => !body.waitForSummary || !!body.contentSessionId, {
  message: 'contentSessionId is required when waiting for a summary',
});

export class HookSpoolRoutes extends BaseRouteHandler {
  constructor(
    private drainer: Pick<HookSpoolDrainer, 'requestDrain'>,
    private dbManager: Pick<DatabaseManager, 'getSessionStore'>,
    private sessionManager: Pick<SessionManager, 'getMessageBuffer'>,
  ) { super(); }

  setupRoutes(app: express.Application): void {
    app.post('/api/spool/nudge', validateBody(nudgeSchema), this.wrapHandler(async (req, res) => {
      if (!req.body.waitForSummary) {
        void this.drainer.requestDrain();
        res.status(202).json({ status: 'draining' });
        return;
      }

      // Drain first so the hook's durable capture is in the generator's buffer.
      // Reserve five seconds of the hook request budget for transport and exit.
      const deadline = Date.now() + PRECOMPACT_SUMMARY_TIMEOUT_MS - 5_000;
      await this.drainer.requestDrain();
      const sessionDbId = this.dbManager.getSessionStore().findSessionDbIdByContentSessionId(
        req.body.contentSessionId, this.getPlatformSourceFromRequest(req),
      );
      if (sessionDbId === null) {
        res.json({ status: 'skipped', reason: 'unknown_session' });
        return;
      }
      const settled = await this.sessionManager.getMessageBuffer().waitForSummaries(
        sessionDbId, Math.max(0, deadline - Date.now()),
      );
      if (!settled) logger.warn('HOOK', 'PreCompact summary wait ended without storage confirmation', { sessionDbId });
      res.json({ status: settled ? 'settled' : 'timeout' });
    }));
  }
}
