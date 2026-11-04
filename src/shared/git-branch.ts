import { existsSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { gitRun, gitRunSync } from '../utils/git-run.js';

export const BRANCH_NAME_MAX_LENGTH = 255;

const BRANCH_CACHE_TTL_MS = 5_000;
const BRANCH_CACHE_MAX_ENTRIES = 200;
const BRANCH_GIT_TIMEOUT_MS = 1_000;
const MAX_PARENT_WALK = 64;
const HEAD_REF_PREFIX = 'ref: refs/heads/';
const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SHORT_SHA_LENGTH = 7;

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
  if (FULL_SHA.test(head)) return head.slice(0, SHORT_SHA_LENGTH);
  return undefined;
}

function branchFromHeadFile(cwd: string): string | null | undefined {
  const gitDir = gitDirFor(cwd);
  if (!gitDir) return null;
  try {
    return parseHeadFile(readFileSync(path.join(gitDir, 'HEAD'), 'utf8'));
  } catch {
    return undefined;
  }
}

function branchFromGit(cwd: string): string | null {
  const named = gitRunSync(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], BRANCH_GIT_TIMEOUT_MS);
  if (named.status !== 0 || !named.stdout) return null;
  if (named.stdout !== 'HEAD') return cleanBranch(named.stdout);
  const detached = gitRunSync(cwd, ['rev-parse', '--short', 'HEAD'], BRANCH_GIT_TIMEOUT_MS);
  return detached.status === 0 ? cleanBranch(detached.stdout) : null;
}

export function currentBranch(cwd: string | null | undefined, now: number = Date.now()): string | null {
  if (!cwd || !path.isAbsolute(cwd)) return null;
  const fromFile = branchFromHeadFile(cwd);
  if (fromFile !== undefined) return fromFile;

  const cached = branchCache.get(cwd);
  if (cached && now - cached.at < BRANCH_CACHE_TTL_MS) return cached.branch;
  const branch = branchFromGit(cwd);
  if (branchCache.size >= BRANCH_CACHE_MAX_ENTRIES) branchCache.clear();
  branchCache.set(cwd, { at: now, branch });
  return branch;
}

export interface BranchTransition {
  atEpochSeconds: number;
  fromBranch: string;
  toBranch: string;
}

const CHECKOUT_SUBJECT = /^checkout: moving from (.+) to (.+)$/;
const COMMIT_ID = /^[0-9a-f]{7,64}$/;

function branchFromReflogName(name: string): string {
  return COMMIT_ID.test(name) ? name.slice(0, SHORT_SHA_LENGTH) : name;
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

export async function readHeadReflog(cwd: string): Promise<BranchTransition[]> {
  if (!gitDirFor(cwd)) return [];
  const result = await gitRun(cwd, ['reflog', 'show', 'HEAD', '--date=unix', '--pretty=format:%gd|%gs'], 15_000);
  if (result.status !== 0) return [];
  return parseHeadReflog(result.stdout);
}

/**
 * `transitions` must be sorted oldest first. A note older than the first checkout is
 * unresolved, unless `assumeInitial` says the branch left at the first checkout was the one
 * before it.
 */
export function branchAtEpochMs(transitions: BranchTransition[], epochMs: number, assumeInitial = false): string | null {
  const seconds = Math.floor(epochMs / 1000);
  let found: string | null = null;
  for (const transition of transitions) {
    if (transition.atEpochSeconds > seconds) break;
    found = transition.toBranch;
  }
  if (found === null && assumeInitial && transitions.length > 0) found = transitions[0].fromBranch;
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
  if (!headChangedAfter(cwd, epochMs)) return currentBranch(cwd);
  return branchAtEpochMs(await readHeadReflog(cwd), epochMs, true);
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

async function hasMovedSinceCreation(cwd: string, branch: string, tipSha: string, baseSha: string | null): Promise<boolean> {
  const reflog = await gitRun(cwd, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`], BRANCH_GIT_TIMEOUT_MS * 3);
  const shas = reflog.status === 0 ? reflog.stdout.split('\n').map(line => line.trim()).filter(Boolean) : [];
  if (shas.length === 0) return tipSha !== baseSha;
  return tipSha !== shas[shas.length - 1];
}

/**
 * Local branches that were merged into the default branch and carry work of their own.
 * A branch cut from the default branch and never committed to is listed by `--merged` too,
 * also after the default branch moves on; it only counts once its tip differs from the
 * commit it was created at.
 */
export async function mergedBranches(cwd: string, only?: string[]): Promise<{ defaultBranch: string; merged: string[] } | null> {
  const base = await defaultBranch(cwd);
  if (!base) return null;
  const listed = await gitRun(cwd, ['branch', '--merged', base, '--format=%(refname:short)'], 5_000);
  if (listed.status !== 0) return null;

  const baseSha = await refSha(cwd, base);
  const merged: string[] = [];
  const wanted = only ? new Set(only) : null;
  for (const name of listed.stdout.split('\n').map(line => line.trim()).filter(Boolean)) {
    if (name === base || (wanted && !wanted.has(name))) continue;
    const sha = await refSha(cwd, name);
    if (!sha || !(await hasMovedSinceCreation(cwd, name, sha, baseSha))) continue;
    merged.push(name);
  }
  return { defaultBranch: base, merged };
}
