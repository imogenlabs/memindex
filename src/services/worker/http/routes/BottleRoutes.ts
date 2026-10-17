import express, { Request, Response } from 'express';
import { basename } from 'path';
import { z } from 'zod';
import { DatabaseManager } from '../../DatabaseManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { requireLocalhost } from '../middleware.js';
import { logger } from '../../../../utils/logger.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { isSafeBottleSessionId } from '../../../../shared/bottle-files.js';
import { renderBottleForSession, type RenderBottleOptions } from '../../../endless/BottleService.js';

const renderBottleSchema = z.object({
  contentSessionId: z.string().refine(isSafeBottleSessionId, 'contentSessionId must be a plain session id'),
  transcript_path: z.string().min(1).max(4096).optional(),
  platformSource: z.string().max(64).optional(),
  cwd: z.string().max(4096).optional(),
  wait: z.boolean().optional(),
  requireCompaction: z.boolean().optional(),
});

/**
 * Endless Mode (AMEM-74): POST /api/sessions/render-bottle writes the
 * session's record ("bottle") to `<data dir>/bottles/<session>.md`.
 *
 * `wait: true` renders before answering, with `{ status, bottlePath, mode,
 * lineCount, currentTask }`; SessionStart uses it because the file has to
 * exist before Claude is pointed at it. Without `wait` the render is queued
 * and the answer is `{ status: 'queued' }`.
 *
 * `transcript_path` has to name `<contentSessionId>.jsonl`, so the route can
 * only ever be pointed at a session transcript, never at another file.
 */
export class BottleRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager, private options: RenderBottleOptions = {}) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/sessions/render-bottle', requireLocalhost, validateBody(renderBottleSchema), this.handleRender.bind(this));
  }

  private handleRender = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const body = req.body as z.infer<typeof renderBottleSchema>;

    if (body.transcript_path && basename(body.transcript_path) !== `${body.contentSessionId}.jsonl`) {
      this.badRequest(res, 'transcript_path must be the session\'s own transcript');
      return;
    }

    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    if (settings.MEMINDEX_ENDLESS_MODE_ENABLED === 'false') {
      res.json({ status: 'disabled' });
      return;
    }
    if (body.cwd && isProjectExcluded(body.cwd, settings.MEMINDEX_EXCLUDED_PROJECTS)) {
      res.json({ status: 'skipped', reason: 'project_excluded' });
      return;
    }

    const render = () => renderBottleForSession(this.dbManager.getSessionStore(), {
      contentSessionId: body.contentSessionId,
      transcriptPath: body.transcript_path,
      platformSource: body.platformSource,
      cwd: body.cwd,
      requireCompaction: body.requireCompaction,
    }, this.options);

    if (body.wait) {
      const outcome = await render();
      logger.debug('WORKER', 'Endless Mode bottle render', { contentSessionId: body.contentSessionId, status: outcome.status });
      res.json(outcome);
      return;
    }

    res.json({ status: 'queued' });
    render().catch(error => {
      logger.error('WORKER', 'Endless Mode bottle render failed (non-blocking)', {
        contentSessionId: body.contentSessionId,
      }, error instanceof Error ? error : new Error(String(error)));
    });
  });
}
