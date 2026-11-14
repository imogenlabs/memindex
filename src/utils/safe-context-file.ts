import { closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { randomBytes } from 'crypto';
import path from 'path';

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return !(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative));
}

// A link that stays inside the workspace (AGENTS.md -> CLAUDE.md) is fine; one that leaves it is refused.
function refuseEscapingSymlink(target: string, physicalRoot: string | null): void {
  try {
    if (!lstatSync(target).isSymbolicLink()) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  let resolved: string;
  try {
    resolved = realpathSync(target);
  } catch {
    throw new Error(`Refusing dangling symlink in context path: ${target}`);
  }
  if (!physicalRoot || !isInside(physicalRoot, resolved)) {
    throw new Error(`Refusing symlink that leaves the workspace in context path: ${target}`);
  }
}

export function prepareContextDirectory(filePath: string, rootDirectory = path.dirname(filePath)): void {
  const root = path.resolve(rootDirectory);
  const parent = path.dirname(path.resolve(filePath));
  if (!isInside(root, parent)) throw new Error(`Context path is outside its workspace: ${filePath}`);
  refuseEscapingSymlink(root, null);
  mkdirSync(root, { recursive: true });
  const physicalRoot = realpathSync(root);
  let current = root;
  for (const component of path.relative(root, parent).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    refuseEscapingSymlink(current, physicalRoot);
    mkdirSync(current, { recursive: true });
  }
  refuseEscapingSymlink(filePath, physicalRoot);
  if (!isInside(physicalRoot, realpathSync(parent))) {
    throw new Error(`Context directory is outside its workspace: ${parent}`);
  }
}

export function writeContextFileSafely(filePath: string, content: string, rootDirectory = path.dirname(filePath)): void {
  prepareContextDirectory(filePath, rootDirectory);
  // Write through an in-workspace link to its target, so the user's link survives.
  let destination = filePath;
  // New files follow the user's umask, as a plain write would; existing files keep their mode.
  let mode = 0o666 & ~process.umask();
  try {
    destination = realpathSync(filePath);
    mode = statSync(destination).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const tempFile = `${destination}.${randomBytes(12).toString('hex')}.tmp`;
  const fd = openSync(tempFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    try {
      writeFileSync(fd, content, 'utf8');
      fchmodSync(fd, mode);
    } finally { closeSync(fd); }
    prepareContextDirectory(filePath, rootDirectory);
    renameSync(tempFile, destination);
  } finally {
    try { unlinkSync(tempFile); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
