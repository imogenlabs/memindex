import { rmSync } from 'fs';
import { homedir } from 'os';
import { join, resolve, sep } from 'path';
import { paths } from './paths.js';

/**
 * The only way MemIndex removes a folder tree (AMEM-43).
 *
 * On 15 Oct 2026 a recursive delete reached a real ~/.memindex and took a user's
 * whole memory with it. A recursive delete is now refused unless the target sits
 * strictly inside the folder the caller names, and it is never the home folder,
 * the filesystem root, a memory data folder, or a folder that holds one of those.
 * A caller that trips this gets an error naming both paths instead of a wipe.
 */
export class RefusedRemoveError extends Error {}

function protectedPaths(): string[] {
  const home = homedir();
  const list = [sep, home, join(home, '.memindex'), join(home, '.claude-mem'), join(home, '.agent-mem')];
  try { list.push(paths.dataDir()); } catch { /* unresolvable data dir: the fixed list still holds */ }
  for (const name of ['MEMINDEX_DATA_DIR', 'AGENT_MEM_DATA_DIR', 'CLAUDE_MEM_DATA_DIR']) {
    const value = process.env[name];
    if (value) list.push(value);
  }
  return list.map(path => resolve(path));
}

const inside = (path: string, root: string): boolean =>
  path.startsWith(root.endsWith(sep) ? root : root + sep);

export function assertRemovable(target: string, within: string): string {
  const path = resolve(target);
  const root = resolve(within);
  if (!inside(path, root)) {
    throw new RefusedRemoveError(`Refused to remove ${path}: it is not inside ${root}.`);
  }
  for (const guarded of protectedPaths()) {
    if (path === guarded || inside(guarded, path)) {
      throw new RefusedRemoveError(`Refused to remove ${path}: it is or holds ${guarded}.`);
    }
  }
  return path;
}

/** rm -r of `target`, allowed only strictly inside `within` and never on a protected folder. */
export function removeTree(target: string, within: string): void {
  rmSync(assertRemovable(target, within), { recursive: true, force: true });
}
