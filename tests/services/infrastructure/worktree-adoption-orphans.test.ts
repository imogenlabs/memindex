import { afterAll, afterEach, describe, expect, it, mock } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import * as realChromaMcpManager from '../../../src/services/sync/ChromaMcpManager.js';

const realChromaMcpManagerSnapshot = { ...realChromaMcpManager };

mock.module('../../../src/services/sync/ChromaMcpManager.js', () => ({
  ChromaMcpManager: {
    getInstance: () => ({
      callTool: async () => ({})
    })
  }
}));

import { adoptMergedWorktrees, adoptMergedWorktreesForAllKnownRepos } from '../../../src/services/infrastructure/WorktreeAdoption.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

let tempRoot: string | undefined;

afterEach(() => {
  if (tempRoot) {
    try { rmSync(tempRoot, { recursive: true, force: true }); } catch {}
  }
  tempRoot = undefined;
});

afterAll(() => {
  mock.module('../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpManagerSnapshot);
});

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });
}

function initRepo(repo: string): void {
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(path.join(repo, 'README.md'), 'base\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-m', 'base');
}

function seedObservation(
  store: SessionStore,
  memorySessionId: string,
  project: string,
  createdAtEpoch = 1_700_000_000_000
): number {
  const result = store.importObservation({
    memory_session_id: memorySessionId,
    project,
    text: 'worktree work',
    type: 'discovery',
    title: `work in ${project}`,
    subtitle: null,
    facts: null,
    narrative: null,
    concepts: null,
    files_read: null,
    files_modified: null,
    prompt_number: 1,
    discovery_tokens: 0,
    created_at: new Date(createdAtEpoch).toISOString(),
    created_at_epoch: createdAtEpoch,
  });
  return result.id;
}

function seedSession(store: SessionStore, contentId: string, project: string, memoryId: string): void {
  const sessionDbId = store.createSDKSession(contentId, project, 'prompt');
  store.ensureMemorySessionIdRegistered(sessionDbId, memoryId);
}

function seedSessionWithCheckout(
  store: SessionStore,
  contentId: string,
  project: string,
  memoryId: string,
  checkout: string,
  keySource: 'path' | 'git-remote' | 'environment' = 'path'
): void {
  const sessionDbId = store.createSDKSession(contentId, project, 'prompt');
  store.ensureMemorySessionIdRegistered(sessionDbId, memoryId);
  store.setSessionCwd(sessionDbId, checkout, keySource);
}

function mergedInto(dbPath: string, obsId: number): string | null {
  const verify = new SessionStore(dbPath);
  const row = verify.db.prepare(
    'SELECT merged_into_project FROM observations WHERE id = ?'
  ).get(obsId) as { merged_into_project: string | null };
  verify.close();
  return row.merged_into_project;
}

/** The projects of every remap_project op queued for cloud sync. */
function remappedProjects(dbPath: string): string[] {
  const verify = new SessionStore(dbPath);
  const ops = (verify.db.prepare('SELECT body FROM sync_outbox').all() as Array<{ body: string }>)
    .map(op => JSON.parse(op.body))
    .filter(op => op.op === 'remap_project');
  verify.close();
  return ops.map(op => op.where.project);
}

describe('orphaned worktree adoption (#2864)', () => {
  it('adopts observations whose worktree directory no longer exists', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'parent-repo');
    const worktree = path.join(tempRoot, 'gone-wt');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    git(mainRepo, 'worktree', 'add', '-b', 'gone', worktree);
    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-gone', 'parent-repo/gone-wt', 'memory-gone');
    const obsId = seedObservation(store, 'memory-gone', 'parent-repo/gone-wt');
    store.close();

    git(mainRepo, 'worktree', 'remove', '--force', worktree);
    git(mainRepo, 'worktree', 'prune');

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.adoptedObservations).toBe(1);
    expect(mergedInto(dbPath, obsId)).toBe('parent-repo');
  }, 30_000);

  it('reports which orphans it adopted rather than folding them silently', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'parent-repo');
    const worktree = path.join(tempRoot, 'reported-wt');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    git(mainRepo, 'worktree', 'add', '-b', 'reported', worktree);
    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-reported', 'parent-repo/reported-wt', 'memory-reported');
    seedObservation(store, 'memory-reported', 'parent-repo/reported-wt');
    store.close();

    git(mainRepo, 'worktree', 'remove', '--force', worktree);
    git(mainRepo, 'worktree', 'prune');

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.orphanedWorktrees).toEqual(['parent-repo/reported-wt']);
  }, 30_000);

  it('still collects Chroma targets for an already-adopted orphan', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'parent-repo');
    const worktree = path.join(tempRoot, 'retry-wt');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    git(mainRepo, 'worktree', 'add', '-b', 'retry', worktree);
    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-retry', 'parent-repo/retry-wt', 'memory-retry');
    seedObservation(store, 'memory-retry', 'parent-repo/retry-wt');
    store.close();

    git(mainRepo, 'worktree', 'remove', '--force', worktree);
    git(mainRepo, 'worktree', 'prune');

    const first = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });
    expect(first.adoptedObservations).toBe(1);
    expect(first.chromaUpdates).toBe(1);
    expect(first.orphanedWorktrees).toEqual(['parent-repo/retry-wt']);

    const second = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });
    expect(second.adoptedObservations).toBe(0);
    expect(second.chromaUpdates).toBe(1);
    expect(second.orphanedWorktrees).toEqual([]);
  }, 30_000);

  it('adopts an orphan even when its branch was never merged', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'parent-repo');
    const worktree = path.join(tempRoot, 'abandoned-wt');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    git(mainRepo, 'worktree', 'add', '-b', 'abandoned', worktree);
    writeFileSync(path.join(worktree, 'unmerged.txt'), 'never merged\n');
    git(worktree, 'add', 'unmerged.txt');
    git(worktree, 'commit', '-m', 'unmerged work');

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-abandoned', 'parent-repo/abandoned-wt', 'memory-abandoned');
    const obsId = seedObservation(store, 'memory-abandoned', 'parent-repo/abandoned-wt');
    store.close();

    git(mainRepo, 'worktree', 'remove', '--force', worktree);
    git(mainRepo, 'worktree', 'prune');

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.adoptedObservations).toBe(1);
    expect(mergedInto(dbPath, obsId)).toBe('parent-repo');
  }, 30_000);

  it('adopts a deeper composite key whose checkout is gone', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'parent-repo');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-nested', 'parent-repo/vendor/shared', 'memory-nested');
    const obsId = seedObservation(store, 'memory-nested', 'parent-repo/vendor/shared');
    store.close();

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.orphanedWorktrees).toEqual(['parent-repo/vendor/shared']);
    expect(mergedInto(dbPath, obsId)).toBe('parent-repo');
  }, 30_000);

  it('leaves a live worktree with an unmerged branch alone', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'parent-repo');
    const worktree = path.join(tempRoot, 'live-wt');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    git(mainRepo, 'worktree', 'add', '-b', 'in-flight', worktree);
    writeFileSync(path.join(worktree, 'wip.txt'), 'work in progress\n');
    git(worktree, 'add', 'wip.txt');
    git(worktree, 'commit', '-m', 'wip');

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-live', 'parent-repo/live-wt', 'memory-live');
    const obsId = seedObservation(store, 'memory-live', 'parent-repo/live-wt');
    store.close();

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.adoptedObservations).toBe(0);
    expect(mergedInto(dbPath, obsId)).toBeNull();
  }, 30_000);

  it('does not treat a same-prefix sibling project as an orphan of the parent', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'my_app');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-other', 'myXapp/some-wt', 'memory-other');
    const foreignObsId = seedObservation(store, 'memory-other', 'myXapp/some-wt');
    store.close();

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.adoptedObservations).toBe(0);
    expect(mergedInto(dbPath, foreignObsId)).toBeNull();
  }, 30_000);

  it('adopts a deleted worktree whose sessions recorded their checkout', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'parent-repo');
    const worktree = path.join(tempRoot, 'recorded-wt');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);
    git(mainRepo, 'worktree', 'add', '-b', 'recorded', worktree);

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSessionWithCheckout(store, 'content-recorded', 'parent-repo/recorded-wt', 'memory-recorded', worktree);
    const obsId = seedObservation(store, 'memory-recorded', 'parent-repo/recorded-wt');
    store.close();

    git(mainRepo, 'worktree', 'remove', '--force', worktree);
    git(mainRepo, 'worktree', 'prune');

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.orphanedWorktrees).toEqual(['parent-repo/recorded-wt']);
    expect(mergedInto(dbPath, obsId)).toBe('parent-repo');
  }, 30_000);

  it('leaves another repository\'s git-remote slug alone when a repository here is named after its org', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2827-orphan-'));
    const orgNamedRepo = path.join(tempRoot, 'acme');
    const apiRepo = path.join(tempRoot, 'api');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(orgNamedRepo);
    initRepo(apiRepo);
    git(apiRepo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');

    const savedNameSource = process.env.MEMINDEX_PROJECT_NAME_SOURCE;
    process.env.MEMINDEX_PROJECT_NAME_SOURCE = 'git-remote';
    try {
      const dbPath = path.join(dataDirectory, 'memindex.db');
      const store = new SessionStore(dbPath);
      seedSessionWithCheckout(store, 'content-api', 'acme/api', 'memory-api', apiRepo);
      const apiObsId = seedObservation(store, 'memory-api', 'acme/api');
      store.close();

      const result = await adoptMergedWorktrees({ repoPath: orgNamedRepo, dataDirectory });

      expect(result.parentProject).toBe('acme');
      expect(result.orphanedWorktrees).toEqual([]);
      expect(mergedInto(dbPath, apiObsId)).toBeNull();
    } finally {
      if (savedNameSource === undefined) delete process.env.MEMINDEX_PROJECT_NAME_SOURCE;
      else process.env.MEMINDEX_PROJECT_NAME_SOURCE = savedNameSource;
    }
  }, 30_000);

  it('folds a deleted worktree\'s folder-based rows into the repository in git-remote mode', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2827-orphan-'));
    const mainRepo = path.join(tempRoot, 'widgets');
    const worktree = path.join(tempRoot, 'widgets-feature');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);
    git(mainRepo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    git(mainRepo, 'worktree', 'add', '-b', 'feature', worktree);

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSessionWithCheckout(store, 'content-pre', 'widgets/widgets-feature', 'memory-pre', worktree);
    const preSwitchObsId = seedObservation(store, 'memory-pre', 'widgets/widgets-feature');
    seedSessionWithCheckout(store, 'content-slug', 'acme/widgets', 'memory-slug', mainRepo);
    const slugObsId = seedObservation(store, 'memory-slug', 'acme/widgets');
    store.close();

    git(mainRepo, 'worktree', 'remove', '--force', worktree);
    git(mainRepo, 'worktree', 'prune');

    const savedNameSource = process.env.MEMINDEX_PROJECT_NAME_SOURCE;
    process.env.MEMINDEX_PROJECT_NAME_SOURCE = 'git-remote';
    try {
      const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

      expect(result.parentProject).toBe('widgets');
      expect(result.orphanedWorktrees).toEqual(['widgets/widgets-feature']);
      expect(mergedInto(dbPath, preSwitchObsId)).toBe('widgets');
      expect(mergedInto(dbPath, slugObsId)).toBeNull();
    } finally {
      if (savedNameSource === undefined) delete process.env.MEMINDEX_PROJECT_NAME_SOURCE;
      else process.env.MEMINDEX_PROJECT_NAME_SOURCE = savedNameSource;
    }
  }, 30_000);

  it('never adopts the key the repository itself writes under git-remote naming', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2827-orphan-'));
    const mainRepo = path.join(tempRoot, 'acme');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);
    git(mainRepo, 'remote', 'add', 'origin', 'https://github.com/acme/acme.git');

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSessionWithCheckout(store, 'content-own', 'acme/acme', 'memory-own', mainRepo);
    const ownObsId = seedObservation(store, 'memory-own', 'acme/acme');
    store.close();

    const savedNameSource = process.env.MEMINDEX_PROJECT_NAME_SOURCE;
    process.env.MEMINDEX_PROJECT_NAME_SOURCE = 'git-remote';
    try {
      const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

      expect(result.orphanedWorktrees).toEqual([]);
      expect(mergedInto(dbPath, ownObsId)).toBeNull();
    } finally {
      if (savedNameSource === undefined) delete process.env.MEMINDEX_PROJECT_NAME_SOURCE;
      else process.env.MEMINDEX_PROJECT_NAME_SOURCE = savedNameSource;
    }
  }, 30_000);

  it('leaves a key holding only rows synced from another device to that device', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2827-orphan-'));
    const mainRepo = path.join(tempRoot, 'acme');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-replica', 'acme/web', 'memory-replica');
    const replicaObsId = seedObservation(store, 'memory-replica', 'acme/web');
    store.db
      .prepare("UPDATE observations SET origin_device_id = 'other-device', origin_local_id = ? WHERE id = ?")
      .run(String(replicaObsId), replicaObsId);
    seedSession(store, 'content-legacy', 'acme/old-wt', 'memory-legacy');
    const legacyObsId = seedObservation(store, 'memory-legacy', 'acme/old-wt');
    store.close();

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.orphanedWorktrees).toEqual(['acme/old-wt']);
    expect(mergedInto(dbPath, replicaObsId)).toBeNull();
    expect(mergedInto(dbPath, legacyObsId)).toBe('acme');
  }, 30_000);

  it('folds a live Codex worktree\'s pre-collapse rows into the repo without touching the repo\'s own rows', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'app');
    const codexWorktree = path.join(tempRoot, 'codex', 'worktrees', 'c3d4', 'app');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    mkdirSync(path.dirname(codexWorktree), { recursive: true });
    initRepo(mainRepo);
    git(mainRepo, 'worktree', 'add', '-b', 'codex-live', codexWorktree);

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSessionWithCheckout(store, 'content-doubled', 'app/app', 'memory-doubled', codexWorktree);
    const doubledObsId = seedObservation(store, 'memory-doubled', 'app/app');
    seedSession(store, 'content-repo', 'app', 'memory-repo');
    const repoObsId = seedObservation(store, 'memory-repo', 'app');
    store.close();

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.orphanedWorktrees).toEqual(['app/app']);
    expect(mergedInto(dbPath, doubledObsId)).toBe('app');
    expect(mergedInto(dbPath, repoObsId)).toBeNull();

    const verify = new SessionStore(dbPath);
    const ops = (verify.db.prepare('SELECT body FROM sync_outbox').all() as Array<{ body: string }>)
      .map(op => JSON.parse(op.body))
      .filter(op => op.op === 'remap_project');
    verify.close();
    expect(ops.map(op => op.where.project)).toEqual(['app/app']);
  }, 30_000);

  it('adopts a deleted Codex worktree keyed <repo>/<repo> and queues the remap for sync', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-2864-orphan-'));
    const mainRepo = path.join(tempRoot, 'app');
    const codexWorktree = path.join(tempRoot, 'codex', 'worktrees', 'a1b2', 'app');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    mkdirSync(path.dirname(codexWorktree), { recursive: true });
    initRepo(mainRepo);

    git(mainRepo, 'worktree', 'add', '-b', 'codex-task', codexWorktree);
    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-codex', 'app/app', 'memory-codex');
    const obsId = seedObservation(store, 'memory-codex', 'app/app');
    store.close();

    git(mainRepo, 'worktree', 'remove', '--force', codexWorktree);
    git(mainRepo, 'worktree', 'prune');

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.orphanedWorktrees).toEqual(['app/app']);
    expect(result.adoptedObservations).toBe(1);
    expect(mergedInto(dbPath, obsId)).toBe('app');

    const verify = new SessionStore(dbPath);
    const project = verify.db.prepare('SELECT project FROM observations WHERE id = ?').get(obsId) as { project: string };
    const ops = (verify.db.prepare('SELECT body FROM sync_outbox').all() as Array<{ body: string }>)
      .map(op => JSON.parse(op.body));
    verify.close();

    expect(project.project).toBe('app/app');
    expect(ops).toContainEqual({
      op: 'remap_project',
      where: { project: 'app/app', merged_into_project_is_null: true },
      fields: { merged_into_project: 'app' },
    });
  }, 30_000);
});

describe('adoption only trusts a gone checkout for folder-derived keys (gate P1-2)', () => {
  for (const keySource of ['git-remote', 'environment'] as const) {
    it(`leaves a deleted clone's ${keySource} key alone, stamps nothing and queues no remap`, async () => {
      tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-gate-p12-'));
      const orgNamedRepo = path.join(tempRoot, 'acme');
      const apiClone = path.join(tempRoot, 'api');
      const dataDirectory = path.join(tempRoot, 'data');
      mkdirSync(dataDirectory, { recursive: true });
      initRepo(orgNamedRepo);
      initRepo(apiClone);
      git(apiClone, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');

      const dbPath = path.join(dataDirectory, 'memindex.db');
      const store = new SessionStore(dbPath);
      seedSessionWithCheckout(store, 'content-acme', 'acme', 'memory-acme', orgNamedRepo, 'path');
      seedObservation(store, 'memory-acme', 'acme', Date.now());
      seedSessionWithCheckout(store, 'content-api', 'acme/api', 'memory-api', apiClone, keySource);
      const apiObsId = seedObservation(store, 'memory-api', 'acme/api', Date.now());
      store.close();

      rmSync(apiClone, { recursive: true, force: true });

      await adoptMergedWorktreesForAllKnownRepos({ dataDirectory });

      expect(mergedInto(dbPath, apiObsId)).toBeNull();
      expect(remappedProjects(dbPath)).toEqual([]);
    }, 30_000);
  }

  it('still folds a deleted worktree whose key was folder-derived', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-gate-p12-'));
    const mainRepo = path.join(tempRoot, 'acme');
    const worktree = path.join(tempRoot, 'api');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);
    git(mainRepo, 'worktree', 'add', '-b', 'api-work', worktree);

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSessionWithCheckout(store, 'content-acme', 'acme', 'memory-acme', mainRepo, 'path');
    seedSessionWithCheckout(store, 'content-wt', 'acme/api', 'memory-wt', worktree, 'path');
    const worktreeObsId = seedObservation(store, 'memory-wt', 'acme/api', Date.now());
    store.close();

    git(mainRepo, 'worktree', 'remove', '--force', worktree);
    git(mainRepo, 'worktree', 'prune');

    await adoptMergedWorktreesForAllKnownRepos({ dataDirectory });

    expect(mergedInto(dbPath, worktreeObsId)).toBe('acme');
    expect(remappedProjects(dbPath)).toEqual(['acme/api']);
  }, 30_000);

  it('folds keys without a recorded checkout only when their rows predate checkout recording', async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), 'memindex-gate-p12-'));
    const mainRepo = path.join(tempRoot, 'acme');
    const dataDirectory = path.join(tempRoot, 'data');
    mkdirSync(dataDirectory, { recursive: true });
    initRepo(mainRepo);

    const dbPath = path.join(dataDirectory, 'memindex.db');
    const store = new SessionStore(dbPath);
    seedSession(store, 'content-recent', 'acme/imported', 'memory-recent');
    const recentObsId = seedObservation(store, 'memory-recent', 'acme/imported', Date.now());
    seedSession(store, 'content-legacy', 'acme/old-wt', 'memory-legacy');
    const legacyObsId = seedObservation(store, 'memory-legacy', 'acme/old-wt');
    store.close();

    const result = await adoptMergedWorktrees({ repoPath: mainRepo, dataDirectory });

    expect(result.orphanedWorktrees).toEqual(['acme/old-wt']);
    expect(mergedInto(dbPath, recentObsId)).toBeNull();
    expect(mergedInto(dbPath, legacyObsId)).toBe('acme');
  }, 30_000);
});
