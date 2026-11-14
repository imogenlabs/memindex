import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { randomBytes } from 'crypto';
import path from 'path';

function refuseSymlink(target: string): void {
  try {
    if (lstatSync(target).isSymbolicLink()) throw new Error(`Refusing symlink in context path: ${target}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function prepareContextDirectory(filePath: string, rootDirectory = path.dirname(filePath)): void {
  const root = path.resolve(rootDirectory);
  const parent = path.dirname(path.resolve(filePath));
  const relative = path.relative(root, parent);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error(`Context path is outside its workspace: ${filePath}`);
  }
  refuseSymlink(root);
  mkdirSync(root, { recursive: true });
  let current = root;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    refuseSymlink(current);
    mkdirSync(current, { recursive: true });
  }
  refuseSymlink(filePath);
  const physical = path.relative(realpathSync(root), realpathSync(parent));
  if (physical === '..' || physical.startsWith('..' + path.sep) || path.isAbsolute(physical)) {
    throw new Error(`Context directory is outside its workspace: ${parent}`);
  }
}

export function writeContextFileSafely(filePath: string, content: string, rootDirectory = path.dirname(filePath)): void {
  prepareContextDirectory(filePath, rootDirectory);
  const tempFile = `${filePath}.${randomBytes(12).toString('hex')}.tmp`;
  const fd = openSync(tempFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    try { writeFileSync(fd, content, 'utf8'); } finally { closeSync(fd); }
    prepareContextDirectory(filePath, rootDirectory);
    renameSync(tempFile, filePath);
  } finally {
    try { unlinkSync(tempFile); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
