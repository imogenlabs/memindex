import path from 'path';
import { existsSync } from 'fs';
import { logger } from '../../utils/logger.js';
import { ChromaSync, type MergedIntoProjectTarget } from '../sync/ChromaSync.js';
import { emitRemapProject, hasSyncLane } from '../sync/remap-outbox.js';
import { resolveDbPath } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { openConfiguredSqliteDatabase } from '../sqlite/connection.js';

export interface ProjectMergeResult {
  from: string;
  into: string;
  mergedObservations: number;
  mergedSummaries: number;
  chromaUpdates: number;
  chromaFailed: number;
  dryRun: boolean;
}

class DryRunRollback extends Error {}

export async function mergeProjectInto(opts: {
  from: string;
  into: string;
  dataDirectory?: string;
  dryRun?: boolean;
}): Promise<ProjectMergeResult> {
  // Project keys retain the checkout's literal spelling. Trimming here can
  // merge a different sibling project and publish that remap to every device.
  const from = opts.from;
  const into = opts.into;
  if (!from.trim() || !into.trim()) {
    throw new Error('project merge needs both <from> and <into>');
  }
  if (from === into) {
    throw new Error(`project merge: <from> and <into> are both "${from}"`);
  }

  const dryRun = opts.dryRun ?? false;
  const result: ProjectMergeResult = {
    from,
    into,
    mergedObservations: 0,
    mergedSummaries: 0,
    chromaUpdates: 0,
    chromaFailed: 0,
    dryRun,
  };

  const dbPath = opts.dataDirectory ? path.join(opts.dataDirectory, 'memindex.db') : resolveDbPath();
  if (!existsSync(dbPath)) {
    throw new Error(`No memindex database at ${dbPath}`);
  }

  const chromaTargets: MergedIntoProjectTarget[] = [];
  const db = openConfiguredSqliteDatabase(dbPath);
  try {
    const patchable = (table: 'observations' | 'session_summaries') => db.prepare(
      `SELECT id FROM ${table}
        WHERE project = ? AND (merged_into_project IS NULL OR merged_into_project = ?)`
    ).all(from, into) as Array<{ id: number }>;

    const merge = db.transaction(() => {
      if (hasSyncLane(db)) {
        const remap = emitRemapProject(
          db,
          { project: from, merged_into_project_is_null: true },
          { merged_into_project: into }
        );
        result.mergedObservations = remap.observations;
        result.mergedSummaries = remap.summaries;
      } else {
        // A database that has never had the sync lane has never synced, so
        // there is no replica state to keep converged.
        result.mergedObservations = db.prepare(
          'UPDATE observations SET merged_into_project = ? WHERE project = ? AND merged_into_project IS NULL'
        ).run(into, from).changes;
        result.mergedSummaries = db.prepare(
          'UPDATE session_summaries SET merged_into_project = ? WHERE project = ? AND merged_into_project IS NULL'
        ).run(into, from).changes;
      }
      for (const row of patchable('observations')) chromaTargets.push({ docType: 'observation', sqliteId: row.id });
      for (const row of patchable('session_summaries')) chromaTargets.push({ docType: 'session_summary', sqliteId: row.id });
      if (dryRun) throw new DryRunRollback();
    });

    try {
      merge();
    } catch (error) {
      if (!(error instanceof DryRunRollback)) throw error;
    }
  } finally {
    db.close();
  }

  if (
    !dryRun &&
    chromaTargets.length > 0 &&
    SettingsDefaultsManager.loadFromFile(path.join(path.dirname(dbPath), 'settings.json')).MEMINDEX_CHROMA_ENABLED !== 'false'
  ) {
    try {
      await new ChromaSync('memindex').updateMergedIntoProject(chromaTargets, into);
      result.chromaUpdates = chromaTargets.length;
    } catch (error) {
      result.chromaFailed = chromaTargets.length;
      logger.warn('SYSTEM', 'Project merge committed; Chroma metadata patch failed (run the command again to retry)', {
        from,
        into,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  logger.info('SYSTEM', 'Project merge finished', { ...result });
  return result;
}

const WORKER_MERGE_TIMEOUT_MS = 10 * 60 * 1000;

export async function runProjectMergeCommand(
  opts: {
    from: string;
    into: string;
    dryRun?: boolean;
    dataDirectory?: string;
  },
  requestWorker: typeof workerHttpRequest = workerHttpRequest,
): Promise<ProjectMergeResult & { ranIn: 'worker' | 'cli' }> {
  const dryRun = opts.dryRun ?? false;
  let response: Response | null = null;
  try {
    response = await requestWorker('/api/projects/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: opts.from, into: opts.into, dryRun }),
      timeoutMs: WORKER_MERGE_TIMEOUT_MS,
    });
  } catch (error: unknown) {
    // A timeout or reset can follow an accepted POST. The worker still owns
    // that merge; only a refused connection proves no request reached it.
    if (!isConnectionRefusedError(error)) throw error;
    logger.info('SYSTEM', 'Worker connection refused; running the project merge in this process', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (response && response.status !== 404) {
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`The worker refused the project merge (HTTP ${response.status}): ${body}`);
    }
    return { ...(JSON.parse(body) as ProjectMergeResult), ranIn: 'worker' };
  }

  const result = await mergeProjectInto({ from: opts.from, into: opts.into, dryRun, dataDirectory: opts.dataDirectory });
  return { ...result, ranIn: 'cli' };
}
