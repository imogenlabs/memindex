import path from 'path';
import { existsSync, lstatSync, readlinkSync } from 'fs';
import { logger } from '../utils/logger.js';

export function resolveWindowsExecutableLink(
  candidate: string,
  stat: (candidate: string) => { isSymbolicLink(): boolean } = lstatSync,
  readLink: (candidate: string) => string = readlinkSync,
  targetExists: (candidate: string) => boolean = existsSync,
): string {
  try {
    if (!stat(candidate).isSymbolicLink()) return candidate;
    // WinGet links can fail both spawn and realpath; read the link itself.
    const linkTarget = readLink(candidate);
    const plainTarget = /^\\\\\?\\UNC\\/i.test(linkTarget)
      ? `\\\\${linkTarget.slice(8)}`
      : linkTarget.startsWith('\\\\?\\') ? linkTarget.slice(4) : linkTarget;
    const target = path.win32.resolve(path.win32.dirname(candidate), plainTarget);
    return targetExists(target) ? target : candidate;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('WORKER', 'Failed to resolve executable link; using original path', { candidate }, err);
    return candidate;
  }
}
