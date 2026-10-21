const {
  chmodSync,
  copyFileSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
} = require('fs');
const path = require('path');
const { removeTree } = require('./safe-remove.cjs');

const PERMISSION_MASK = 0o7777;

function globToRegExpSource(pattern) {
  let source = '';
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*';
        index++;
      } else {
        source += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      source += '[^/]';
      continue;
    }
    source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return source;
}

function compileExcludes(patterns) {
  return patterns
    .filter(Boolean)
    .map(pattern => {
      let body = pattern;
      const dirOnly = body.endsWith('/');
      if (dirOnly) body = body.slice(0, -1);
      const anchored = body.startsWith('/');
      if (anchored) body = body.slice(1);
      const source = globToRegExpSource(body);
      return { dirOnly, matcher: new RegExp(anchored ? `^${source}$` : `(^|/)${source}$`) };
    });
}

function isExcluded(rules, relativePath, isDirectory) {
  return rules.some(rule => (!rule.dirOnly || isDirectory) && rule.matcher.test(relativePath));
}

function joinRelative(base, name) {
  return base ? `${base}/${name}` : name;
}

function sameModifiedTime(destStat, sourceStat) {
  return Math.floor(destStat.mtimeMs / 1000) === Math.floor(sourceStat.mtimeMs / 1000);
}

function samePermissions(destStat, sourceStat) {
  return (destStat.mode & PERMISSION_MASK) === (sourceStat.mode & PERMISSION_MASK);
}

function syncMetadata(destPath, destStat, sourceStat, stats) {
  const isLink = destStat.isSymbolicLink();
  let changed = false;

  if (!isLink && !samePermissions(destStat, sourceStat)) {
    chmodSync(destPath, sourceStat.mode & PERMISSION_MASK);
    changed = true;
  }

  if (!sameModifiedTime(destStat, sourceStat)) {
    if (isLink) {
      lutimesSync(destPath, sourceStat.atime, sourceStat.mtime);
    } else {
      utimesSync(destPath, sourceStat.atime, sourceStat.mtime);
    }
    changed = true;
  }

  if (changed) stats.metadata++;
  return changed;
}

function copyFile(sourcePath, destPath, sourceStat, stats) {
  const destStat = lstatSync(destPath, { throwIfNoEntry: false });

  if (
    destStat &&
    destStat.isFile() &&
    destStat.size === sourceStat.size &&
    sameModifiedTime(destStat, sourceStat)
  ) {
    syncMetadata(destPath, destStat, sourceStat, stats);
    return;
  }

  if (destStat && !destStat.isFile()) {
    removeTree(destPath, path.dirname(destPath));
  }

  copyFileSync(sourcePath, destPath);
  chmodSync(destPath, sourceStat.mode & PERMISSION_MASK);
  utimesSync(destPath, sourceStat.atime, sourceStat.mtime);
  stats.copied++;
}

function copySymlink(sourcePath, destPath, sourceStat, stats) {
  const target = readlinkSync(sourcePath);
  const destStat = lstatSync(destPath, { throwIfNoEntry: false });

  if (destStat && destStat.isSymbolicLink() && readlinkSync(destPath) === target) {
    syncMetadata(destPath, destStat, sourceStat, stats);
    return;
  }

  if (destStat) {
    removeTree(destPath, path.dirname(destPath));
  }

  symlinkSync(target, destPath);
  lutimesSync(destPath, sourceStat.atime, sourceStat.mtime);
  stats.copied++;
}

function mirrorInto(sourceDir, destDir, relativeBase, rules, stats) {
  mkdirSync(destDir, { recursive: true });

  const sourceEntries = readdirSync(sourceDir, { withFileTypes: true }).filter(
    entry => !isExcluded(rules, joinRelative(relativeBase, entry.name), entry.isDirectory())
  );
  const sourceNames = new Set(sourceEntries.map(entry => entry.name));

  for (const entry of readdirSync(destDir, { withFileTypes: true })) {
    if (sourceNames.has(entry.name)) continue;
    if (isExcluded(rules, joinRelative(relativeBase, entry.name), entry.isDirectory())) continue;
    removeTree(path.join(destDir, entry.name), destDir);
    stats.deleted++;
  }

  for (const entry of sourceEntries) {
    const sourcePath = path.join(sourceDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isSymbolicLink()) {
      copySymlink(sourcePath, destPath, lstatSync(sourcePath), stats);
      continue;
    }

    if (entry.isDirectory()) {
      const destStat = lstatSync(destPath, { throwIfNoEntry: false });
      if (destStat && !destStat.isDirectory()) {
        removeTree(destPath, path.dirname(destPath));
      }
      mirrorInto(sourcePath, destPath, joinRelative(relativeBase, entry.name), rules, stats);
      continue;
    }

    copyFile(sourcePath, destPath, lstatSync(sourcePath), stats);
  }

  syncMetadata(destDir, lstatSync(destDir), lstatSync(sourceDir), stats);

  return stats;
}

function canonicalizePath(dir) {
  let current = path.resolve(dir);
  const missingSegments = [];
  for (;;) {
    try {
      return path.join(realpathSync(current), ...missingSegments);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...missingSegments);
      missingSegments.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isPathInside(parent, child) {
  const relation = path.relative(parent, child);
  return relation !== '' && relation !== '..' && !relation.startsWith(`..${path.sep}`) && !path.isAbsolute(relation);
}

function assertDisjointRoots(sourceDir, destDir) {
  const fold = process.platform === 'linux' ? (p) => p : (p) => p.toLowerCase();
  const source = fold(canonicalizePath(sourceDir));
  const dest = fold(canonicalizePath(destDir));
  if (source === dest) {
    throw new Error(`mirrorDirectory: source and destination are the same directory: ${sourceDir}`);
  }
  if (isPathInside(dest, source)) {
    throw new Error(`mirrorDirectory: source ${sourceDir} is inside destination ${destDir}`);
  }
  if (isPathInside(source, dest)) {
    throw new Error(`mirrorDirectory: destination ${destDir} is inside source ${sourceDir}`);
  }
}

function mirrorDirectory(sourceDir, destDir, options = {}) {
  assertDisjointRoots(sourceDir, destDir);
  const rules = compileExcludes(options.exclude || []);
  return mirrorInto(sourceDir, destDir, '', rules, { copied: 0, metadata: 0, deleted: 0 });
}

module.exports = { mirrorDirectory, compileExcludes, isExcluded };
