import { readdir, stat, unlink } from 'fs/promises';
import { join } from 'path';
import { logger } from '../../utils/logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_LOG_NAME = /^memindex-(\d{4}-\d{2}-\d{2})\.log$/;

export interface LogPruneResult {
  removed: string[];
  bytes: number;
}

export async function pruneOldLogs(
  logsDir: string,
  retentionDays: number,
  nowEpoch: number = Date.now(),
  removeFile: (path: string) => Promise<void> = unlink,
): Promise<LogPruneResult> {
  const result: LogPruneResult = { removed: [], bytes: 0 };
  if (!Number.isSafeInteger(retentionDays) || retentionDays <= 0) return result;

  let names: string[];
  try {
    names = await readdir(logsDir);
  } catch {
    return result;
  }

  const now = new Date(nowEpoch);
  const todayEpoch = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const windowMs = retentionDays * DAY_MS;
  for (const name of names) {
    const match = DAILY_LOG_NAME.exec(name);
    if (!match) continue;
    const fileDayEpoch = Date.parse(`${match[1]}T00:00:00Z`);
    if (!Number.isFinite(fileDayEpoch) || new Date(fileDayEpoch).toISOString().slice(0, 10) !== match[1]) continue;
    if (todayEpoch - fileDayEpoch <= windowMs) continue;
    const path = join(logsDir, name);
    try {
      const fileStat = await stat(path);
      if (!fileStat.isFile() || nowEpoch - fileStat.mtimeMs <= windowMs) continue;
      await removeFile(path);
      result.removed.push(name);
      result.bytes += fileStat.size;
    } catch (error) {
      logger.debug('SYSTEM', 'Log retention skipped a file', { file: name },
        error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (result.removed.length > 0) {
    logger.info('SYSTEM', 'Pruned daily log files past retention', {
      files: result.removed.length, bytes: result.bytes, retentionDays,
    });
  }
  return result;
}
