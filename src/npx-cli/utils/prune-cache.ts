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

export type CachePruneReason = 'orphaned' | 'superseded';

export interface RejectedHostInUseRecord {
  version: string;
  file: string;
  pid: number | null;
  reason: 'process-exited' | 'invalid-pid';
}

export interface CachePruneEvidence {
  pruneReasons: Record<string, CachePruneReason>;
  rejectedHostRecords: RejectedHostInUseRecord[];
  protection: {
    additionalProtectedVersions: string[];
    workingVersions: string[];
    hostInUseVersions: string[];
  };
}

export interface PluginCachePrunePlan extends CachePrunePlan, CachePruneEvidence {}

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

export interface CachePruneResult extends CachePruneEvidence {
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
  prunerVersion?: string;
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

interface HostSessionEvaluation {
  live: boolean;
  rejected: Omit<RejectedHostInUseRecord, 'version'>[];
}

function evaluateHostSession(versionDirectory: string, isAlive: (pid: number) => boolean): HostSessionEvaluation {
  const inUseDirectory = join(versionDirectory, '.in_use');
  let entries: string[];
  try {
    entries = readdirSync(inUseDirectory).sort();
  } catch (error: unknown) {
    return { live: (error as NodeJS.ErrnoException).code !== 'ENOENT', rejected: [] };
  }
  const evaluation: HostSessionEvaluation = { live: false, rejected: [] };
  for (const file of entries) {
    let pid = /^\d+$/.test(file) ? Number(file) : undefined;
    try {
      const record = JSON.parse(readFileSync(join(inUseDirectory, file), 'utf-8')) as { pid?: unknown } | null;
      if (typeof record?.pid === 'number' && Number.isSafeInteger(record.pid) && record.pid > 0) pid = record.pid;
    } catch {
      // Interrupted records still identify their process by filename; unknown records keep the version.
      if (pid === undefined) {
        evaluation.live = true;
        continue;
      }
    }
    // Start tokens from different producers cannot prove a live session exited.
    if (pid !== undefined && Number.isSafeInteger(pid) && pid > 0) {
      if (isAlive(pid)) evaluation.live = true;
      else evaluation.rejected.push({ file, pid, reason: 'process-exited' });
    } else {
      evaluation.rejected.push({ file, pid: null, reason: 'invalid-pid' });
    }
  }
  return evaluation;
}

function hasLiveHostSession(versionDirectory: string, isAlive: (pid: number) => boolean): boolean {
  return evaluateHostSession(versionDirectory, isAlive).live;
}

export function planPluginCachePrune(
  root: string,
  keepCount: number,
  protectedVersions: Iterable<string> = [],
  runningScriptPath: string | undefined = process.argv[1],
): PluginCachePrunePlan {
  const names = readCacheVersionDirectories(root);
  const orphanedVersions = names.filter(name => isVersionDirectoryName(name) && isOrphanedVersion(root, name));
  const workingVersions = workingCacheVersions(root, undefined, runningScriptPath);
  const additionalProtectedVersions = [...protectedVersions];
  const hostInUseVersions: string[] = [];
  const rejectedHostRecords: RejectedHostInUseRecord[] = [];
  const alive = new Map<number, boolean>();
  // Directory listing order varies by filesystem; the report must not.
  const versionsOldestFirst = names.filter(isVersionDirectoryName).sort((a, b) => compareVersionsDescending(b, a));
  for (const version of versionsOldestFirst) {
    const evaluation = evaluateHostSession(join(root, version), pid => {
      if (!alive.has(pid)) alive.set(pid, isPidAlive(pid));
      return alive.get(pid)!;
    });
    if (evaluation.live) hostInUseVersions.push(version);
    rejectedHostRecords.push(...evaluation.rejected.map(record => ({ version, ...record })));
  }
  const plan = planCachePrune(names, keepCount, {
    protectedVersions: [...additionalProtectedVersions, ...workingVersions, ...hostInUseVersions],
    orphanedVersions,
  });
  const pruned = new Set(plan.prune);
  const orphaned = new Set(orphanedVersions);
  return {
    ...plan,
    pruneReasons: Object.fromEntries(plan.prune.map(version => [version, orphaned.has(version) ? 'orphaned' : 'superseded'])),
    rejectedHostRecords: rejectedHostRecords.filter(record => pruned.has(record.version)),
    protection: { additionalProtectedVersions, workingVersions, hostInUseVersions },
  };
}

/** Describe the same plan evidence used to decide a removal, including in dry runs. */
export function describePrunedVersion(version: string, evidence: Pick<CachePruneEvidence, 'pruneReasons' | 'rejectedHostRecords'>): string {
  const reason = evidence.pruneReasons[version];
  if (!reason) throw new Error(`No prune reason recorded for cache version ${version}`);
  const records = evidence.rejectedHostRecords.filter(record => record.version === version)
    .map(record => `.in_use ${record.file}${record.pid === null ? '' : ` pid ${record.pid}`} ${record.reason}`);
  return `${version} (${[reason, ...records].join('; ')})`;
}

export function prunePluginCache(options: PrunePluginCacheOptions = {}): CachePruneResult {
  const root = options.cacheRoot ?? pluginCacheRootDirectory();
  const keepCount = options.keepCount ?? DEFAULT_CACHE_RETENTION;

  const plan = planPluginCachePrune(root, keepCount, options.protectedVersions ?? [], options.runningScriptPath);
  const { keep, prune, pruneReasons, rejectedHostRecords, protection } = plan;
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
      logger.info('SYSTEM', 'Pruned plugin cache version', {
        version,
        reason: pruneReasons[version],
        rejectedHostRecords: rejectedHostRecords.filter(record => record.version === version),
        prunerPid: process.pid,
        prunerVersion: options.prunerVersion,
        prunerScript: options.runningScriptPath ?? process.argv[1],
        protection,
      });
    } catch (error: unknown) {
      failed.push({ version, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  if (removed.length > 0) logger.info('SYSTEM', 'Pruned old plugin cache versions', { versions: removed, bytes });
  if (failed.length > 0) logger.warn('SYSTEM', 'Could not prune some plugin cache versions', { failed });
  return { root, kept: keep, removed, failed, retainedForLiveWorker: false, bytes, pruneReasons, rejectedHostRecords, protection };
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
  prunerVersion?: string;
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
    return {
      root, kept, removed: [], failed: [], retainedForLiveWorker: true, bytes: 0,
      pruneReasons: {}, rejectedHostRecords: [],
      protection: { additionalProtectedVersions: protectedVersions, workingVersions: [], hostInUseVersions: [] },
    };
  }

  return prunePluginCache({
    cacheRoot: root,
    keepCount: options.keepCount,
    prunerVersion: options.prunerVersion,
    protectedVersions: [...(options.additionalProtectedVersions ?? []), ...protectedVersions],
  });
}
