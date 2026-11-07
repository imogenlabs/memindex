import { randomBytes } from 'crypto';
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import path from 'path';
import { logger } from './logger.js';

export type ContextFileSkip = 'not-a-plain-file' | 'outside-root';

function isInside(child: string, root: string): boolean {
  const relative = path.relative(root, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function readPlainFileOrSkip(target: string): { content: string; mode: number | null } | { skip: ContextFileSkip } {
  let fd: number | undefined;
  try {
    const checked = lstatSync(target);
    if (!checked.isFile()) return { skip: 'not-a-plain-file' };
    fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== checked.dev || opened.ino !== checked.ino) return { skip: 'not-a-plain-file' };
    return { content: readFileSync(fd, 'utf-8'), mode: opened.mode & 0o777 };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { content: '', mode: null };
    if (code === 'ELOOP') return { skip: 'not-a-plain-file' };
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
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
  const linked = root === undefined ? null : linkedContextFileInsideRoot(target, filename, root);
  if (linked !== null) return writeContextFile(path.dirname(linked), path.basename(linked), render);
  const existing = readPlainFileOrSkip(target);
  if ('skip' in existing) {
    logger.warn('FOLDER_INDEX', 'Skipped a context file that is a link or not a plain file', { target });
    return existing.skip;
  }
  const temporary = path.join(folderPath, `.${filename}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), existing.mode ?? 0o644);
  try {
    try {
      if (existing.mode !== null && process.platform !== 'win32') fchmodSync(fd, existing.mode);
      writeFileSync(fd, render(existing.content));
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, target);
  } catch (error) {
    try { unlinkSync(temporary); } catch { }
    throw error;
  }
  return null;
}

const CONTEXT_FILE_NAMES = new Set(['claude.md', 'agents.md']);

function linkedContextFileInsideRoot(target: string, filename: string, root: string): string | null {
  try {
    if (!lstatSync(target).isSymbolicLink()) return null;
    const resolved = realpathSync(target);
    const realRoot = realpathSync(root);
    const name = path.basename(resolved).toLowerCase();
    const inGitFolder = path.relative(realRoot, resolved).split(path.sep).includes('.git');
    const contextFile = CONTEXT_FILE_NAMES.has(name) || name === filename.toLowerCase();
    return contextFile && !inGitFolder && isInside(resolved, realRoot) && lstatSync(resolved).isFile() ? resolved : null;
  } catch {
    return null;
  }
}
