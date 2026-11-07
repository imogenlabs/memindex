// Strict semver ordering for deciding whether a hook may replace the running worker.
// Anything that is not a plain MAJOR.MINOR.PATCH[-pre][+build] version gives no answer,
// so a version nobody can read never causes a replacement.
const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NUMERIC = /^\d+$/;

interface ParsedVersion {
  core: [number, number, number];
  pre: string[];
}

function parse(version: string): ParsedVersion | null {
  const match = SEMVER.exec(version.trim());
  if (!match) return null;
  const pre = match[4] === undefined ? [] : match[4].split('.');
  // Semver forbids a leading zero on a numeric pre-release part (1.5.0-01).
  if (pre.some(id => id.length > 1 && id.startsWith('0') && NUMERIC.test(id))) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre,
  };
}

function comparePreRelease(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const aNumeric = NUMERIC.test(a[i]);
    const bNumeric = NUMERIC.test(b[i]);
    if (aNumeric && bNumeric) {
      const diff = Number(a[i]) - Number(b[i]);
      if (diff !== 0) return diff;
    } else if (aNumeric !== bNumeric) {
      return aNumeric ? -1 : 1;
    } else if (a[i] !== b[i]) {
      return a[i] < b[i] ? -1 : 1;
    }
  }
  return a.length - b.length;
}

// Below zero when a is older than b, above zero when newer, zero when equal; null when either cannot be read.
export function compareReleaseVersions(a: string, b: string): number | null {
  const left = parse(a);
  const right = parse(b);
  if (left === null || right === null) return null;
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i];
  }
  return comparePreRelease(left.pre, right.pre);
}

export type WorkerVersionChange = 'upgrade' | 'plugin-older' | 'same' | 'unreadable';

export function workerVersionChange(pluginVersion: string, workerVersion: string): WorkerVersionChange {
  const order = compareReleaseVersions(pluginVersion, workerVersion);
  if (order === null) return 'unreadable';
  if (order > 0) return 'upgrade';
  return order < 0 ? 'plugin-older' : 'same';
}
