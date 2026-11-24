
import { existsSync, statSync, readFileSync } from 'fs';
import path from 'path';
import { logger } from './logger.js';
import { gitRun, gitRunSync, isGitTimeout, type GitCommandResult } from './git-run.js';
import { expandHome } from '../shared/expand-home.js';

export interface WorktreeInfo {
  isWorktree: boolean;
  isSubmodule: boolean;
  worktreeName: string | null;
  parentRepoPath: string | null;
  parentProjectName: string | null;
}

const NOT_A_WORKTREE: WorktreeInfo = {
  isWorktree: false,
  isSubmodule: false,
  worktreeName: null,
  parentRepoPath: null,
  parentProjectName: null
};

interface CommonProjectEntry {
  at: number;
  project: string | null;
  pending?: Promise<string | null>;
}
const commonProjects = new Map<string, CommonProjectEntry>();

function commonConfigArgs(commonDir: string): string[] {
  return [
    'config', '--includes', '--file', path.join(commonDir, 'config'), '--null', '--get-regexp', '^core\\.(bare|worktree)$',
  ];
}

function projectFromCommonConfig(cwd: string, commonDir: string, result: GitCommandResult): string | null {
  const values = new Map<string, string>();
  if (result.status === 0) {
    for (const record of result.stdout.split('\0')) {
      const separator = record.indexOf('\n');
      if (separator !== -1) values.set(record.slice(0, separator), record.slice(separator + 1));
    }
  } else {
    logger.debug('GIT', 'No authoritative common-directory project configuration', { cwd, commonDir }, result.error);
  }
  const configured = values.get('core.worktree');
  const bare = values.get('core.bare');
  return configured
    ? path.basename(path.resolve(commonDir, expandHome(configured))) || null
    : bare !== undefined && ['', 'true', 'yes', 'on', '1'].includes(bare.toLowerCase())
      ? bareRepositoryProjectName(commonDir)
      : null;
}

function cachedCommonProject(commonDir: string): CommonProjectEntry | undefined {
  const cached = commonProjects.get(commonDir);
  if (cached && (cached.pending || Date.now() - cached.at < 30_000)) return cached;
  if (commonProjects.size >= 500) commonProjects.clear();
  return undefined;
}

function retainCommonProject(result: GitCommandResult): boolean {
  return !isGitTimeout(result) && (result.error as NodeJS.ErrnoException | undefined)?.code !== 'ETIMEDOUT';
}

function configuredCommonProject(cwd: string, commonDir: string): string | null {
  const cached = cachedCommonProject(commonDir);
  // A synchronous reader cannot await an in-flight async lookup. Preserve its
  // legacy identity until that lookup finishes instead of blocking the worker.
  if (cached) return cached.project;
  const result = gitRunSync(cwd, commonConfigArgs(commonDir), undefined, true);
  const project = projectFromCommonConfig(cwd, commonDir, result);
  if (retainCommonProject(result)) commonProjects.set(commonDir, { at: Date.now(), project });
  return project;
}

async function configuredCommonProjectAsync(cwd: string, commonDir: string): Promise<string | null> {
  const cached = cachedCommonProject(commonDir);
  if (cached) return cached.pending ?? cached.project;
  const entry: CommonProjectEntry = { at: Date.now(), project: null };
  entry.pending = gitRun(cwd, commonConfigArgs(commonDir), undefined, true).then(result => {
    entry.project = projectFromCommonConfig(cwd, commonDir, result);
    entry.at = Date.now();
    entry.pending = undefined;
    if (!retainCommonProject(result) && commonProjects.get(commonDir) === entry) commonProjects.delete(commonDir);
    return entry.project;
  });
  commonProjects.set(commonDir, entry);
  return entry.pending;
}

function linkedCommonDirectory(cwd: string): string | null {
  try {
    const pointer = readFileSync(path.join(cwd, '.git'), 'utf8').replace(/\r?\n$/, '');
    const match = pointer.match(/^gitdir:\s*(.+)$/s);
    if (!match) return null;
    const gitdir = path.resolve(cwd, match[1]);
    const common = readFileSync(path.join(gitdir, 'commondir'), 'utf8').replace(/\r?\n$/, '');
    if (!common) return null;
    return path.resolve(gitdir, common);
  } catch {
    // Main checkouts, submodules and incomplete/unavailable Git metadata keep
    // their existing project identity.
    return null;
  }
}

/** Resolve linked checkouts through Git's common directory, independent of
 * where the worktree or its administrative directory was placed. */
export function worktreeRepositoryProject(cwd: string): string | null {
  const commonDir = linkedCommonDirectory(cwd);
  if (!commonDir) return null;
  return path.basename(commonDir) === '.git'
    ? path.basename(path.dirname(commonDir)) || null
    : configuredCommonProject(cwd, commonDir);
}

export async function worktreeRepositoryProjectAsync(cwd: string): Promise<string | null> {
  const commonDir = linkedCommonDirectory(cwd);
  if (!commonDir) return null;
  return path.basename(commonDir) === '.git'
    ? path.basename(path.dirname(commonDir)) || null
    : configuredCommonProjectAsync(cwd, commonDir);
}

export function detectWorktree(cwd: string): WorktreeInfo {
  const gitPath = path.join(cwd, '.git');

  let stat;
  try {
    stat = statSync(gitPath);
  } catch (error: unknown) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('GIT', 'Unexpected error checking .git', { error: error instanceof Error ? error.message : String(error) });
    }
    return NOT_A_WORKTREE;
  }

  if (!stat.isFile()) {
    return NOT_A_WORKTREE;
  }

  let content: string;
  try {
    content = readFileSync(gitPath, 'utf-8').replace(/\n$/, '');
  } catch (error: unknown) {
    logger.warn('GIT', 'Failed to read .git file', { error: error instanceof Error ? error.message : String(error) });
    return NOT_A_WORKTREE;
  }

  // A Git path may contain line terminators. Keep each capture single-path,
  // not single-line, for regular worktrees, submodules and bare repositories.
  const match = content.match(/^gitdir:\s*(.+)$/s);
  if (!match) {
    return NOT_A_WORKTREE;
  }

  const gitdirPath = path.resolve(path.dirname(gitPath), match[1]);

  const worktreesMatch = gitdirPath.match(/^(.+)[/\\]\.git[/\\]worktrees[/\\]([^/\\]+)$/s);
  if (worktreesMatch) {
    const parentRepoPath = worktreesMatch[1];
    return {
      isWorktree: true,
      isSubmodule: false,
      worktreeName: path.basename(cwd),
      parentRepoPath,
      parentProjectName: path.basename(parentRepoPath)
    };
  }

  const submoduleMatch = gitdirPath.match(/^(.+)[/\\]\.git[/\\]modules[/\\](.+)$/s);
  if (submoduleMatch) {
    const parentRepoPath = submoduleMatch[1];
    return {
      isWorktree: false,
      isSubmodule: true,
      worktreeName: path.basename(cwd),
      parentRepoPath,
      parentProjectName: path.basename(parentRepoPath)
    };
  }

  // A worktree of a bare repository: `<repo>.git/worktrees/<name>`, or
  // `<project>/.bare/worktrees/<name>`. There is no `.git` directory in that
  // path, so without this every bare-repo worktree keyed on its own folder name
  // and the `main` worktrees of two different repositories shared one project.
  // Git writes `commondir` into every linked worktree's gitdir, which tells a
  // worktree apart from a gitdir that merely sits in a folder named `worktrees`.
  const bareWorktreeMatch = gitdirPath.match(/^(.+)[/\\]worktrees[/\\]([^/\\]+)$/s);
  if (bareWorktreeMatch && existsSync(path.join(gitdirPath, 'commondir'))) {
    const parentRepoPath = bareWorktreeMatch[1];
    const parentProjectName = bareRepositoryProjectName(parentRepoPath);
    if (parentProjectName) {
      return {
        isWorktree: true,
        isSubmodule: false,
        worktreeName: path.basename(cwd),
        parentRepoPath,
        parentProjectName
      };
    }
  }

  return NOT_A_WORKTREE;
}

/**
 * The project a bare repository stands for: `app.git` is `app`, and a hidden
 * bare directory such as `app/.bare` is named after the folder holding it.
 */
export function bareRepositoryProjectName(bareRepoPath: string): string | null {
  const name = path.basename(bareRepoPath).replace(/\.git$/, '');
  if (name && !name.startsWith('.')) return name;
  return path.basename(path.dirname(bareRepoPath)) || null;
}
