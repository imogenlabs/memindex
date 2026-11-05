import express, { Request, Response } from 'express';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { logger } from '../../../../utils/logger.js';
import { buildSavingsReport, type SavingsRow } from '../../../savings/SavingsReport.js';

const DEFAULT_DAYS = 30;
const MAX_DAYS = 3650;

export class SavingsRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/savings', this.handleGet.bind(this));
  }

  private handleGet = this.wrapHandler((req: Request, res: Response): void => {
    const rawDays = this.toStringParam(req.query.days as string | string[] | undefined);
    const days = rawDays === '' ? DEFAULT_DAYS : Number(rawDays);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
      this.badRequest(res, `days must be a whole number from 1 to ${MAX_DAYS}`);
      return;
    }
    const project = this.toStringParam(req.query.project as string | string[] | undefined);

    const since = Date.now() - days * 86_400_000;
    const db = this.dbManager.getSessionStore().db;
    const rows = db.prepare(`
      SELECT o.id, o.memory_session_id, o.project, o.type, o.title, o.subtitle, o.narrative, o.facts,
             o.discovery_tokens, o.created_at, o.created_at_epoch,
             COALESCE(s.observed_model, o.generated_by_model) AS observed_model
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.created_at_epoch >= ?${project ? ' AND o.project = ?' : ''}
    `).all(...(project ? [since, project] : [since])) as SavingsRow[];

    const report = buildSavingsReport(rows, days);
    logger.debug('HTTP', 'Savings report built', { days, project: project || 'all', notes: report.total.observations });
    res.json(report);
  });
}
