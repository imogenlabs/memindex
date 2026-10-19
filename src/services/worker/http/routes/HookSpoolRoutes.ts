import type express from 'express';
import { z } from 'zod';
import type { HookSpoolDrainer } from '../../hook-spool-drain.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { PRECOMPACT_SUMMARY_TIMEOUT_MS } from '../../../../shared/hook-constants.js';
import { logger } from '../../../../utils/logger.js';

const nudgeSchema = z.object({
  waitForSummary: z.boolean().optional(),
  contentSessionId: z.string().min(1).optional(),
  platformSource: z.string().optional(),
  captureKey: z.string().regex(/^summarize-[a-f0-9]{64}$/).optional(),
}).default({}).refine(body => !body.waitForSummary || (!!body.contentSessionId && !!body.captureKey), {
  message: 'contentSessionId and captureKey are required when waiting for a summary',
});

export class HookSpoolRoutes extends BaseRouteHandler {
  constructor(
    private drainer: Pick<HookSpoolDrainer, 'requestDrain'>,
    private dbManager: Pick<DatabaseManager, 'getSessionStore'>,
  ) { super(); }

  setupRoutes(app: express.Application): void {
    app.post('/api/spool/nudge', validateBody(nudgeSchema), this.wrapHandler(async (req, res) => {
      if (!req.body.waitForSummary) {
        void this.drainer.requestDrain();
        res.status(202).json({ status: 'draining' });
        return;
      }

      // Reserve five seconds of the hook request budget for transport and exit.
      const deadline = Date.now() + PRECOMPACT_SUMMARY_TIMEOUT_MS - 5_000;
      const store = this.dbManager.getSessionStore();
      let settled = false;
      do {
        await this.drainer.requestDrain();
        // Only this capture's confirmation (storage or deliberate skip) proves
        // completion. A retained capture or a lost in-RAM batch cannot pass.
        settled = store.isHookSpoolEntryConsumed(`confirmed:${req.body.captureKey}`);
        if (settled) break;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        // Retry transient ingest failures while waiting, rather than deferring
        // the handoff to the worker's thirty-second safety sweep.
        await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
      } while (Date.now() < deadline);
      if (!settled) logger.warn('HOOK', 'PreCompact summary wait ended without storage confirmation', { captureKey: req.body.captureKey });
      res.json({ status: settled ? 'settled' : 'timeout' });
    }));
  }
}
