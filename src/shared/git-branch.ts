import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'fs';
import path from 'path';
import { gitRun, isGitTimeout, gitRunSync } from '../utils/git-run.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from './paths.js';

export const BRANCH_NAME_MAX_LENGTH = 255;

const BRANCH_CACHE_TTL_MS = 5_000;
const BRANCH_CACHE_MAX_ENTRIES = 200;
const BRANCH_GIT_TIMEOUT_MS = 1_000;
const MAX_PARENT_WALK = 64;
const HEAD_REF_PREFIX = 'ref: refs/heads/';
const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const REFLOG_TAIL_BYTES = 8_192;

const branchCache = new Map<string, { at: number; branch: string | null }>();

export function clearBranchCache(): void {
  branchCache.clear();
}

function cleanBranch(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return null;
  return trimmed.slice(0, BRANCH_NAME_MAX_LENGTH);
}

function gitDirFor(dir: string): string | null {
  let current = path.resolve(dir);
  for (let depth = 0; depth < MAX_PARENT_WALK; depth++) {
    const dotGit = path.join(current, '.git');
    if (existsSync(dotGit)) {
      try {
        if (statSync(dotGit).isDirectory()) return dotGit;
        const pointer = readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)$/m);
        if (pointer) return path.resolve(current, pointer[1].trim());
      } catch {
        return null;
      }
      return null;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

export function parseHeadFile(content: string): string | null | undefined {
  const head = content.trim();
  if (head.startsWith(HEAD_REF_PREFIX)) return cleanBranch(head.slice(HEAD_REF_PREFIX.length));
  if (FULL_SHA.test(head)) return null;
  return undefined;
}

function branchFromHeadFile(gitDir: string): string | null | undefined {
  try {
    return parseHeadFile(readFileSync(path.join(gitDir, 'HEAD'), 'utf8'));
  } catch {
    return undefined;
  }
}

function branchFromGit(cwd: string): string | null {
  const named = gitRunSync(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], BRANCH_GIT_TIMEOUT_MS);
  if (named.status !== 0 || !named.stdout) return null;
  return named.stdout === 'HEAD' ? null : cleanBranch(named.stdout);
}

function headActive(gitDir: string, now: number): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path.join(gitDir, 'logs', 'HEAD'), 'r');
    const size = fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(size, REFLOG_TAIL_BYTES));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
    const configured = Number(settings.MEMINDEX_BRANCH_ACTIVE_DAYS);
    const days = Number.isSafeInteger(configured) && configured > 0 ? configured : 14;
    for (const line of tail.toString('utf8').trimEnd().split('\n').reverse()) {
      const timestamp = / (\d+) [+-]\d{4}(?:\t|$)/.exec(line);
      if (!timestamp) return false;
      const at = Number(timestamp[1]) * 1000;
      if (at <= now) return now - at < days * 86_400_000;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** A named checkout with recent HEAD activity; detached or unproven checkouts have no branch. */
export function currentBranch(cwd: string | null | undefined, now: number = Date.now()): string | null {
  if (!cwd || !path.isAbsolute(cwd)) return null;
  const gitDir = gitDirFor(cwd);
  if (!gitDir) return null;
  const fromFile = branchFromHeadFile(gitDir);
  if (fromFile !== undefined) return fromFile && headActive(gitDir, now) ? fromFile : null;

  const cached = branchCache.get(cwd);
  if (cached && now - cached.at < BRANCH_CACHE_TTL_MS) return cached.branch && headActive(gitDir, now) ? cached.branch : null;
  const branch = branchFromGit(cwd);
  if (branchCache.size >= BRANCH_CACHE_MAX_ENTRIES) branchCache.clear();
  branchCache.set(cwd, { at: now, branch });
  return branch && headActive(gitDir, now) ? branch : null;
}

export interface BranchTransition {
  atEpochSeconds: number;
  fromBranch: string | null;
  toBranch: string | null;
}

const CHECKOUT_SUBJECT = /^checkout: moving from (.+) to (.+)$/;
const COMMIT_ID = /^[0-9a-f]{7,64}$/;

function branchFromReflogName(name: string): string | null {
  return COMMIT_ID.test(name) ? null : name;
}
const SELECTOR_EPOCH = /@\{(\d+)\}/;

export function parseHeadReflog(raw: string): BranchTransition[] {
  const transitions: BranchTransition[] = [];
  for (const line of raw.split('\n').reverse()) {
    const pipe = line.indexOf('|');
    if (pipe === -1) continue;
    const epoch = SELECTOR_EPOCH.exec(line.slice(0, pipe));
    const checkout = CHECKOUT_SUBJECT.exec(line.slice(pipe + 1).trim());
    if (!epoch || !checkout) continue;
    transitions.push({ atEpochSeconds: Number.parseInt(epoch[1], 10), fromBranch: branchFromReflogName(checkout[1]), toBranch: branchFromReflogName(checkout[2]) });
  }
  return transitions.sort((a, b) => a.atEpochSeconds - b.atEpochSeconds);
}

let gitAvailability: Promise<boolean> | null = null;

/** False when there is no git binary; branch features that need git stay off and nothing else is affected. */
export function gitAvailable(): Promise<boolean> {
  gitAvailability ??= gitRun(process.cwd(), ['--version'], BRANCH_GIT_TIMEOUT_MS * 3).then(result => {
    // A timeout says nothing about whether git is installed, so it is asked again next time.
    if (result.error && isGitTimeout(result)) gitAvailability = null;
    return result.status === 0 && !result.error;
  });
  return gitAvailability;
}

export function resetGitAvailability(): void {
  gitAvailability = null;
}

/** Null when the reflog could not be read (no git, git failed, not a repository); an empty list is a real, empty history. */
export async function readHeadReflog(cwd: string): Promise<BranchTransition[] | null> {
  if (!gitDirFor(cwd) || !(await gitAvailable())) return null;
  const result = await gitRun(cwd, ['reflog', 'show', 'HEAD', '--date=unix', '--pretty=format:%gd|%gs'], 15_000);
  if (result.status !== 0 || result.error) return null;
  return parseHeadReflog(result.stdout);
}

/**
 * `transitions` must be sorted oldest first. A note in the same second as a checkout is ambiguous and gets no branch. A note older than the first checkout is
 * unresolved, unless `assumeInitial` says the branch left at the first checkout was the one
 * before it.
 */
export function branchAtEpochMs(transitions: BranchTransition[], epochMs: number, assumeInitial = false): string | null {
  const seconds = Math.floor(epochMs / 1000);
  let found: string | null = assumeInitial && transitions.length > 0 ? transitions[0].fromBranch : null;
  for (const transition of transitions) {
    if (transition.atEpochSeconds > seconds) break;
    // The reflog has second precision: a note in the same second as a checkout could be on either side of it.
    if (transition.atEpochSeconds === seconds) return null;
    found = transition.toBranch;
  }
  return cleanBranch(found);
}

function headChangedAfter(cwd: string, epochMs: number): boolean {
  const gitDir = gitDirFor(cwd);
  if (!gitDir) return false;
  try {
    return statSync(path.join(gitDir, 'HEAD')).mtimeMs > epochMs;
  } catch {
    return false;
  }
}

/** The branch checked out when something happened, which is not the current one if HEAD has moved since. */
export async function branchAtTime(cwd: string | null | undefined, epochMs: number): Promise<string | null> {
  if (!cwd || !path.isAbsolute(cwd)) return null;
  // Judge the checkout as it was when the event happened, not when the note is processed.
  if (!headChangedAfter(cwd, epochMs)) return currentBranch(cwd, epochMs);
  const gitDir = gitDirFor(cwd);
  if (!gitDir || !headActive(gitDir, epochMs)) return null;
  return branchAtEpochMs((await readHeadReflog(cwd)) ?? [], epochMs, true);
}

const DEFAULT_BRANCH_CANDIDATES = ['main', 'master', 'trunk', 'develop'];

async function branchExists(cwd: string, ref: string): Promise<boolean> {
  const result = await gitRun(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`], BRANCH_GIT_TIMEOUT_MS * 3);
  return result.status === 0;
}

export async function defaultBranch(cwd: string): Promise<string | null> {
  const remoteHead = await gitRun(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], BRANCH_GIT_TIMEOUT_MS * 3);
  if (remoteHead.status === 0 && remoteHead.stdout.startsWith('origin/')) {
    const name = remoteHead.stdout.slice('origin/'.length);
    if (await branchExists(cwd, name)) return name;
  }
  for (const candidate of DEFAULT_BRANCH_CANDIDATES) {
    if (await branchExists(cwd, candidate)) return candidate;
  }
  return null;
}

async function refSha(cwd: string, ref: string): Promise<string | null> {
  const result = await gitRun(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`], BRANCH_GIT_TIMEOUT_MS * 3);
  return result.status === 0 && result.stdout ? result.stdout : null;
}

async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  const result = await gitRun(cwd, ['merge-base', '--is-ancestor', ancestor, descendant], BRANCH_GIT_TIMEOUT_MS * 3);
  return result.status === 0 && !result.error;
}

const FIRST_PARENT_WINDOW = '5000';

/**
 * True only on positive evidence that the branch's own work reached `base`: the branch tip is in base,
 * the branch has moved since it was created (its reflog starts at a different commit, so a new branch
 * made at an already merged commit does not count), and either a merge commit on base's first-parent
 * line took the tip in as a second parent, or the branch was fast-forwarded in. A branch that merely
 * sits behind base, and a branch whose reflog is gone, are not merged.
 */
async function ownWorkIsIn(cwd: string, branch: string, tipSha: string, base: string, shouldStop: () => boolean): Promise<boolean | null> {
  if (!(await isAncestor(cwd, tipSha, `refs/heads/${base}`))) return false;
  if (shouldStop()) return null;
  const reflog = await gitRun(cwd, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`], BRANCH_GIT_TIMEOUT_MS * 3);
  const shas = reflog.status === 0 ? reflog.stdout.split('\n').map(line => line.trim()).filter(Boolean) : [];
  if (shas.length > 0 && tipSha === shas[shas.length - 1]) return false;
  if (shouldStop()) return null;
  const merges = await gitRun(cwd, ['rev-list', '--first-parent', '--merges', '--parents', '-n', FIRST_PARENT_WINDOW, `refs/heads/${base}`], 5_000);
  if (merges.status === 0 && merges.stdout.split('\n').some(line => line.trim().split(' ').slice(2).includes(tipSha))) return true;
  return shas.length > 0;
}

/** Local branch names, or null when git could not list them. */
export async function localBranches(cwd: string): Promise<string[] | null> {
  if (!(await gitAvailable())) return null;
  const result = await gitRun(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], 5_000);
  if (result.status !== 0 || result.error) return null;
  return result.stdout.split('\n').map(line => line.trim()).filter(Boolean);
}

/** Who the repository is: its remote url when it has one, else its top-level folder. Null outside git. */
export async function repoIdentity(cwd: string): Promise<string | null> {
  if (!(await gitAvailable())) return null;
  const common = await gitRun(cwd, ['rev-parse', '--git-common-dir'], BRANCH_GIT_TIMEOUT_MS * 3);
  if (common.status !== 0 || !common.stdout) return null;
  const remote = await gitRun(cwd, ['config', '--get', 'remote.origin.url'], BRANCH_GIT_TIMEOUT_MS * 3);
  const url = remote.status === 0 ? remote.stdout.trim() : '';
  if (url) return `remote:${url}`;
  // Every linked worktree of a repository shares one common git directory.
  const commonDir = path.resolve(cwd, common.stdout);
  try {
    return `path:${realpathSync(commonDir)}`;
  } catch {
    return `path:${commonDir}`;
  }
}

/** Local branches whose own commits are in the default branch, checked only for the names asked about. */
export async function mergedBranches(cwd: string, only?: string[], shouldStop: () => boolean = () => false): Promise<{ defaultBranch: string; merged: string[] } | null> {
  if (!(await gitAvailable())) return null;
  const base = await defaultBranch(cwd);
  if (!base) return null;
  const merged: string[] = [];
  for (const name of only ?? (await localBranches(cwd)) ?? []) {
    if (shouldStop()) return null;
    if (name === base) continue;
    const sha = await refSha(cwd, name);
    if (!sha) continue;
    const own = await ownWorkIsIn(cwd, name, sha, base, shouldStop);
    if (own === null) return null;
    if (own) merged.push(name);
  }
  return { defaultBranch: base, merged };
}

const BRANCH_DIR_SCAN_LIMIT = 200;

/**
 * Changes whenever what decides "merged" or "gone" changes: the packed refs, the default branch
 * (the one origin/HEAD names, else the usual candidates) and the folders that hold loose branch
 * refs, whose modification time moves when a branch is created or deleted. No git process runs.
 */
export function mergeStateToken(cwd: string | null | undefined): string | null {
  if (!cwd || !path.isAbsolute(cwd)) return null;
  const gitDir = gitDirFor(cwd);
  if (!gitDir) return null;
  const stamp = (file: string): string => {
    try {
      return String(Math.trunc(statSync(file).mtimeMs));
    } catch {
      return '-';
    }
  };
  const common = (() => {
    try {
      const pointer = readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
      return path.resolve(gitDir, pointer);
    } catch {
      return gitDir;
    }
  })();
  const heads = path.join(common, 'refs', 'heads');
  const defaults = new Set<string>(DEFAULT_BRANCH_CANDIDATES);
  try {
    const originHead = readFileSync(path.join(common, 'refs', 'remotes', 'origin', 'HEAD'), 'utf8').trim();
    const named = /^ref:\s*refs\/remotes\/origin\/(.+)$/.exec(originHead)?.[1];
    if (named) defaults.add(named);
  } catch {
  }
  const folders: string[] = [heads];
  for (let next = 0; next < folders.length && folders.length < BRANCH_DIR_SCAN_LIMIT; next++) {
    try {
      for (const entry of readdirSync(folders[next], { withFileTypes: true })) {
        if (entry.isDirectory() && folders.length < BRANCH_DIR_SCAN_LIMIT) folders.push(path.join(folders[next], entry.name));
      }
    } catch {
    }
  }
  return [
    stamp(path.join(common, 'packed-refs')),
    stamp(path.join(common, 'refs', 'remotes', 'origin', 'HEAD')),
    ...[...defaults].map(name => stamp(path.join(heads, name))),
    ...folders.map(stamp),
  ].join('.');
}
