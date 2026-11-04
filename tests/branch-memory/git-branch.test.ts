import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  branchAtEpochMs,
  branchAtTime,
  clearBranchCache,
  currentBranch,
  mergedBranches,
  parseHeadFile,
  parseHeadReflog,
  readHeadReflog,
} from '../../src/shared/git-branch.js';

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

describe('parseHeadFile', () => {
  it('reads a branch name, a detached sha, and nothing else', () => {
    expect(parseHeadFile('ref: refs/heads/feature/payment\n')).toBe('feature/payment');
    expect(parseHeadFile('0123456789abcdef0123456789abcdef01234567\n')).toBe('0123456');
    expect(parseHeadFile('ref: refs/remotes/origin/main')).toBeUndefined();
    expect(parseHeadFile('garbage')).toBeUndefined();
  });
});

describe('parseHeadReflog order', () => {
  it('puts same-second checkouts in the order they happened, so the last one wins', () => {
    const raw = [
      'HEAD@{1700000100}|checkout: moving from b to c',
      'HEAD@{1700000100}|checkout: moving from a to b',
    ].join('\n');
    const transitions = parseHeadReflog(raw);
    expect(transitions.map(transition => transition.toBranch)).toEqual(['b', 'c']);
    expect(branchAtEpochMs(transitions, 1_700_000_200_000)).toBe('c');
  });
});

describe('parseHeadReflog commit ids', () => {
  it('shortens a commit id the way a detached HEAD is named', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const raw = `HEAD@{1700000100}|checkout: moving from main to ${sha}\nHEAD@{1700000200}|checkout: moving from ${sha} to main`;
    expect(parseHeadReflog(raw)).toEqual([
      { atEpochSeconds: 1700000100, fromBranch: 'main', toBranch: '0123456' },
      { atEpochSeconds: 1700000200, fromBranch: '0123456', toBranch: 'main' },
    ]);
  });
});

describe('parseHeadReflog and branchAtEpochMs', () => {
  const raw = [
    'HEAD@{1700000300}|checkout: moving from feature/pay to main',
    'HEAD@{1700000200}|commit: add form',
    'HEAD@{1700000100}|checkout: moving from main to feature/pay',
  ].join('\n');

  it('keeps only checkouts, oldest first', () => {
    expect(parseHeadReflog(raw)).toEqual([
      { atEpochSeconds: 1700000100, fromBranch: 'main', toBranch: 'feature/pay' },
      { atEpochSeconds: 1700000300, fromBranch: 'feature/pay', toBranch: 'main' },
    ]);
  });

  it('matches a note in milliseconds against reflog seconds', () => {
    const transitions = parseHeadReflog(raw);
    expect(branchAtEpochMs(transitions, 1_700_000_050_000)).toBeNull();
    expect(branchAtEpochMs(transitions, 1_700_000_050_000, true)).toBe('main');
    expect(branchAtEpochMs(transitions, 1_700_000_150_000)).toBe('feature/pay');
    expect(branchAtEpochMs(transitions, 1_700_000_299_999)).toBe('feature/pay');
    expect(branchAtEpochMs(transitions, 1_700_000_300_000)).toBe('main');
    expect(branchAtEpochMs([], 1_700_000_300_000)).toBeNull();
  });
});

describe('with a real repository', () => {
  let root: string;
  let repo: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'branch-memory-git-')));
    repo = join(root, 'shop');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'a');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => clearBranchCache());

  it('names the checked-out branch, from a subfolder too', () => {
    mkdirSync(join(repo, 'src'), { recursive: true });
    expect(currentBranch(repo)).toBe('main');
    clearBranchCache();
    expect(currentBranch(join(repo, 'src'))).toBe('main');
  });

  it('follows a checkout at once, so a long-running worker never reports the previous branch', () => {
    git(repo, 'checkout', '-q', '-b', 'feature/payment');
    expect(currentBranch(repo)).toBe('feature/payment');
    git(repo, 'checkout', '-q', 'main');
    expect(currentBranch(repo)).toBe('main');
  });

  it('gives the short sha on a detached HEAD', () => {
    const sha = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '--detach');
    expect(currentBranch(repo)).toBe(sha.slice(0, 7));
    git(repo, 'checkout', '-q', 'main');
  });

  it('is null outside git and for a relative path', () => {
    const plain = join(root, 'plain');
    mkdirSync(plain);
    expect(currentBranch(plain)).toBeNull();
    expect(currentBranch('relative/path')).toBeNull();
    expect(currentBranch(null)).toBeNull();
  });

  it('reads a linked worktree through its .git file', () => {
    const tree = join(root, 'shop-tree');
    git(repo, 'worktree', 'add', '-q', '-b', 'fix/tree', tree);
    expect(currentBranch(tree)).toBe('fix/tree');
  });

  it('names the branch that was checked out when something happened, not the one checked out now', async () => {
    git(repo, 'checkout', '-q', 'main');
    const before = Date.now();
    await Bun.sleep(1500);
    git(repo, 'checkout', '-q', '-b', 'fix/later');
    expect(await branchAtTime(repo, before)).toBe('main');
    expect(await branchAtTime(repo, Date.now())).toBe('fix/later');
    git(repo, 'checkout', '-q', 'main');
  });

  it('reads the checkout history from the reflog', async () => {
    const transitions = await readHeadReflog(repo);
    expect(transitions.map(transition => transition.toBranch)).toContain('feature/payment');
    expect(await readHeadReflog(join(root, 'plain'))).toEqual([]);
  });

  it('lists merged branches that carry their own work, and skips an untouched branch even after the default branch moves on', async () => {
    git(repo, 'checkout', '-q', '-b', 'feature/done');
    writeFileSync(join(repo, 'b.txt'), 'b');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'work');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--no-edit', 'feature/done');
    git(repo, 'branch', 'feature/fresh');
    writeFileSync(join(repo, 'c.txt'), 'c');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'main moves on');

    const result = await mergedBranches(repo);
    expect(result?.defaultBranch).toBe('main');
    expect(result?.merged).toContain('feature/done');
    expect(result?.merged).not.toContain('feature/fresh');
    expect(result?.merged).not.toContain('main');

    const onlyPinned = await mergedBranches(repo, ['feature/done', 'feature/fresh']);
    expect(onlyPinned?.merged).toEqual(['feature/done']);
    expect((await mergedBranches(repo, ['fix/unrelated']))?.merged).toEqual([]);
  });
});
