
import express, { Request, Response } from 'express';
import { logger } from '../../../../utils/logger.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { z } from 'zod';
import { validateBody } from '../middleware/validateBody.js';
import type { ViewerSyncService } from '../../../sync/ViewerSyncService.js';

/**
 * Cloud sync status endpoint (sync to a hub you run yourself).
 *
 * Registered unconditionally: an unconfigured install (no token/user id →
 * DatabaseManager.getCloudSync() returns null) still answers 200 with
 * `{configured: false}` so callers (the /cloud-sync skill, dashboards) can
 * distinguish "not set up" from "worker down" without special-casing a 404/500.
 */
export class CloudSyncRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager, private viewerSync?: Pick<ViewerSyncService, 'statusWithProbe'>,
    private updateViewerActivity?: (viewerId: string, visible: boolean, sequence: number) => boolean) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/sync/status', this.handleGetStatus.bind(this));
    app.post('/api/sync/activity', validateBody(z.object({
      viewerId: z.string().min(1).max(128), visible: z.boolean(),
      sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }).strict()), this.wrapHandler((req, res) => {
      if (this.updateViewerActivity && !this.updateViewerActivity(req.body.viewerId, req.body.visible, req.body.sequence)) {
        res.status(429).json({ error: 'Too many active viewer leases.' });
        return;
      }
      res.status(204).end();
    }));
  }

  private handleGetStatus = this.wrapHandler(async (_req: Request, res: Response): Promise<void> => {
    const cloudSync = this.dbManager.getCloudSync();
    if (!cloudSync) {
      logger.debug('CLOUD_SYNC', 'Status requested but cloud sync is not configured');
      res.json({ configured: false });
      return;
    }
    // Always performs an authenticated, read-only SyncHub status GET. An
    // empty local queue alone is not evidence that the connection works.
    res.setHeader('Cache-Control', 'no-store');
    res.json(this.viewerSync ? await this.viewerSync.statusWithProbe() : await cloudSync.statusWithHubProbe());
  });
}
