import { lstatSync, readFileSync, realpathSync, rmSync } from 'fs';
import { rm } from 'fs/promises';
import { homedir } from 'os';
import { basename, dirname, join, resolve, sep } from 'path';
import { expandHome } from './expand-home.js';
import { paths } from './paths.js';

export class RefusedRemoveError extends Error {}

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

function physicalFolder(path: string): string {
  try { return realpathSync(resolve(path)); } catch { return physical(path); }
}

const DATA_DIR_KEYS = ['MEMINDEX_DATA_DIR', 'AGENT_MEM_DATA_DIR', 'CLAUDE_MEM_DATA_DIR'];

function settingsDataDirs(home: string): string[] {
  const found: string[] = [];
  for (const folder of ['.memindex', '.claude-mem', '.agent-mem']) {
    try {
      const raw = JSON.parse(readFileSync(join(home, folder, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
      for (const doc of [raw, raw?.env]) {
        if (!doc || typeof doc !== 'object') continue;
        for (const key of DATA_DIR_KEYS) if (typeof doc[key] === 'string' && doc[key]) found.push(doc[key]);
      }
    } catch { }
  }
  return found;
}

function protectedPaths(): string[] {
  const home = homedir();
  const list = [sep, home, join(home, '.memindex'), join(home, '.claude-mem'), join(home, '.agent-mem')];
  try { list.push(paths.dataDir()); } catch { }
  for (const name of DATA_DIR_KEYS) {
    const value = process.env[name];
    if (value) list.push(value);
  }
  list.push(...settingsDataDirs(home).map(value => expandHome(value)));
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

export function removeTree(target: string, within: string): void {
  rmSync(assertRemovable(target, within), { recursive: true, force: true });
}

export async function removeTreeAsync(target: string, within: string): Promise<void> {
  await rm(assertRemovable(target, within), { recursive: true, force: true });
}
