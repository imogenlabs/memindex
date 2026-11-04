import path from 'path';
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { addPin, backfillBranches, listPinnedNotes, PinError, PIN_WHY_MAX_LENGTH, queryFirst, removePins, unpromotePins } from '../../../sqlite/branch-memory.js';
import { emitContextInvalidation } from '../../../../shared/context-invalidation.js';
import { logger } from '../../../../utils/logger.js';
import { repoIdentity } from '../../../../shared/git-branch.js';

const pinSchema = z.object({
  observationId: z.number().int().positive(),
  branch: z.string().trim().max(255).nullable().optional(),
  why: z.string().max(2000).nullable().optional(),
  cwd: z.string().max(4096).optional(),
}).strict();

const unpromoteSchema = z.object({
  projects: z.array(z.string().min(1)).min(1),
  branch: z.string().trim().min(1).max(255).optional(),
}).strict();

export class PinRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/pins', validateBody(pinSchema), this.handlePin.bind(this));
    app.delete('/api/pins/:observationId', this.handleUnpin.bind(this));
    app.post('/api/pins/unpromote', validateBody(unpromoteSchema), this.handleUnpromote.bind(this));
    app.get('/api/pins', this.handleList.bind(this));
    app.post('/api/branches/backfill', this.handleBackfill.bind(this));
  }

  private handlePin = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const body = req.body as z.infer<typeof pinSchema>;
    const db = this.dbManager.getSessionStore().db;
    try {
      const { cwd, ...input } = body;
      const repoId = cwd && path.isAbsolute(cwd) ? await repoIdentity(cwd) : null;
      const { pin, created } = addPin(db, { ...input, repoId });
      emitContextInvalidation({ projects: [pin.project] }, 'pin changed');
      logger.debug('HTTP', 'Note pinned', { observationId: pin.observationId, branch: pin.branch, created });
      res.json({ success: true, created, pin });
    } catch (error) {
      if (error instanceof PinError) {
        if (error.reason === 'not_found') this.notFound(res, error.message);
        else this.badRequest(res, `${error.message} Keep the reason under ${PIN_WHY_MAX_LENGTH} characters.`);
        return;
      }
      throw error;
    }
  });

  /**
   * Removing a pin names what to remove: ?branch=<name>, ?projectWide=true, or ?all=true.
   * A blank branch or no selector at all is a 400, never "everything".
   */
  private handleUnpin = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const observationId = this.parseIntParam(req, res, 'observationId');
    if (observationId === null) return;
    const { branch, projectWide, all } = req.query;
    const selectors = [branch !== undefined, projectWide === 'true', all === 'true'].filter(Boolean).length;
    if (selectors !== 1) {
      this.badRequest(res, 'Name what to remove: branch=<name>, projectWide=true or all=true.');
      return;
    }
    let target: Parameters<typeof removePins>[1];
    if (branch !== undefined) {
      if (typeof branch !== 'string' || !branch.trim()) {
        this.badRequest(res, 'The branch name is blank. Use projectWide=true or all=true to remove those pins.');
        return;
      }
      target = { observationId, branch: branch.trim() };
    } else if (projectWide === 'true') {
      target = { observationId, projectWide: true };
    } else {
      target = { observationId, all: true };
    }
    const db = this.dbManager.getSessionStore().db;
    const project = queryFirst<{ project: string }>(db, 'SELECT project FROM observations WHERE id = ?', observationId)?.project;
    const removed = removePins(db, target);
    if (project && removed > 0) emitContextInvalidation({ projects: [project] }, 'pin changed', 'removal');
    res.json({ success: true, removed });
  });

  private handleUnpromote = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { projects, branch } = req.body as z.infer<typeof unpromoteSchema>;
    const restored = unpromotePins(this.dbManager.getSessionStore().db, projects, branch);
    if (restored > 0) emitContextInvalidation({ projects }, 'pin changed');
    res.json({ success: true, restored });
  });

  private handleList = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const projects = typeof req.query.projects === 'string' && req.query.projects
      ? req.query.projects.split(',').map(project => project.trim()).filter(Boolean)
      : typeof req.query.project === 'string' && req.query.project ? [req.query.project] : [];
    if (projects.length === 0) {
      this.badRequest(res, 'project is required');
      return;
    }
    const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : null;
    res.json({ pins: listPinnedNotes(this.dbManager.getSessionStore().db, projects, branch) });
  });

  private handleBackfill = this.wrapHandler(async (_req: Request, res: Response): Promise<void> => {
    res.json({ success: true, ...(await backfillBranches(this.dbManager.getSessionStore().db)) });
  });
}
