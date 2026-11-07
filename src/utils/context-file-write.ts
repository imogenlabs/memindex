import { randomBytes } from 'crypto';
import { closeSync, constants, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import path from 'path';
import { logger } from './logger.js';

export type ContextFileSkip = 'not-a-plain-file' | 'outside-root';

function isInside(child: string, root: string): boolean {
  const relative = path.relative(root, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function readPlainFileOrSkip(target: string): { content: string } | { skip: ContextFileSkip } {
  let stat;
  try {
    stat = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { content: '' };
    throw error;
  }
  if (!stat.isFile()) return { skip: 'not-a-plain-file' };
  return { content: readFileSync(target, 'utf-8') };
}

export function writeContextFile(
  folderPath: string,
  filename: string,
  render: (existing: string) => string,
  root?: string,
): ContextFileSkip | null {
  if (root !== undefined && !isInside(realpathSync(folderPath), realpathSync(root))) {
    logger.warn('FOLDER_INDEX', 'Skipped a context file in a folder that leads outside the project', { folderPath });
    return 'outside-root';
  }
  const target = path.join(folderPath, filename);
  const existing = readPlainFileOrSkip(target);
  if ('skip' in existing) {
    logger.warn('FOLDER_INDEX', 'Skipped a context file that is a link or not a plain file', { target });
    return existing.skip;
  }
  const temporary = path.join(folderPath, `.${filename}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644);
  try {
    writeFileSync(fd, render(existing.content));
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temporary, target);
  } catch (error) {
    try { unlinkSync(temporary); } catch { }
    throw error;
  }
  return null;
}
