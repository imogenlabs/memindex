import { existsSync, mkdirSync, renameSync } from 'fs';
import { join, resolve, sep } from 'path';
import { paths } from './paths.js';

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

export function isInsideBottlesDir(filePath: string, dataDir?: string): boolean {
  const root = resolve(bottlesDir(dataDir));
  return resolve(filePath).startsWith(root + sep);
}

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
