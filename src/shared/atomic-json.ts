import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'fs';
import { randomBytes } from 'crypto';
import { basename, dirname, join, resolve } from 'path';
import { emitDiagnostic } from './hook-io.js';

export const IS_WINDOWS_PLATFORM = process.platform === 'win32';

export const WINDOWS_RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const WINDOWS_RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 320];

export function renameWithWindowsRetry(
  from: string,
  to: string,
  rename: (from: string, to: string) => void = renameSync,
  onWindows = IS_WINDOWS_PLATFORM,
): void {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      if (!onWindows || attempt >= WINDOWS_RENAME_RETRY_DELAYS_MS.length
        || !WINDOWS_RENAME_RETRY_CODES.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]);
    }
  }
}

export function stripUtf8Bom(raw: string): string {
  return raw.replace(/^\uFEFF/, '');
}

export function parseJsonWithBom<T = unknown>(raw: string): T {
  return JSON.parse(stripUtf8Bom(raw)) as T;
}

export function readJsonFileWithBom<T = unknown>(filepath: string): T {
  return parseJsonWithBom<T>(readFileSync(filepath, 'utf-8'));
}

export function ensureDirectoryExists(directoryPath: string): void {
  if (!existsSync(directoryPath)) {
    mkdirSync(directoryPath, { recursive: true });
  }
}

function physicalPathOf(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const parent = dirname(filePath);
    if (parent === filePath) return filePath;
    return join(physicalPathOf(parent), basename(filePath));
  }
}

/**
 * Where an atomic write to `filePath` must land so a symlink at that path
 * stays a symlink: the final target of the link chain, also when that target
 * doesn't exist yet. Renaming a temp file over the link itself would replace
 * it with a regular file and orphan the file it pointed to.
 *
 * A loop throws ELOOP, and any resolution failure other than a missing target
 * is thrown: those must never turn a link into a regular file.
 */
export function resolveSymlinkWriteTarget(filePath: string): string {
  let resolved = filePath;
  const followed = new Set<string>();
  try {
    while (lstatSync(resolved).isSymbolicLink()) {
      const absolute = resolve(resolved);
      if (followed.has(absolute)) {
        throw Object.assign(new Error(`Symlink loop at ${resolved}`), { code: 'ELOOP' });
      }
      followed.add(absolute);
      try {
        return realpathSync(resolved);
      } catch (realpathErr) {
        // A missing final target can be created. Loops, permission errors and
        // other resolution failures must never turn a link into a regular file.
        if ((realpathErr as NodeJS.ErrnoException).code !== 'ENOENT') throw realpathErr;
        const realpathError = realpathErr instanceof Error ? realpathErr : new Error(String(realpathErr));
        emitDiagnostic(`memindex: realpathSync failed for ${resolved}, resolving symlink manually: ${realpathError.message}\n`);
        const linkTarget = readlinkSync(resolved);
        resolved = resolve(physicalPathOf(dirname(resolve(resolved))), linkTarget);
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }
  return resolved;
}

export interface AtomicJsonWriteOptions {
  mode?: number;
}

export function writeJsonFileAtomic(
  filepath: string,
  data: any,
  options: AtomicJsonWriteOptions = {}
): void {
  writeFileAtomic(filepath, JSON.stringify(data, null, 2) + '\n', options);
}

export function writeFileAtomic(
  filepath: string,
  text: string,
  options: AtomicJsonWriteOptions = {}
): void {
  const resolved = resolveSymlinkWriteTarget(filepath);

  ensureDirectoryExists(dirname(resolved));

  const dir = dirname(resolved);
  const base = basename(resolved);
  const tmpPath = join(dir, `.${base}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  const payload = Buffer.from(text, 'utf-8');

  let mode = options.mode;
  if (mode === undefined) {
    try {
      mode = statSync(resolved).mode & 0o777;
    } catch {
    }
  }

  let fd: number | undefined;
  try {
    fd = mode !== undefined ? openSync(tmpPath, 'wx', mode) : openSync(tmpPath, 'wx');

    let written = 0;
    while (written < payload.length) {
      const n = writeSync(fd, payload, written, payload.length - written);
      if (n === 0) {
        throw new Error(`writeSync stalled at ${written}/${payload.length} bytes`);
      }
      written += n;
    }

    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameWithWindowsRetry(tmpPath, resolved);

    if (!IS_WINDOWS_PLATFORM) {
      let dirFd: number | undefined;
      try {
        dirFd = openSync(dir, 'r');
        fsyncSync(dirFd);
      } catch (dirSyncErr) {
        const dirSyncError = dirSyncErr instanceof Error ? dirSyncErr : new Error(String(dirSyncErr));
        emitDiagnostic(`memindex: directory fsync failed for ${dir}: ${dirSyncError.message}\n`);
      } finally {
        if (dirFd !== undefined) {
          try { closeSync(dirFd); } catch { }
        }
      }
    }
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { }
    }
    try { unlinkSync(tmpPath); } catch { }
    throw err;
  }
}
