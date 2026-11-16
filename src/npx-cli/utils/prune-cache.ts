import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'fs';
import { basename, isAbsolute, join, relative, sep } from 'path';
import { installedPluginsPath, pluginCacheRootDirectory, pluginsDirectory } from './paths.js';
import {
  cacheWorkerScriptCandidates,
  compareVersionsDescending,
  resolveWorkerScript,
  selectWorkerScript,
  workerHttpRequest,
  type WorkerScriptCandidate,
} from '../../shared/worker-utils.js';
import { isPidAlive, readOwnedWorkerPidInfo } from '../../supervisor/process-registry.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { removeTree } from '../../shared/safe-remove.js';
import { logger } from '../../utils/logger.js';

export const DEFAULT_CACHE_RETENTION = 2;

function isVersionDirectoryName(name: string): boolean {
  return /^\d/.test(name);
}

function isOrphanedVersion(root: string, name: string): boolean {
  return existsSync(join(root, name, '.orphaned_at'));
}

export interface CachePrunePlan {
  keep: string[];
  prune: string[];
}

export interface PlanCachePruneOptions {
  protectedVersions?: Iterable<string>;
  orphanedVersions?: Iterable<string>;
}

export function planCachePrune(
  versionDirectoryNames: string[],
  keepCount: number,
  options: PlanCachePruneOptions = {},
): CachePrunePlan {
  const protectedSet = new Set(options.protectedVersions);
  const orphanedSet = new Set(options.orphanedVersions);

  const versions = versionDirectoryNames
    .filter(isVersionDirectoryName)
    .sort(compareVersionsDescending);

  const usable = versions.filter(version => !orphanedSet.has(version));
  const retained = new Set(usable.slice(0, keepCount));

  const keep: string[] = [];
  const prune: string[] = [];
  for (const version of versions) {
    if (retained.has(version) || protectedSet.has(version)) {
      keep.push(version);
    } else {
      prune.push(version);
    }
  }
  return { keep, prune };
}

export function readCacheVersionDirectories(root: string): string[] {
  try {
    if (!lstatSync(root).isDirectory()) return [];
    return readdirSync(root).filter(name => {
      try {
        return lstatSync(join(root, name)).isDirectory();
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

export interface CachePruneResult {
  root: string;
  kept: string[];
  removed: string[];
  failed: { version: string; reason: string }[];
  retainedForLiveWorker: boolean;
  bytes: number;
}

function cacheBytes(directory: string): number {
  const entry = lstatSync(directory);
  if (entry.isSymbolicLink()) return 0;
  if (entry.isFile()) return entry.size;
  if (!entry.isDirectory()) return 0;
  return readdirSync(directory).reduce((bytes, name) => bytes + cacheBytes(join(directory, name)), 0);
}

export interface PrunePluginCacheOptions {
  cacheRoot?: string;
  keepCount?: number;
  protectedVersions?: Iterable<string>;
  runningScriptPath?: string;
}

function cacheVersionContaining(root: string, filePath: string): string | null {
  const pathFromRoot = relative(root, filePath);
  if (!pathFromRoot || pathFromRoot.startsWith('..') || isAbsolute(pathFromRoot)) return null;
  const versionDirectory = pathFromRoot.split(sep)[0];
  return isVersionDirectoryName(versionDirectory) ? versionDirectory : null;
}

export function workingCacheVersions(
  root: string,
  resolvedWorkerScript: WorkerScriptCandidate | null = resolveWorkerScript(),
  runningScriptPath: string | undefined = process.argv[1],
): string[] {
  const versions = new Set<string>();
  const newestWorking = selectWorkerScript(cacheWorkerScriptCandidates(root))?.version;
  if (newestWorking) versions.add(newestWorking);
  const resolvedVersion = resolvedWorkerScript ? cacheVersionContaining(root, resolvedWorkerScript.scriptPath) : null;
  if (resolvedVersion) versions.add(resolvedVersion);
  const runningVersion = runningScriptPath ? cacheVersionContaining(root, runningScriptPath) : null;
  if (runningVersion) versions.add(runningVersion);
  return [...versions];
}

function hasLiveHostSession(versionDirectory: string, isAlive: (pid: number) => boolean): boolean {
  const inUseDirectory = join(versionDirectory, '.in_use');
  let entries: string[];
  try {
    entries = readdirSync(inUseDirectory);
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  for (const entry of entries) {
    let pid = /^\d+$/.test(entry) ? Number(entry) : undefined;
    try {
      const record = JSON.parse(readFileSync(join(inUseDirectory, entry), 'utf-8')) as { pid?: unknown } | null;
      if (typeof record?.pid === 'number' && Number.isSafeInteger(record.pid) && record.pid > 0) pid = record.pid;
    } catch {
      // Interrupted records still identify their process by filename.
      if (pid === undefined) return true;
    }
    // Host start tokens differ between platforms and timezones. A live PID is
    // retained conservatively until it exits rather than risking session hooks.
    if (pid !== undefined && Number.isSafeInteger(pid) && pid > 0 && isAlive(pid)) return true;
  }
  return false;
}

function hostInUseCacheVersions(root: string, names: string[]): string[] {
  const alive = new Map<number, boolean>();
  return names.filter(name => isVersionDirectoryName(name) && hasLiveHostSession(join(root, name), pid => {
    if (!alive.has(pid)) alive.set(pid, isPidAlive(pid));
    return alive.get(pid)!;
  }));
}

export function planPluginCachePrune(
  root: string,
  keepCount: number,
  protectedVersions: Iterable<string> = [],
  runningScriptPath: string | undefined = process.argv[1],
): CachePrunePlan {
  const names = readCacheVersionDirectories(root);
  const orphanedVersions = names.filter(name => isVersionDirectoryName(name) && isOrphanedVersion(root, name));
  return planCachePrune(names, keepCount, {
    protectedVersions: [...protectedVersions, ...workingCacheVersions(root, undefined, runningScriptPath), ...hostInUseCacheVersions(root, names)],
    orphanedVersions,
  });
}

export function prunePluginCache(options: PrunePluginCacheOptions = {}): CachePruneResult {
  const root = options.cacheRoot ?? pluginCacheRootDirectory();
  const keepCount = options.keepCount ?? DEFAULT_CACHE_RETENTION;

  const { keep, prune } = planPluginCachePrune(root, keepCount, options.protectedVersions ?? [], options.runningScriptPath);
  const removed: string[] = [];
  const failed: { version: string; reason: string }[] = [];
  let bytes = 0;
  for (const version of prune) {
    try {
      const versionPath = join(root, version);
      if (!lstatSync(versionPath).isDirectory()) continue;
      const versionBytes = cacheBytes(versionPath);
      // A session can load this version after the plan was read.
      if (hasLiveHostSession(versionPath, isPidAlive)) {
        keep.push(version);
        continue;
      }
      removeTree(versionPath, root);
      removed.push(version);
      bytes += versionBytes;
    } catch (error: unknown) {
      failed.push({ version, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  if (removed.length > 0) logger.info('SYSTEM', 'Pruned old plugin cache versions', { versions: removed, bytes });
  if (failed.length > 0) logger.warn('SYSTEM', 'Could not prune some plugin cache versions', { failed });
  return { root, kept: keep, removed, failed, retainedForLiveWorker: false, bytes };
}

export type LiveWorkerProbe =
  | { status: 'version'; version: string }
  | { status: 'reachable-unknown' }
  | { status: 'unreachable' };

export async function probeLiveWorker(): Promise<LiveWorkerProbe> {
  let response: Response;
  try {
    response = await workerHttpRequest('/api/health', { timeoutMs: 2000 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return /timed out/i.test(message) ? { status: 'reachable-unknown' } : { status: 'unreachable' };
  }

  let body: { version?: unknown };
  try {
    body = await response.json() as { version?: unknown };
  } catch {
    return { status: 'reachable-unknown' };
  }
  if (typeof body.version === 'string' && body.version.length > 0) {
    return { status: 'version', version: body.version };
  }
  return { status: 'reachable-unknown' };
}

export function readRegisteredCacheVersions(registryPath: string = installedPluginsPath()): string[] {
  const registry = readJsonSafe<{ plugins?: Record<string, unknown> } | null>(registryPath, {});
  const entries = registry?.plugins?.['memindex@memindex'];
  if (!Array.isArray(entries)) return [];
  return entries
    .map(entry => (entry as { installPath?: unknown } | null)?.installPath)
    .filter((installPath): installPath is string => typeof installPath === 'string' && installPath.length > 0)
    .map(installPath => basename(installPath));
}

export interface PruneProtection {
  protectedVersions: string[];
  retainAll: boolean;
}

export async function resolvePruneProtection(): Promise<PruneProtection> {
  const registeredVersions = readRegisteredCacheVersions();
  const probe = await probeLiveWorker();
  if (probe.status === 'version') {
    return { protectedVersions: [probe.version, ...registeredVersions], retainAll: false };
  }
  if (probe.status === 'reachable-unknown') {
    return { protectedVersions: registeredVersions, retainAll: true };
  }
  return { protectedVersions: registeredVersions, retainAll: readOwnedWorkerPidInfo() !== null };
}

export interface PrunePluginCacheSafelyOptions {
  cacheRoot?: string;
  keepCount?: number;
  additionalProtectedVersions?: Iterable<string>;
}

function assertInstalledCacheRoot(root: string): void {
  if (existsSync(root)
      && realpathSync(root) !== join(realpathSync(pluginsDirectory()), 'cache', 'memindex', 'memindex')) {
    throw new Error('Refused to prune a plugin cache redirected by a symbolic link');
  }
}

export async function prunePluginCacheSafely(
  options: PrunePluginCacheSafelyOptions = {},
): Promise<CachePruneResult> {
  const root = options.cacheRoot ?? pluginCacheRootDirectory();
  // The installed cache may not redirect maintenance into another directory.
  if (!options.cacheRoot) assertInstalledCacheRoot(root);
  const { protectedVersions, retainAll } = await resolvePruneProtection();
  if (!options.cacheRoot) assertInstalledCacheRoot(root);

  if (retainAll) {
    const kept = readCacheVersionDirectories(root).filter(isVersionDirectoryName);
    return { root, kept, removed: [], failed: [], retainedForLiveWorker: true, bytes: 0 };
  }

  return prunePluginCache({
    cacheRoot: root,
    keepCount: options.keepCount,
    protectedVersions: [...(options.additionalProtectedVersions ?? []), ...protectedVersions],
  });
}
