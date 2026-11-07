import { statSync } from 'fs';
import path from 'path';

const NETWORK_OR_DEVICE_PREFIX = /^(?:[\\/]{2}|\\\?\?\\)/;

export function localCheckoutPathProblem(cwd: string, platform: NodeJS.Platform = process.platform): string | null {
  if (cwd.includes('\0')) return 'cwd must not contain a NUL character';
  if (NETWORK_OR_DEVICE_PREFIX.test(cwd)) return 'cwd must be a local folder, not a network share or device path';
  const absolute = platform === 'win32' ? path.win32.isAbsolute(cwd) && /^[A-Za-z]:[\\/]/.test(cwd) : path.posix.isAbsolute(cwd);
  if (!absolute) return 'cwd must be an absolute path';
  try {
    if (!statSync(cwd).isDirectory()) return 'cwd must be a folder that exists';
  } catch {
    return 'cwd must be a folder that exists';
  }
  return null;
}
