/**
 * Where Endless Mode keeps its session records ("bottles").
 *
 * One markdown file per Claude Code session, `<data dir>/bottles/<session>.md`,
 * rendered whole by the worker after a compaction. `/clear` moves the file to
 * `bottles/archive/<time>-<session>.md`: the user asked to start over, so the
 * record no longer belongs to a live session, but nothing is deleted.
 */
import { existsSync, mkdirSync, renameSync } from 'fs';
import { join, resolve, sep } from 'path';
import { paths } from './paths.js';

// Claude Code session ids are UUIDs. The file name is built from the id, so
// anything that could leave the folder (a separator, `..`) is refused.
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isSafeBottleSessionId(sessionId: unknown): sessionId is string {
  return typeof sessionId === 'string' && SAFE_SESSION_ID.test(sessionId) && !sessionId.includes('..');
}

export function bottlesDir(dataDir: string = paths.dataDir()): string {
  return join(dataDir, 'bottles');
}

export function bottlePathFor(sessionId: string, dataDir?: string): string {
  if (!isSafeBottleSessionId(sessionId)) throw new Error('Unsafe session id for a bottle file');
  return join(bottlesDir(dataDir), `${sessionId}.md`);
}

/** True for a path inside the bottles folder (archive included). */
export function isInsideBottlesDir(filePath: string, dataDir?: string): boolean {
  const root = resolve(bottlesDir(dataDir));
  return resolve(filePath).startsWith(root + sep);
}

/**
 * Move the session's bottle into the archive. Returns the archived path, or
 * null when the session has no bottle. A rename, so it is instant and loses
 * nothing.
 */
export function archiveBottle(sessionId: string, options: { dataDir?: string; nowMs?: number } = {}): string | null {
  if (!isSafeBottleSessionId(sessionId)) return null;
  const source = bottlePathFor(sessionId, options.dataDir);
  if (!existsSync(source)) return null;
  const archiveDir = join(bottlesDir(options.dataDir), 'archive');
  mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
  const stamp = new Date(options.nowMs ?? Date.now()).toISOString().replace(/[:.]/g, '-');
  const target = join(archiveDir, `${stamp}-${sessionId}.md`);
  renameSync(source, target);
  return target;
}
