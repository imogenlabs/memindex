import path from 'path';
import { existsSync, realpathSync, statSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { expandHome } from '../shared/expand-home.js';
import { CLAUDE_CONFIG_DIR, USER_SETTINGS_PATH } from '../shared/paths.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../shared/SettingsDefaultsManager.js';
import { logger } from './logger.js';
import { gitRun, gitRunSync, isGitTimeout, type GitCommandResult } from './git-run.js';
import { detectWorktree, worktreeRepositoryProject, worktreeRepositoryProjectAsync, type WorktreeInfo } from './worktree.js';
import { matchProjectEnvironment, parseProjectEnvironments, type ProjectEnvironment } from './project-environments.js';

const CLAUDE_PROJECT_DIR_ENV = 'CLAUDE_PROJECT_DIR';
const UNKNOWN_PROJECT_NAME = 'unknown-project';
const T3_CODE_CHATS_PROJECT_NAME = 't3-code-chats';

export function resolveHookProjectPath(cwd: string | null | undefined): string | null {
  const claudeProjectDir = process.env[CLAUDE_PROJECT_DIR_ENV];
  if (claudeProjectDir?.trim()) {
    return claudeProjectDir;
  }
  if (!cwd || cwd.trim() === '') {
    return null;
  }
  return cwd;
}

function findGitRepoRoot(dir: string): string | null {
  return repoRootFromGit(dir, gitRunSync(dir, ['rev-parse', '--show-toplevel'], undefined, true));
}

const GIT_ROOT_CACHE_TTL_MS = 30_000;
const GIT_ROOT_CACHE_MAX_ENTRIES = 500;
const gitRootCache = new Map<string, { at: number; answer: Promise<{ root: string | null; kept: boolean }> }>();

async function findGitRepoRootAsync(dir: string): Promise<string | null> {
  const now = Date.now();
  const cached = gitRootCache.get(dir);
  if (cached && now - cached.at < GIT_ROOT_CACHE_TTL_MS) return (await cached.answer).root;

  if (gitRootCache.size >= GIT_ROOT_CACHE_MAX_ENTRIES) gitRootCache.clear();
  const answer = gitRun(dir, ['rev-parse', '--show-toplevel'], undefined, true).then(result => ({
    root: repoRootFromGit(dir, result),
    kept: !isGitTimeout(result),
  }));
  const entry = { at: now, answer };
  gitRootCache.set(dir, entry);
  const { root, kept } = await answer;
  if (!kept && gitRootCache.get(dir) === entry) gitRootCache.delete(dir);
  return root;
}

function repoRootFromGit(dir: string, result: GitCommandResult): string | null {
  if (result.status === 0 && result.stdout) return result.stdout;
  logger.debug('PROJECT_NAME', 'git rev-parse failed, falling back to non-git root', { dir }, result.error);
  return null;
}

const PROJECT_ROOT_MARKERS = ['.memindex-project', '.memindex.json'] as const;

const MAX_MARKER_WALK_DEPTH = 64;

function realpathOrSelf(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function isSystemTemporaryPath(cwd: string, platform: NodeJS.Platform): boolean {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const roots = [tmpdir(), '/tmp', '/private/tmp'];
  if (platform === 'win32') {
    roots.push(...[process.env.TEMP, process.env.TMP].filter((dir): dir is string => !!dir?.trim()));
  }
  const normalize = (dir: string) => {
    const resolved = paths.resolve(dir);
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const candidates = [cwd, realpathOrSelf(cwd)].map(normalize);
  // macOS user temp roots have exactly this shape; /var/folders itself
  // and the intermediate directories are ordinary folders.
  if (platform === 'darwin') {
    for (const candidate of candidates) {
      const userTempRoot = candidate.match(/^\/(?:private\/)?var\/folders\/[^/]+\/[^/]+\/T(?=\/|$)/)?.[0];
      if (userTempRoot) roots.push(userTempRoot);
    }
  }
  return roots.flatMap(root => [root, realpathOrSelf(root)]).some(root =>
    candidates.some(candidate => {
      const relative = paths.relative(normalize(root), candidate);
      return relative === '' || (relative !== '..' && !relative.includes(paths.sep) && !paths.isAbsolute(relative));
    }),
  );
}

/** T3 Code makes one folder per chat started without a project: `<T3 home>/scratch/<date>-<chat title>-<id>`. */
function isT3CodeScratchPath(cwd: string, platform: NodeJS.Platform): boolean {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const fold = (dir: string) => (platform === 'win32' ? dir.toLowerCase() : dir);
  const homes = [process.env.T3CODE_HOME?.trim(), paths.join(homedir(), '.t3')].filter((dir): dir is string => !!dir);
  return homes.flatMap(home => {
    const scratch = paths.join(expandHome(home, platform), 'scratch');
    return [scratch, realpathOrSelf(scratch)];
  }).some(root => [cwd, realpathOrSelf(cwd)].some(candidate => {
    const relative = paths.relative(fold(paths.resolve(root)), fold(paths.resolve(candidate)));
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative));
  }));
}

function markerWalkStops(): string[] {
  return [homedir(), tmpdir(), CLAUDE_CONFIG_DIR].flatMap(dir => {
    const resolved = path.resolve(dir);
    return [resolved, realpathOrSelf(resolved)];
  });
}

function findMarkerProjectRoot(dir: string): string | null {
  const stops = markerWalkStops();
  let current = path.resolve(dir);
  const configDirs = [path.resolve(CLAUDE_CONFIG_DIR), realpathOrSelf(path.resolve(CLAUDE_CONFIG_DIR))];
  if (configDirs.some(configDir => isWithin(current, configDir))) {
    return null;
  }

  for (let depth = 0; depth < MAX_MARKER_WALK_DEPTH; depth++) {
    if (stops.includes(current)) {
      return null;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    if (PROJECT_ROOT_MARKERS.some(marker => existsSync(path.join(current, marker)))) {
      return current;
    }
    current = parent;
  }
  return null;
}

function projectNameFromSource(cwd: string, nameSource: string): string {
  const basename = path.basename(nameSource);

  if (basename === '') {
    const isWindows = process.platform === 'win32';
    if (isWindows) {
      const driveMatch = cwd.match(/^([A-Z]):\\/i);
      if (driveMatch) {
        const driveLetter = driveMatch[1].toUpperCase();
        const projectName = `drive-${driveLetter}`;
        logger.info('PROJECT_NAME', 'Drive root detected', { cwd, projectName });
        return projectName;
      }
    }
    logger.warn('PROJECT_NAME', 'Root directory detected, using fallback', { cwd });
    return UNKNOWN_PROJECT_NAME;
  }

  return basename;
}

const PROJECT_NAME_SOURCE_SETTING = 'MEMINDEX_PROJECT_NAME_SOURCE';

let identitySettingsCache: { mtimeMs: number; settings: SettingsDefaults } | null = null;

function settingsFileMtimeMs(): number {
  try {
    return statSync(USER_SETTINGS_PATH).mtimeMs;
  } catch {
    return -1;
  }
}

function readIdentitySettings(): SettingsDefaults {
  const mtimeMs = settingsFileMtimeMs();
  if (mtimeMs === -1) {
    return SettingsDefaultsManager.getAllDefaults();
  }
  if (identitySettingsCache && identitySettingsCache.mtimeMs === mtimeMs) {
    return identitySettingsCache.settings;
  }
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  identitySettingsCache = { mtimeMs: settingsFileMtimeMs(), settings };
  return settings;
}

function useGitRemoteProjectNames(): boolean {
  const source = process.env[PROJECT_NAME_SOURCE_SETTING] ?? readIdentitySettings().MEMINDEX_PROJECT_NAME_SOURCE;
  return String(source ?? 'path').trim().toLowerCase() === 'git-remote';
}

const PROJECT_ENVIRONMENTS_SETTING = 'MEMINDEX_PROJECT_ENVIRONMENTS';
let environmentsCache: { raw: unknown; environments: ProjectEnvironment[] } | null = null;

export function loadProjectEnvironments(): ProjectEnvironment[] {
  const raw = process.env[PROJECT_ENVIRONMENTS_SETTING] ?? readIdentitySettings().MEMINDEX_PROJECT_ENVIRONMENTS;
  if (!environmentsCache || environmentsCache.raw !== raw) {
    environmentsCache = { raw, environments: parseProjectEnvironments(raw) };
  }
  return environmentsCache.environments;
}

export function parseOriginUrlToSlug(url: string): string | null {
  const trimmed = (url ?? '').trim();
  if (!trimmed) return null;
  const isLocal = /^file:/i.test(trimmed)
    || trimmed.startsWith('/')
    || trimmed.startsWith('.')
    || trimmed.startsWith('~')
    || trimmed.startsWith('\\\\')
    || /^[a-z]:[\\/]/i.test(trimmed);
  if (isLocal) return null;

  const cleaned = trimmed.replace(/\/+$/, '').replace(/\.git$/i, '');
  const urlFormMatch = cleaned.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i);
  const scpFormMatch = urlFormMatch ? null : cleaned.match(/^(?:[^/@\s]+@)?[^:/\s]+:(?!\/\/)(.+)$/);
  const pathPart = urlFormMatch?.[1] ?? scpFormMatch?.[1];
  if (!pathPart) return null;

  const segments = pathPart.split('/').filter(segment => segment && segment !== '_git');
  if (segments.length >= 2) return segments.slice(-2).join('/');
  if (segments.length === 1) return segments[0];
  return null;
}

function slugFromRemoteResult(repoRoot: string, result: GitCommandResult): string | null {
  if (result.status === 0 && result.stdout) return parseOriginUrlToSlug(result.stdout);
  logger.debug('PROJECT_NAME', 'No usable origin remote, keeping the path-based name', { repoRoot }, result.error);
  return null;
}

const remoteSlugByRepoRoot = new Map<string, string | null>();

function gitRemoteProjectSlug(repoRoot: string): string | null {
  if (!useGitRemoteProjectNames()) return null;
  if (!remoteSlugByRepoRoot.has(repoRoot)) {
    remoteSlugByRepoRoot.set(repoRoot, slugFromRemoteResult(repoRoot, gitRunSync(repoRoot, ['remote', 'get-url', 'origin'])));
  }
  return remoteSlugByRepoRoot.get(repoRoot) ?? null;
}

async function gitRemoteProjectSlugAsync(repoRoot: string): Promise<string | null> {
  if (!useGitRemoteProjectNames()) return null;
  if (!remoteSlugByRepoRoot.has(repoRoot)) {
    const result = await gitRun(repoRoot, ['remote', 'get-url', 'origin']);
    if (isGitTimeout(result)) return null;
    remoteSlugByRepoRoot.set(repoRoot, slugFromRemoteResult(repoRoot, result));
  }
  return remoteSlugByRepoRoot.get(repoRoot) ?? null;
}

export function getProjectName(
  cwd: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!cwd || cwd.trim() === '') {
    logger.warn('PROJECT_NAME', 'Empty cwd provided, using fallback', { cwd });
    return UNKNOWN_PROJECT_NAME;
  }

  const expanded = expandHome(cwd, platform);

  const environment = matchProjectEnvironment(expanded, loadProjectEnvironments());
  if (environment) {
    return environment;
  }

  const repoRoot = findGitRepoRoot(expanded);
  const slug = repoRoot ? gitRemoteProjectSlug(repoRoot) : null;
  if (slug) {
    return slug;
  }
  const nameSource = repoRoot ?? findMarkerProjectRoot(expanded) ?? expanded;
  return projectNameFromSource(cwd, nameSource);
}

export type ProjectKeySource = 'path' | 'git-remote' | 'environment';

const PROJECT_KEY_SOURCES: readonly ProjectKeySource[] = ['path', 'git-remote', 'environment'];

export function isProjectKeySource(value: unknown): value is ProjectKeySource {
  return typeof value === 'string' && (PROJECT_KEY_SOURCES as readonly string[]).includes(value);
}

export interface ProjectContext {
  primary: string;
  parent: string | null;
  isWorktree: boolean;
  isSubmodule: boolean;
  allProjects: string[];
  keySource: ProjectKeySource;
}

export function buildWorktreeProjectKey(parentProjectName: string, worktreeName: string): string {
  return worktreeName === parentProjectName
    ? parentProjectName
    : `${parentProjectName}/${worktreeName}`;
}

function submoduleLeaf(info: WorktreeInfo, repoRoot: string): string | null {
  if (!info.isSubmodule || !info.parentRepoPath) return null;
  const relative = path.relative(info.parentRepoPath, repoRoot);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join('/');
}

export function getProjectContext(
  cwd: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): ProjectContext {
  return getProjectContextWithRoot(cwd, platform).context;
}

export function getProjectContextWithRoot(
  cwd: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): { context: ProjectContext; repoRoot: string | null } {
  if (!cwd || cwd.trim() === '') return { context: emptyCwdContext(cwd, platform), repoRoot: null };
  const expandedCwd = expandHome(cwd, platform);
  const repoRoot = findGitRepoRoot(expandedCwd);
  const slug = repoRoot ? gitRemoteProjectSlug(repoRoot) : null;
  const repository = repoRoot ? worktreeRepositoryProject(repoRoot) : null;
  return { context: buildProjectContext(cwd, expandedCwd, repoRoot, slug, repository), repoRoot };
}

export async function getProjectContextAsync(
  cwd: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<ProjectContext> {
  return (await projectContextWithRootAsync(cwd, platform)).context;
}

/** New writes use the repository or temporary catch-all project. Historical
 * read/adoption keys retain their scope and order. Work state is a per-folder
 * list read back from the same folder, so it opts out of the catch-all. */
export async function getProjectWriteContextAsync(
  cwd: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
  options: { temporaryCatchAll?: boolean } = {},
): Promise<ProjectContext> {
  const { context, repository, repoRoot } = await projectContextWithRootAsync(cwd, platform);
  if (options.temporaryCatchAll !== false && cwd?.trim() && context.keySource === 'path' && !repoRoot) {
    const expandedCwd = expandHome(cwd, platform);
    if (!findMarkerProjectRoot(expandedCwd)) {
      if (isT3CodeScratchPath(expandedCwd, platform)) return { ...context, primary: T3_CODE_CHATS_PROJECT_NAME };
      if (isSystemTemporaryPath(expandedCwd, platform)) return { ...context, primary: UNKNOWN_PROJECT_NAME };
    }
  }
  if (!repository || context.keySource !== 'path') return context;
  return {
    ...context,
    primary: repository,
    parent: repository,
    isWorktree: true,
    allProjects: [...new Set([repository, ...context.allProjects])],
  };
}

async function projectContextWithRootAsync(
  cwd: string | null | undefined,
  platform: NodeJS.Platform,
): Promise<{ context: ProjectContext; repository: string | null; repoRoot: string | null }> {
  if (!cwd || cwd.trim() === '') return { context: emptyCwdContext(cwd, platform), repository: null, repoRoot: null };
  const expandedCwd = expandHome(cwd, platform);
  const repoRoot = await findGitRepoRootAsync(expandedCwd);
  const slug = repoRoot ? await gitRemoteProjectSlugAsync(repoRoot) : null;
  const repository = repoRoot ? await worktreeRepositoryProjectAsync(repoRoot) : null;
  return { context: buildProjectContext(cwd, expandedCwd, repoRoot, slug, repository), repository, repoRoot };
}

function emptyCwdContext(cwd: string | null | undefined, platform: NodeJS.Platform): ProjectContext {
  const fallback = getProjectName(cwd, platform);
  return { primary: fallback, parent: null, isWorktree: false, isSubmodule: false, allProjects: [fallback], keySource: 'path' };
}

function buildProjectContext(cwd: string, expandedCwd: string, repoRoot: string | null, slug: string | null, repository: string | null): ProjectContext {
  const pathContext = getPathProjectContext(cwd, expandedCwd, repoRoot);
  const readContext = repository && !pathContext.allProjects.includes(repository)
    ? { ...pathContext, allProjects: [repository, ...pathContext.allProjects] }
    : pathContext;

  const derivedContext = slug ? withPrimaryKey(readContext, slug, 'git-remote') : readContext;

  const environment = matchProjectEnvironment(expandedCwd, loadProjectEnvironments());
  return environment ? withPrimaryKey(derivedContext, environment, 'environment') : derivedContext;
}

function withPrimaryKey(context: ProjectContext, primary: string, keySource: ProjectKeySource): ProjectContext {
  return {
    primary,
    parent: null,
    isWorktree: context.isWorktree,
    isSubmodule: context.isSubmodule,
    allProjects: [...context.allProjects.filter(key => key !== primary), primary],
    keySource,
  };
}

export function getPathModeProjectContext(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): ProjectContext {
  const expandedCwd = expandHome(cwd, platform);
  return getPathProjectContext(cwd, expandedCwd, findGitRepoRoot(expandedCwd));
}

export async function getPathModeProjectContextAsync(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): Promise<ProjectContext> {
  const expandedCwd = expandHome(cwd, platform);
  return getPathProjectContext(cwd, expandedCwd, await findGitRepoRootAsync(expandedCwd));
}

function getPathProjectContext(cwd: string, expandedCwd: string, repoRoot: string | null): ProjectContext {
  const markerRoot = repoRoot ? null : findMarkerProjectRoot(expandedCwd);
  const cwdProjectName = projectNameFromSource(cwd, repoRoot ?? markerRoot ?? expandedCwd);

  const checkoutRoot = repoRoot ?? expandedCwd;
  const worktreeInfo = detectWorktree(checkoutRoot);

  if ((worktreeInfo.isWorktree || worktreeInfo.isSubmodule) && worktreeInfo.parentProjectName) {
    const parent = worktreeInfo.parentProjectName;
    let primary: string;
    let legacyKeys: string[];
    if (worktreeInfo.isSubmodule) {
      const leaf = submoduleLeaf(worktreeInfo, checkoutRoot);
      primary = `${parent}/${leaf ?? cwdProjectName}`;
      legacyKeys = cwdProjectName !== parent ? [cwdProjectName] : [];
      // The former raw '..' prefix check collapsed these nested paths to
      // the basename. Keep that shared historical key readable.
      if (leaf?.startsWith('..') && leaf !== cwdProjectName) {
        legacyKeys.push(`${parent}/${cwdProjectName}`);
      }
    } else {
      primary = buildWorktreeProjectKey(parent, cwdProjectName);
      legacyKeys = primary === parent ? [`${parent}/${cwdProjectName}`] : [];
    }
    return {
      primary,
      parent,
      isWorktree: worktreeInfo.isWorktree,
      isSubmodule: worktreeInfo.isSubmodule,
      allProjects: [...new Set([parent, ...legacyKeys, primary])].filter(key => key !== primary).concat(primary),
      keySource: 'path',
    };
  }

  if (markerRoot && path.resolve(markerRoot) !== path.resolve(expandedCwd)) {
    const legacyKey = projectNameFromSource(cwd, expandedCwd);
    if (legacyKey !== cwdProjectName && legacyKey !== UNKNOWN_PROJECT_NAME) {
      return { primary: cwdProjectName, parent: null, isWorktree: false, isSubmodule: false, allProjects: [legacyKey, cwdProjectName], keySource: 'path' };
    }
  }

  return { primary: cwdProjectName, parent: null, isWorktree: false, isSubmodule: false, allProjects: [cwdProjectName], keySource: 'path' };
}

/** Absolute checkout paths are not project labels, on either supported path syntax. */
export function isAbsoluteFilesystemPath(value: string): boolean {
  return /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(value.trim());
}

export async function normalizeExplicitProject(raw: string): Promise<string> {
  const value = raw.trim();
  if (!isAbsoluteFilesystemPath(value)) return value;
  if (process.platform !== 'win32' && (/^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value))) {
    return path.win32.basename(path.win32.normalize(value)) || (value.match(/^([A-Za-z]):/) ? 'drive-' + value[0].toUpperCase() : UNKNOWN_PROJECT_NAME);
  }
  return (await getProjectWriteContextAsync(value)).primary;
}
