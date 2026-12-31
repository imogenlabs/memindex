import express, { Request, Response } from 'express';
import { z } from 'zod';
import { DatabaseManager } from '../../DatabaseManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { getProjectContextAsync, getProjectWriteContextAsync } from '../../../../utils/project-name.js';
import { localCheckoutPathProblem } from '../../../../shared/local-checkout-path.js';
import { logger } from '../../../../utils/logger.js';
import { redactJsonStrings } from '../../../../utils/redaction.js';
import type { WorkStateFields } from '../../../sqlite/work-state.js';
import {
  fitWorkStateLines,
  renderWorkStateLines,
  WORK_STATE_SECTION_CHARACTER_LIMIT,
} from '../../../context/sections/WorkStateRenderer.js';

export const MAX_WORK_STATE_FIELDS_JSON_CHARS = 2_000;

const workStateFieldsSchema = z.custom<WorkStateFields>(value =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([key, field]) => key.length > 0 && (
      field === null || typeof field === 'string' || typeof field === 'boolean'
      || (typeof field === 'number' && Number.isFinite(field))
    )),
  'fields must map non-empty keys to strings, finite numbers, booleans or null',
).transform(fields => ({ ...fields }));

const workStateWriteSchema = z.object({
  cwd: z.string().refine(value => value.trim().length > 0, 'cwd is required'),
  list: z.string().trim().min(1).max(200),
  fields: workStateFieldsSchema
    .refine(fields => Object.keys(fields).length > 0, 'fields must set at least one key')
    .refine(
      fields => JSON.stringify(fields).length <= MAX_WORK_STATE_FIELDS_JSON_CHARS,
      `fields must be at most ${MAX_WORK_STATE_FIELDS_JSON_CHARS} characters as JSON`,
    ),
});

export class WorkStateRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/work-state/entries', validateBody(workStateWriteSchema), this.handleWrite.bind(this));
    app.get('/api/work-state', this.handleRead());
    app.get('/api/work-state/export', this.handleRead(true));
  }

  private handleWrite = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { cwd, list, fields: writtenFields } = req.body as z.infer<typeof workStateWriteSchema>;
    // Redacted before anything reads them: the stored row, which syncs and is
    // shown at every SessionStart, and the reply all see this copy.
    const fields = redactJsonStrings(writtenFields);
    const cwdProblem = localCheckoutPathProblem(cwd);
    if (cwdProblem) {
      this.badRequest(res, cwdProblem);
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');

    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    if (isProjectExcluded(cwd, settings.MEMINDEX_EXCLUDED_PROJECTS)) {
      logger.debug('WORKER', 'Work state write skipped for an excluded project', { cwd, list });
      res.send('Not saved: this project is excluded from memindex (MEMINDEX_EXCLUDED_PROJECTS).');
      return;
    }

    const checkout = await getProjectWriteContextAsync(cwd, process.platform, { temporaryCatchAll: false });
    const store = this.dbManager.getSessionStore();
    store.appendWorkStateEntry({ project: checkout.primary, listName: list, fields });
    logger.debug('WORKER', 'Work state entry saved', { project: checkout.primary, list });
    const openLines = renderWorkStateLines(store.getWorkStateEntries(checkout.allProjects, list), Date.now());
    const saved = `Saved to "${list}" in ${checkout.primary}.`;
    res.send(openLines.length > 0
      ? fitWorkStateLines(`${saved} Still open in it:`, openLines, WORK_STATE_SECTION_CHARACTER_LIMIT)
      : `${saved} Nothing in it is open now.`);
  });

  private handleRead = (exportHistory = false) => this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const cwd = typeof req.query.cwd === 'string' ? req.query.cwd : '';
    if (!cwd.trim()) {
      this.badRequest(res, 'cwd is required');
      return;
    }
    const cwdProblem = localCheckoutPathProblem(cwd);
    if (cwdProblem) {
      this.badRequest(res, cwdProblem);
      return;
    }
    const list = typeof req.query.list === 'string' && req.query.list.trim() ? req.query.list.trim() : undefined;
    const includeClosed = req.query.includeClosed === 'true';

    const checkout = await getProjectContextAsync(cwd);
    const entries = this.dbManager.getSessionStore().getWorkStateEntries(checkout.allProjects, list);
    // Export the ordered patches, including closures and cleared fields, rather
    // than the presentation text that an MCP client may have to shorten.
    if (exportHistory) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', 'attachment; filename="work-state.json"');
      res.json({ version: 1, project: checkout.primary, projects: checkout.allProjects, list: list ?? null, entries });
      return;
    }
    const lines = renderWorkStateLines(entries, Date.now(), includeClosed);

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (lines.length > 0) {
      res.send(lines.join('\n'));
    } else if (includeClosed) {
      res.send(`Nothing recorded${list ? ` in "${list}"` : ''} for ${checkout.primary}.`);
    } else {
      res.send(`Nothing open${list ? ` in "${list}"` : ''} for ${checkout.primary}. Pass includeClosed to see closed items.`);
    }
  });
}
