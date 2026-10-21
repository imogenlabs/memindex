import path from 'path';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { Database } from 'bun:sqlite';
import { DATA_DIR } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';

const RECLAIM_MARKER_FILENAME = '.fts-bloat-reclaim-started';

const RECLAIMABLE_FTS_TABLES = ['observations_fts', 'session_summaries_fts'] as const;

const DEFAULT_START_DELAY_MS = 60_000;
const DEFAULT_PAGES_PER_MERGE_STEP = 256;
const DEFAULT_PAUSE_BETWEEN_MERGE_STEPS_MS = 25;

export interface FtsBloatReclaimOptions {
  dataDir?: string;
  startDelayMs?: number;
  pagesPerMergeStep?: number;
  pauseBetweenMergeStepsMs?: number;
}

export interface FtsTableReclaimResult {
  table: string;
  mergeSteps: number;
}

function ftsTableExists(db: Database, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) != null;
}

function totalChanges(db: Database): number {
  return (db.query('SELECT total_changes() AS changes').get() as { changes: number }).changes;
}

function pauseWithoutHoldingTheProcess(milliseconds: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, milliseconds);
    timer.unref?.();
  });
}

export async function reclaimFtsBloatInBoundedSteps(
  db: Database,
  options: FtsBloatReclaimOptions = {}
): Promise<FtsTableReclaimResult[]> {
  const pagesPerMergeStep = options.pagesPerMergeStep ?? DEFAULT_PAGES_PER_MERGE_STEP;
  const pauseBetweenMergeStepsMs = options.pauseBetweenMergeStepsMs ?? DEFAULT_PAUSE_BETWEEN_MERGE_STEPS_MS;
  const results: FtsTableReclaimResult[] = [];

  for (const table of RECLAIMABLE_FTS_TABLES) {
    if (!ftsTableExists(db, table)) continue;
    const mergeStep = db.prepare(`INSERT INTO ${table}(${table}, rank) VALUES('merge', ?)`);
    let mergeSteps = 0;
    while (true) {
      const changesBefore = totalChanges(db);
      mergeStep.run(mergeSteps === 0 ? -pagesPerMergeStep : pagesPerMergeStep);
      mergeSteps += 1;
      if (totalChanges(db) - changesBefore < 2) break;
      await pauseWithoutHoldingTheProcess(pauseBetweenMergeStepsMs);
    }
    results.push({ table, mergeSteps });
  }

  logger.info('SYSTEM', 'FTS bloat reclaim finished', { tables: results });
  return results;
}

export function scheduleOneTimeFtsBloatReclaim(
  db: Database,
  options: FtsBloatReclaimOptions = {}
): ReturnType<typeof setTimeout> | null {
  const dataDir = options.dataDir ?? DATA_DIR;
  const markerPath = path.join(dataDir, RECLAIM_MARKER_FILENAME);
  if (existsSync(markerPath)) return null;

  const timer = setTimeout(() => {
    if (existsSync(markerPath)) return;
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(markerPath, JSON.stringify({ startedAt: new Date().toISOString() }));
    } catch (error) {
      logger.warn('SYSTEM', 'Skipping FTS bloat reclaim: could not write its marker', { markerPath }, error instanceof Error ? error : new Error(String(error)));
      return;
    }
    reclaimFtsBloatInBoundedSteps(db, options).catch(error => {
      logger.warn('SYSTEM', 'FTS bloat reclaim stopped before finishing', {}, error instanceof Error ? error : new Error(String(error)));
    });
  }, options.startDelayMs ?? DEFAULT_START_DELAY_MS);
  timer.unref?.();
  return timer;
}
