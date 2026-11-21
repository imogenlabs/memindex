import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { findMissingPluginDependencies } from './plugin-dependency-closure.js';

function candidateWorkerScriptPath(root: string): string {
  const pluginRoot = existsSync(path.join(root, 'plugin', 'scripts'))
    ? path.join(root, 'plugin')
    : root;
  return path.join(pluginRoot, 'scripts', 'worker-service.cjs');
}

export interface WorkerScriptCandidate {
  scriptPath: string;
  version: string | null;
}

export function compareVersionsDescending(a: string, b: string): number {
  const parseBase = (version: string): [number, number, number] => {
    const parts = version.split('-')[0].split('.');
    return [parseInt(parts[0], 10) || 0, parseInt(parts[1], 10) || 0, parseInt(parts[2], 10) || 0];
  };
  const [aMajor, aMinor, aPatch] = parseBase(a);
  const [bMajor, bMinor, bPatch] = parseBase(b);
  if (bMajor !== aMajor) return bMajor - aMajor;
  if (bMinor !== aMinor) return bMinor - aMinor;
  if (bPatch !== aPatch) return bPatch - aPatch;
  const aIsPrerelease = a.includes('-') ? 1 : 0;
  const bIsPrerelease = b.includes('-') ? 1 : 0;
  if (aIsPrerelease !== bIsPrerelease) return aIsPrerelease - bIsPrerelease;
  return a < b ? 1 : a > b ? -1 : 0;
}

export function cacheWorkerScriptCandidates(
  cacheRoot: string = defaultWorkerScriptSearchRoots().cacheRoot
): WorkerScriptCandidate[] {
  try {
    return readdirSync(cacheRoot)
      .filter(name => /^\d/.test(name))
      .map(name => path.join(cacheRoot, name))
      .filter(versionDir => {
        try {
          if (!statSync(versionDir).isDirectory()) return false;
        } catch {
          return false;
        }
        return !existsSync(path.join(versionDir, '.orphaned_at'));
      })
      .map(versionDir => ({
        scriptPath: candidateWorkerScriptPath(versionDir),
        version: path.basename(versionDir),
      }));
  } catch {
    return [];
  }
}

function readPackageVersion(packageJsonPath: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

export function sortPluginRootsByVersion(roots: string[]): string[] {
  const versionOf = (root: string): string | null => {
    const directoryRoot = path.basename(root) === 'plugin' ? path.dirname(root) : root;
    const packageVersion = readPackageVersion(path.join(root, 'package.json'))
      ?? readPackageVersion(path.join(directoryRoot, 'package.json'));
    if (packageVersion) return packageVersion;
    const directory = path.basename(directoryRoot);
    return /^\d/.test(directory) ? directory : null;
  };
  return roots.map(root => ({ root, version: versionOf(root) })).sort((a, b) => {
    if (a.version === null && b.version === null) return 0;
    if (a.version === null) return 1;
    if (b.version === null) return -1;
    return compareVersionsDescending(a.version, b.version);
  }).map(candidate => candidate.root);
}

export interface WorkerScriptSearchRoots {
  cacheRoot: string;
  marketplaceRoot: string;
  // Only searched with MEMINDEX_DEV_HOOK_SOURCE=1, and only when nothing is installed: a cloned
  // repository must never get its own worker run just because memindex started inside it.
  cwd: string;
}

function defaultWorkerScriptSearchRoots(): WorkerScriptSearchRoots {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');
  const marketplaceRoot = path.join(configDir, 'plugins', 'marketplaces', 'memindex');
  return {
    cacheRoot: path.join(configDir, 'plugins', 'cache', 'memindex', 'memindex'),
    marketplaceRoot,
    cwd: process.cwd(),
  };
}

export function resolveWorkerScript(
  roots: WorkerScriptSearchRoots = defaultWorkerScriptSearchRoots(),
): WorkerScriptCandidate | null {
  const override = process.env.MEMINDEX_WORKER_SCRIPT_PATH?.trim();
  if (override) {
    if (existsSync(override)) return { scriptPath: override, version: null };
  }

  const installed = selectWorkerScript([
    ...cacheWorkerScriptCandidates(roots.cacheRoot),
    {
      scriptPath: candidateWorkerScriptPath(path.join(roots.marketplaceRoot, 'plugin')),
      version: readPackageVersion(path.join(roots.marketplaceRoot, 'package.json')),
    },
  ]);
  if (installed || process.env.MEMINDEX_DEV_HOOK_SOURCE !== '1') return installed;

  return selectWorkerScript([{
    scriptPath: path.join(roots.cwd, 'plugin', 'scripts', 'worker-service.cjs'),
    version: readPackageVersion(path.join(roots.cwd, 'package.json')),
  }]);
}

export function pluginRootOfWorkerScript(scriptPath: string): string {
  return path.dirname(path.dirname(scriptPath));
}

function comparablePath(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

/** Compare real roots so a symlinked install does not warn about itself. */
export function isWorkerScriptOutsideRoot(scriptPath: string, resolvedRoot: string): boolean {
  if (!scriptPath) return false;
  return comparablePath(pluginRootOfWorkerScript(scriptPath)) !== comparablePath(resolvedRoot);
}

function hasCompleteDependencyClosure(candidate: WorkerScriptCandidate, includeOptional = false): boolean {
  return findMissingPluginDependencies(pluginRootOfWorkerScript(candidate.scriptPath), { includeOptional }).length === 0;
}

export function selectWorkerScript(
  candidates: WorkerScriptCandidate[],
  isComplete: (candidate: WorkerScriptCandidate, includeOptional?: boolean) => boolean = hasCompleteDependencyClosure,
): WorkerScriptCandidate | null {
  const installed = candidates.filter(candidate => existsSync(candidate.scriptPath));
  if (installed.length === 0) return null;

  installed.sort((a, b) => {
    if (a.version === null && b.version === null) return 0;
    if (a.version === null) return 1;
    if (b.version === null) return -1;
    return compareVersionsDescending(a.version, b.version);
  });
  return installed.find(candidate => isComplete(candidate, true))
    ?? installed.find(candidate => isComplete(candidate))
    ?? installed[0];
}

export function resolveWorkerScriptPath(): string | null {
  return resolveWorkerScript()?.scriptPath ?? null;
}

export interface PluginRootResolution {
  root: string;
  version: string | null;
  missingDependencies: string[];
}

export function resolvePluginRoot(
  roots: WorkerScriptSearchRoots = defaultWorkerScriptSearchRoots(),
): PluginRootResolution | null {
  const script = resolveWorkerScript(roots);
  if (!script) return null;
  const root = pluginRootOfWorkerScript(script.scriptPath);
  return { root, version: script.version, missingDependencies: findMissingPluginDependencies(root) };
}
