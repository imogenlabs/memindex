import { logChromaWriteFailure } from '../../search/errors.js';
import express, { Request, Response } from 'express';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { DatabaseManager } from '../../DatabaseManager.js';
import '../../../sqlite/manual-session.js';
import {
  ingestMemorySource,
  claudeProjectsDir,
  MemorySourceError,
  type MemoryIngestDeps,
  type MemoryIngestReport,
  type MemoryObservationToStore,
} from '../../../memory/ingest.js';
import { computeObservationContentHash, computeObservationDetailsHash, type ObservationDetails } from '../../../sqlite/observations/store.js';
import { logger } from '../../../../utils/logger.js';

export class MemoryIngestRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/memory/ingest', this.wrapHandler(this.handleIngest.bind(this)));
  }

  private buildDeps(): MemoryIngestDeps {
    const sessionStore = this.dbManager.getSessionStore();
    const chromaSync = this.dbManager.getChromaSync();

    return {
      storeMemoryObservation: async (obs: MemoryObservationToStore) => {
        const memorySessionId = sessionStore.getOrCreateManualSession(obs.project);
        const observation = {
          type: obs.type,
          title: obs.title,
          subtitle: obs.subtitle,
          facts: [] as string[],
          narrative: obs.narrative,
          concepts: obs.concepts,
          files_read: [] as string[],
          files_modified: [] as string[],
          metadata: JSON.stringify(obs.metadata),
        };

        const contentHash = computeObservationContentHash(memorySessionId, observation.title, observation.narrative);
        const detailsHash = computeObservationDetailsHash(contentHash, observation);
        const existing = (sessionStore.db
          .prepare(`SELECT id, type, subtitle, facts, concepts FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
            ORDER BY content_hash = ? DESC`)
          .all(memorySessionId, contentHash, detailsHash, detailsHash) as Array<ObservationDetails & { id: number }>)
          .find(row => computeObservationDetailsHash(contentHash, row) === detailsHash);
        if (existing) return { id: existing.id, deduped: true };

        const result = sessionStore.storeObservation(
          memorySessionId,
          obs.project,
          observation,
          0,
          0,
          obs.createdAtEpoch,
          undefined,
          { skipTitleDedup: true }
        );

        if (chromaSync && !result.mergedIntoExisting) {
          chromaSync
            .syncObservation(result.id, memorySessionId, obs.project, observation, 0, result.createdAtEpoch)
            .catch((err: unknown) => {
              logChromaWriteFailure('CHROMA', 'memory-ingest Chroma sync failed', { id: result.id }, err);
            });
        }

        return { id: result.id, deduped: result.mergedIntoExisting };
      },
    };
  }

  private async handleIngest(req: Request, res: Response): Promise<void> {
    const body = (req.body ?? {}) as { source?: unknown; all?: unknown; requireCwd?: unknown };
    const source = typeof body.source === 'string' ? body.source.trim() : '';
    const all = body.all === true;
    if (!source && !all) {
      this.badRequest(res, 'source is required (or pass all=true)');
      return;
    }
    const requireCwd = body.requireCwd === true;
    const effectiveSource = source || claudeProjectsDir();

    logger.info('INGEST', 'Memory ingest starting', { source: effectiveSource, all, requireCwd });
    let report: MemoryIngestReport;
    try {
      report = await ingestMemorySource(effectiveSource, { all, requireCwd }, this.buildDeps());
    } catch (error: unknown) {
      if (error instanceof MemorySourceError) {
        this.badRequest(res, error.message);
        return;
      }
      throw error;
    }
    logger.info('INGEST', 'Memory ingest complete', {
      found: report.found,
      stored: report.stored,
      deduped: report.deduped,
      skipped: report.skipped,
      failed: report.failed,
    });

    // Every local write nudges cloud sync, as /api/memory/save does.
    if (report.stored > 0) this.dbManager.getCloudSync()?.notify();

    res.json(report);
  }
}
