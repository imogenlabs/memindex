import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { currentBranch, clearBranchCache, branchAtTime } from '../../src/shared/git-branch.js';
import { hookEventBranch, noteBranchFor } from '../../src/shared/event-branch.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../src/shared/paths.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { readBranchPanel, readNoteBranches } from '../../src/services/context/BranchContext.js';
import { rankByBranch } from '../../src/shared/branch-rank.js';
import { panelTitle, renderPanelStats } from '../../src/services/context/sections/BranchPanelRenderer.js';
import { renderTerminalPanel } from '../../src/services/context/sections/TerminalPanelRenderer.js';

const DAY = 86_400_000;
let root: string;
let repo: string;
let now: number;
let oldAge: string | undefined;
let settingsBefore: string;

function git(...args: string[]): string {
  const result = Bun.spawnSync(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_COMMITTER_DATE: new Date(now - 15 * DAY).toISOString() },
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

beforeEach(() => {
  now = Date.now();
  root = mkdtempSync(join(tmpdir(), 'active-branch-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'first');
  oldAge = process.env.MEMINDEX_BRANCH_ACTIVE_DAYS;
  delete process.env.MEMINDEX_BRANCH_ACTIVE_DAYS;
  // The test runner points this settings file at a disposable data directory.
  settingsBefore = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf8') : '{}';
  writeFileSync(USER_SETTINGS_PATH, '{}');
  clearBranchCache();
});

afterEach(() => {
  if (oldAge === undefined) delete process.env.MEMINDEX_BRANCH_ACTIVE_DAYS;
  else process.env.MEMINDEX_BRANCH_ACTIVE_DAYS = oldAge;
  writeFileSync(USER_SETTINGS_PATH, settingsBefore);
  clearBranchCache();
  removeTree(root, tmpdir());
});

describe('active branches', () => {
  it('omits a branch after 14 days without HEAD activity, even with fresh file mtimes', () => {
    expect(currentBranch(repo, now - 2 * DAY)).toBe('main');
    expect(currentBranch(repo, now)).toBeNull();
    expect(hookEventBranch(repo)).toEqual({});
    expect(noteBranchFor(repo)).toBeNull();
  });

  it('MEMINDEX_BRANCH_ACTIVE_DAYS loads from settings and environment overrides it', () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_BRANCH_ACTIVE_DAYS).toBe('14');
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify({ MEMINDEX_BRANCH_ACTIVE_DAYS: '20' }));
    expect(currentBranch(repo, now)).toBe('main');
    process.env.MEMINDEX_BRANCH_ACTIVE_DAYS = '10';
    expect(currentBranch(repo, now)).toBeNull();
  });

  it.each(['', 'invalid', '0', '-1', 'Infinity'])('falls back to 14 days for invalid setting %s', value => {
    process.env.MEMINDEX_BRANCH_ACTIVE_DAYS = value;
    expect(currentBranch(repo, now)).toBeNull();
    expect(currentBranch(repo, now - 2 * DAY)).toBe('main');
  });

  it('expires exactly at the age limit', () => {
    const committedAt = Math.floor((now - 15 * DAY) / 1000) * 1000;
    expect(currentBranch(repo, committedAt + 14 * DAY - 1)).toBe('main');
    expect(currentBranch(repo, committedAt + 14 * DAY)).toBeNull();
  });

  it.each(['commit', 'checkout', 'merge', 'rebase', 'reset'])('counts a recent %s HEAD reflog entry as activity', action => {
    const sha = git('rev-parse', 'HEAD');
    appendFileSync(join(repo, '.git/logs/HEAD'), `${sha} ${sha} Test <test@example.com> ${Math.floor(now / 1000)} +0000\t${action}: moved HEAD\n`);
    expect(currentBranch(repo, now)).toBe('main');
  });

  it('has no branch when the HEAD reflog is absent or malformed', () => {
    unlinkSync(join(repo, '.git/logs/HEAD'));
    expect(currentBranch(repo, now)).toBeNull();
    writeFileSync(join(repo, '.git/logs/HEAD'), 'invalid reflog\n');
    expect(currentBranch(repo, now)).toBeNull();
  });

  it('does not mistake a recent detached checkout for an active branch', async () => {
    git('checkout', '-q', '--detach');
    expect(currentBranch(repo, now - 14 * DAY)).toBeNull();
    expect(hookEventBranch(repo)).toEqual({});
    expect(noteBranchFor(repo)).toBeNull();
    expect(await branchAtTime(repo, now)).toBeNull();
  });

  it('does not revive an inactive historical branch after a later checkout', async () => {
    const eventAt = now - DAY;
    now += 15 * DAY;
    git('checkout', '-q', '-b', 'feature/recent');
    expect(await branchAtTime(repo, eventAt)).toBeNull();
  });

  it('keeps the branch a note was written on when HEAD is detached before the note is processed', async () => {
    const eventAt = now - DAY;
    const sha = git('rev-parse', 'HEAD');
    appendFileSync(join(repo, '.git/logs/HEAD'), `${sha} ${sha} Test <test@example.com> ${Math.floor(eventAt / 1000)} +0000\tcommit: work on main\n`);
    const detach = Bun.spawnSync(['git', 'checkout', '-q', '--detach'], {
      cwd: repo,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_COMMITTER_DATE: new Date(now).toISOString() },
    });
    expect(detach.exitCode).toBe(0);
    expect(await branchAtTime(repo, eventAt)).toBe('main');
    expect(currentBranch(repo, now)).toBeNull();
  });

  it('uses each linked worktree HEAD reflog independently', () => {
    const tree = join(root, 'tree');
    git('worktree', 'add', '-q', '-b', 'feature/tree', tree);
    expect(currentBranch(tree, now)).toBeNull();
    expect(currentBranch(tree, now - 2 * DAY)).toBe('feature/tree');
    expect(currentBranch(repo, now)).toBeNull();
  });

  it('keeps existing tags and uses project-only ranking and panel for a stale checkout', () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('active-test', 'shop', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'active-memory');
      const ids = [null, 'main'].map((branch, index) => store.storeObservation('active-memory', 'shop', {
        type: 'discovery', title: `Saved note ${index}`, subtitle: null, facts: [], narrative: '', concepts: [], files_read: [], files_modified: [],
      }, 1, 0, now, undefined, { branch }).id);
      const branch = currentBranch(repo, now);
      const notes = ids.map((id, i) => ({ id, branch: i ? 'main' : null }));
      expect(rankByBranch(notes, { current: branch, branchOf: note => note.branch }).map(note => note.id)).toEqual(ids);
      const panel = readBranchPanel(store.db, ['shop'], branch)!;
      expect(panelTitle('shop', panel.branch, 'time')).toBe('[memindex] recent context · shop · time');
      expect(renderPanelStats(panel, 'startup', false)[0]).toBe('notes: 2 on project · source: startup');
      const terminal = renderTerminalPanel('shop', [], panel, {}, 'time', 'startup', false);
      expect(terminal).toBe('[memindex] recent context · shop · time');
      expect(readNoteBranches(store.db, ids).get(ids[1])).toBe('main');
    } finally {
      store.close();
    }
  });
});
