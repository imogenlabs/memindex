'use strict';
// The CommonJS twin of src/shared/safe-remove.ts for scripts node runs directly
// (AMEM-43). Same rules; tests/shared/safe-remove.test.ts checks both refuse the
// same paths. A recursive delete is allowed only strictly inside the folder the
// caller names, and never on home, root, a memory data folder or a folder holding
// one, judged on the spelled path and on the physical one.
const { lstatSync, realpathSync, rmSync } = require('fs');
const { rm } = require('fs/promises');
const os = require('os');
const path = require('path');

class RefusedRemoveError extends Error {}

function physical(target) {
  const absolute = path.resolve(target);
  try {
    if (lstatSync(absolute).isSymbolicLink()) return path.join(physical(path.dirname(absolute)), path.basename(absolute));
    return realpathSync(absolute);
  } catch {
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(physical(parent), path.basename(absolute));
  }
}

function physicalFolder(folder) {
  try { return realpathSync(path.resolve(folder)); } catch { return physical(folder); }
}

const DATA_DIR_KEYS = ['MEMINDEX_DATA_DIR', 'AGENT_MEM_DATA_DIR', 'CLAUDE_MEM_DATA_DIR'];

// Every data folder a settings file names, flat or nested under `env`, under any
// prefix. More than resolveDataDir() would pick is fine: this list only protects.
function settingsDataDirs(home) {
  const found = [];
  for (const folder of ['.memindex', '.claude-mem', '.agent-mem']) {
    try {
      const raw = JSON.parse(require('fs').readFileSync(path.join(home, folder, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
      for (const doc of [raw, raw && raw.env]) {
        if (!doc || typeof doc !== 'object') continue;
        for (const key of DATA_DIR_KEYS) if (typeof doc[key] === 'string' && doc[key]) found.push(doc[key]);
      }
    } catch { /* no or unreadable settings: nothing more to protect from it */ }
  }
  return found;
}

const expandHome = (value, home) => (value === '~' ? home : value.startsWith('~/') ? path.join(home, value.slice(2)) : value);

function protectedPaths(extra) {
  const home = os.homedir();
  const list = [path.sep, home, path.join(home, '.memindex'), path.join(home, '.claude-mem'), path.join(home, '.agent-mem'), ...extra];
  for (const name of DATA_DIR_KEYS) {
    if (process.env[name]) list.push(process.env[name]);
  }
  list.push(...settingsDataDirs(home).map(value => expandHome(value, home)));
  // A protected folder that is itself a symlink is protected under its link name AND
  // as the folder it really is.
  return [...new Set(list.flatMap(entry => [path.resolve(entry), physical(entry), physicalFolder(entry)]))];
}

const inside = (candidate, root) => candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

function assertRemovable(target, within, extraProtected = []) {
  const spelled = path.resolve(target);
  const real = physical(target);
  if (!inside(spelled, path.resolve(within)) || !inside(real, physicalFolder(within))) {
    throw new RefusedRemoveError(`Refused to remove ${spelled}: it is not inside ${path.resolve(within)}.`);
  }
  for (const guarded of protectedPaths(extraProtected)) {
    for (const candidate of [spelled, real]) {
      if (candidate === guarded || inside(guarded, candidate)) {
        throw new RefusedRemoveError(`Refused to remove ${spelled}: it is or holds ${guarded}.`);
      }
    }
  }
  return spelled;
}

function removeTree(target, within) {
  rmSync(assertRemovable(target, within), { recursive: true, force: true });
}

async function removeTreeAsync(target, within) {
  await rm(assertRemovable(target, within), { recursive: true, force: true });
}

module.exports = { RefusedRemoveError, assertRemovable, removeTree, removeTreeAsync, settingsDataDirs };
