import path from 'node:path';
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { saveMemory } from '../../../memory/save-memory.js';
import { logger } from '../../../../utils/logger.js';
import { getProjectWriteContextAsync, isAbsoluteFilesystemPath, normalizeExplicitProject } from '../../../../utils/project-name.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { noteBranchFor } from '../../../../shared/event-branch.js';

const saveMemorySchema = z.object({
  text: z.string().trim().min(1),
  title: z.string().optional(),
  project: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  cwd: z.string().optional(),
  branch: z.string().max(255).optional(),
  upsert: z.boolean().optional(),
  type: z.enum(['decision', 'bugfix', 'feature', 'refactor', 'discovery', 'change']).optional(),
  files: z.array(z.string().min(1).max(1024)).max(50).optional(),
}).strict();

export class MemoryRoutes extends BaseRouteHandler {
  constructor(
    private dbManager: DatabaseManager,
    private defaultProject: string
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/memory/save', validateBody(saveMemorySchema), this.handleSaveMemory.bind(this));
  }

  private handleSaveMemory = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { cwd, ...input } = req.body as { cwd?: string; project?: string; branch?: string; metadata?: Record<string, unknown> };
    const checkout = typeof cwd === 'string' && cwd.trim() ? cwd : '';
    const excluded = process.env.MEMINDEX_EXCLUDED_PROJECTS
      ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_EXCLUDED_PROJECTS;
    const rawProject = input.project?.trim() || (typeof input.metadata?.project === 'string' ? input.metadata.project.trim() : '');
    const pathExcluded = (value: string): boolean => {
      const paths = /^[A-Za-z]:[\\/]|^\\\\/.test(value) ? path.win32 : path.posix;
      return isProjectExcluded(value, excluded) || isProjectExcluded(paths.normalize(value), excluded);
    };
    if ((checkout && pathExcluded(checkout))
      || (rawProject && isAbsoluteFilesystemPath(rawProject) && pathExcluded(rawProject))) {
      res.json({ success: false, skipped: true, reason: 'project_excluded' });
      return;
    }
    if (rawProject && isAbsoluteFilesystemPath(rawProject)) {
      input.project = await normalizeExplicitProject(rawProject);
      if (typeof input.metadata?.project === 'string' && isAbsoluteFilesystemPath(input.metadata.project)) {
        input.metadata = { ...input.metadata, project: input.project };
      }
    } else if (checkout && !rawProject) {
      input.project = (await getProjectWriteContextAsync(checkout)).primary;
    }
    if (!input.branch && checkout) input.branch = noteBranchFor(checkout) ?? undefined;
    const result = saveMemory(this.dbManager, this.defaultProject, input as Parameters<typeof saveMemory>[2]);
    logger.debug('HTTP', 'Explicit memory request completed', { id: result.id });
    res.json(result);
  });
}
