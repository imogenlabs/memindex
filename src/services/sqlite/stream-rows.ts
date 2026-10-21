import { logger } from '../../utils/logger.js';

interface RowStatement {
  iterate?: (...params: any[]) => Iterable<unknown>;
  all: (...params: any[]) => unknown[];
}

let warnedMissingIterate = false;

export function streamRows(statement: RowStatement, ...params: any[]): Iterable<unknown> {
  if (typeof statement.iterate === 'function') return statement.iterate(...params);
  if (!warnedMissingIterate) {
    warnedMissingIterate = true;
    logger.warn('DB', 'bun:sqlite lacks Statement.iterate(); falling back to .all()', {
      bunVersion: typeof Bun !== 'undefined' ? Bun.version : 'unknown',
      requiredBunVersion: '>=1.1.31',
      impact: 'rows are materialized in memory; upgrade Bun to restore streaming',
    });
  }
  return statement.all(...params);
}

export function pageMatchingRows<T>(
  statement: RowStatement & { finalize: () => void },
  params: any[],
  matches: (row: T) => boolean,
  page: { limit: unknown; offset?: unknown },
): T[] {
  try {
    const limit = Number(page.limit);
    if (!Number.isInteger(limit) || limit < 0) {
      throw new Error('Page limit must be a non-negative integer');
    }
    const offset = Number(page.offset ?? 0);
    if (!Number.isInteger(offset)) {
      throw new Error('Page offset must be an integer');
    }
    const rows: T[] = [];
    if (limit === 0) return rows;
    let toSkip = Math.max(0, offset);
    for (const row of streamRows(statement, ...params) as Iterable<T>) {
      if (!matches(row)) continue;
      if (toSkip > 0) {
        toSkip--;
        continue;
      }
      rows.push(row);
      if (rows.length === limit) break;
    }
    return rows;
  } finally {
    statement.finalize();
  }
}
