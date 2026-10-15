import { lstatSync, readFileSync, realpathSync, rmSync } from 'fs';
import { rm } from 'fs/promises';
import { homedir } from 'os';
import { basename, dirname, join, resolve, sep } from 'path';
import { expandHome } from './expand-home.js';
import { paths } from './paths.js';

/**
 * The only way MemIndex removes a folder tree (AMEM-43).
 *
 * On 15 Oct 2026 a recursive delete reached a real ~/.memindex and took a user's
 * whole memory with it. A recursive delete is now refused unless the target sits
 * strictly inside the folder the caller names, and it is never the home folder,
 * the filesystem root, a memory data folder, or a folder that holds one of those.
 * Every check runs on the spelled path AND the physical one, so a symlinked
 * ancestor cannot make a protected folder look like somewhere harmless.
 */
export class RefusedRemoveError extends Error {}

// The physical location of a path. A symlink at the end stays a link (rm removes
// the link, not what it points at); every ancestor is resolved. A path that does
// not exist yet resolves through its nearest existing ancestor.
function physical(path: string): string {
  const absolute = resolve(path);
  try {
    if (lstatSync(absolute).isSymbolicLink()) return join(physical(dirname(absolute)), basename(absolute));
    return realpathSync(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(physical(parent), basename(absolute));
  }
}

// A containment folder is compared by what it IS: a symlinked folder resolves fully.
function physicalFolder(path: string): string {
  try { return realpathSync(resolve(path)); } catch { return physical(path); }
}

const DATA_DIR_KEYS = ['MEMINDEX_DATA_DIR', 'AGENT_MEM_DATA_DIR', 'CLAUDE_MEM_DATA_DIR'];

// Every data folder a settings file names, flat or nested under `env`, under any
// prefix. More than resolveDataDir() would pick is fine: this list only protects.
function settingsDataDirs(home: string): string[] {
  const found: string[] = [];
  for (const folder of ['.memindex', '.claude-mem', '.agent-mem']) {
    try {
      const raw = JSON.parse(readFileSync(join(home, folder, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
      for (const doc of [raw, raw?.env]) {
        if (!doc || typeof doc !== 'object') continue;
        for (const key of DATA_DIR_KEYS) if (typeof doc[key] === 'string' && doc[key]) found.push(doc[key]);
      }
    } catch { /* no or unreadable settings: nothing more to protect from it */ }
  }
  return found;
}

function protectedPaths(): string[] {
  const home = homedir();
  const list = [sep, home, join(home, '.memindex'), join(home, '.claude-mem'), join(home, '.agent-mem')];
  try { list.push(paths.dataDir()); } catch { /* unresolvable data dir: the fixed list still holds */ }
  for (const name of DATA_DIR_KEYS) {
    const value = process.env[name];
    if (value) list.push(value);
  }
  list.push(...settingsDataDirs(home).map(value => expandHome(value)));
  // A protected folder that is itself a symlink is protected under its link name AND
  // as the folder it really is.
  return [...new Set(list.flatMap(path => [resolve(path), physical(path), physicalFolder(path)]))];
}

const inside = (path: string, root: string): boolean =>
  path.startsWith(root.endsWith(sep) ? root : root + sep);

export function assertRemovable(target: string, within: string): string {
  const spelled = resolve(target);
  const real = physical(target);
  if (!inside(spelled, resolve(within)) || !inside(real, physicalFolder(within))) {
    throw new RefusedRemoveError(`Refused to remove ${spelled}: it is not inside ${resolve(within)}.`);
  }
  for (const guarded of protectedPaths()) {
    for (const path of [spelled, real]) {
      if (path === guarded || inside(guarded, path)) {
        throw new RefusedRemoveError(`Refused to remove ${spelled}: it is or holds ${guarded}.`);
      }
    }
  }
  return spelled;
}

/** rm -r of `target`, allowed only strictly inside `within` and never on a protected folder. */
export function removeTree(target: string, within: string): void {
  rmSync(assertRemovable(target, within), { recursive: true, force: true });
}

/** removeTree without blocking the event loop, for trees that may take minutes to delete. */
export async function removeTreeAsync(target: string, within: string): Promise<void> {
  await rm(assertRemovable(target, within), { recursive: true, force: true });
}
