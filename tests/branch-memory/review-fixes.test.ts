import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LATEST_SCHEMA_VERSION } from '../../src/services/sqlite/connection.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { addPin, listPinnedNotes } from '../../src/services/sqlite/branch-memory.js';
import { promoteMergedBranchPins, resetPromotionCache } from '../../src/services/worker/branch-promotion.js';
import { repoIdentity, resetGitAvailability } from '../../src/shared/git-branch.js';
import { contextCacheKeys, contextCacheVariantId } from '../../src/shared/context-cache.js';
import { sendBranchToHosting } from '../../src/shared/event-branch.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ServerClient } from '../../src/services/hooks/server-client.js';

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

const migrationScript = `
  import { Database } from 'bun:sqlite';
  import { readdirSync, existsSync } from 'fs';
  import { LATEST_SCHEMA_VERSION } from '../../src/services/sqlite/connection.js';
import { SessionStore } from './src/services/sqlite/SessionStore.ts';
  const dir = process.env.MEMINDEX_DATA_DIR;
  const file = dir + '/memindex.db';
  const first = new SessionStore(file);
  first.db.run('DROP TABLE memory_pins');
  first.db.run('DROP TABLE branch_backfill_checkouts');
  first.db.run('DELETE FROM schema_versions WHERE version IN (67, 68)');
  first.db.run('PRAGMA user_version = 66');
  first.db.run('CREATE INDEX memory_pins ON observations(id)');
  first.close();

  const read = () => {
    const raw = new Database(file, { readonly: true });
    const result = {
      stamp: raw.query('PRAGMA user_version').get().user_version,
      versions: raw.query('SELECT version FROM schema_versions WHERE version IN (67, 68)').all().length,
      pinsTable: raw.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'memory_pins'").get().n,
    };
    raw.close();
    return result;
  };

  let failure = null;
  try { new SessionStore(new Database(file)); } catch (error) { failure = String(error.message); }
  const afterFailure = read();
  const snapshots = existsSync(dir + '/snapshots') ? readdirSync(dir + '/snapshots').filter(name => name.endsWith('.db')).length : 0;

  const fixer = new Database(file);
  fixer.run('DROP INDEX memory_pins');
  fixer.close();
  new SessionStore(file).close();
  new SessionStore(file).close();
  console.log(JSON.stringify({ failure, afterFailure, snapshots, afterRepair: read() }));
`;

describe('the v68 migration', () => {
  it('leaves the old stamp and no half-applied steps when a step fails, snapshots first, and completes once the cause is gone', () => {
    const dataDir = mkdtempSync(join(import.meta.dir, '.migration-'));
    try {
      const child = Bun.spawnSync([process.execPath, '-e', migrationScript], {
        cwd: process.cwd(),
        env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: dataDir },
      });
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      const result = JSON.parse(child.stdout.toString().trim().split('\n').pop()!);
      expect(result.failure).toContain('memory_pins');
      expect(result.afterFailure).toEqual({ stamp: 66, versions: 0, pinsTable: 0 });
      expect(result.snapshots).toBeGreaterThanOrEqual(1);
      expect(result.afterRepair).toEqual({ stamp: LATEST_SCHEMA_VERSION, versions: 2, pinsTable: 1 });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 60_000);
});

/** True when this runtime still finds git even with PATH pointing at an empty folder; the no-git checks cannot run then. */
function gitStillReachable(): boolean {
  try {
    return Bun.spawnSync(['git', '--version']).exitCode === 0;
  } catch {
    return false;
  }
}

// A loaded CI runner can take longer than the 1.5 second production budget to run git.
const TEST_BUDGET_MS = 60_000;

async function movedBy(db: Parameters<typeof promoteMergedBranchPins>[0], projects: string[], cwd: string | undefined): Promise<number> {
  return (await promoteMergedBranchPins(db, projects, cwd, TEST_BUDGET_MS)).moved;
}

describe('promoting pins from a session start', () => {
  let root: string;
  let repo: string;
  let elsewhere: string;
  let store: SessionStore;
  let noteId: number;
  let repoId: string;

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'branch-promotion-')));
    repo = join(root, 'shop');
    elsewhere = join(root, 'other');
    for (const dir of [repo, elsewhere]) {
      mkdirSync(dir);
      git(dir, 'init', '-q', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'a');
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', 'first');
    }
    repoId = (await repoIdentity(repo))!;
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  beforeEach(() => {
    resetPromotionCache();
    store = new SessionStore(':memory:');
    const session = store.createSDKSession('c', 'shop', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'm');
    noteId = store.storeObservation('m', 'shop', {
      type: 'decision', title: 'Charge in cents', subtitle: null, facts: [], narrative: 'n', concepts: [], files_read: [], files_modified: [],
    }, 1, 0, 1_000, undefined, { branch: 'feat/pay' }).id;
  });

  afterEach(() => store.close());

  function mergeFeature(): void {
    if (git(repo, 'branch', '--list', 'feat/pay')) return;
    git(repo, 'checkout', '-q', '-b', 'feat/pay');
    writeFileSync(join(repo, 'pay.txt'), 'pay');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'pay work');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'feat/pay');
  }

  it('promotes only from a folder in the pin\'s own repository, and only after a real merge', async () => {
    addPin(store.db, { observationId: noteId, branch: 'feat/pay', repoId });
    expect(await movedBy(store.db, ['shop'], repo)).toBe(0);

    mergeFeature();
    resetPromotionCache();
    expect(await movedBy(store.db, ['shop'], elsewhere)).toBe(0);
    expect(await movedBy(store.db, ['shop'], join(root, 'not-a-repo'))).toBe(0);
    expect(await movedBy(store.db, ['shop'], undefined)).toBe(0);
    expect((await promoteMergedBranchPins(store.db, ['shop'], undefined, TEST_BUDGET_MS)).complete).toBe(false);
    // The first check ran before the branch existed, so the pin is listed as gone until the next check sees it.
    expect(listPinnedNotes(store.db, ['shop'], 'main').map(pin => pin.scope)).toEqual(['orphaned']);

    expect(await movedBy(store.db, ['shop'], repo)).toBe(1);
    const pins = listPinnedNotes(store.db, ['shop'], 'main');
    expect(pins.map(pin => [pin.observationId, pin.scope])).toEqual([[noteId, 'project']]);
  });

  it('flags a pin on a deleted branch as orphaned instead of dropping it', async () => {
    addPin(store.db, { observationId: noteId, branch: 'feat/vanished', repoId });
    resetPromotionCache();
    expect(await movedBy(store.db, ['shop'], repo)).toBe(0);
    const listed = listPinnedNotes(store.db, ['shop'], 'main');
    expect(listed.map(pin => [pin.observationId, pin.scope])).toEqual([[noteId, 'orphaned']]);
  });

  it('checks each project in the repository on its own, even with the same branch names', async () => {
    const session = store.createSDKSession('c2', 'shop-api', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'm2');
    const other = store.storeObservation('m2', 'shop-api', {
      type: 'decision', title: 'API note', subtitle: null, facts: [], narrative: 'n', concepts: [], files_read: [], files_modified: [],
    }, 1, 0, 2_000, undefined, { branch: 'feat/pay' }).id;
    addPin(store.db, { observationId: noteId, branch: 'feat/pay', repoId });
    addPin(store.db, { observationId: other, branch: 'feat/pay', repoId });
    mergeFeature();
    resetPromotionCache();
    expect(await movedBy(store.db, ['shop'], repo)).toBe(1);
    expect(await movedBy(store.db, ['shop-api'], repo)).toBe(1);
  });

  it('does nothing without git, and says nothing', async () => {
    addPin(store.db, { observationId: noteId, branch: 'feat/pay', repoId });
    const oldPath = process.env.PATH;
    const emptyBin = join(root, 'empty-bin');
    mkdirSync(emptyBin, { recursive: true });
    process.env.PATH = emptyBin;
    resetGitAvailability();
    try {
      if (gitStillReachable()) return;
      expect(await promoteMergedBranchPins(store.db, ['shop'], repo, TEST_BUDGET_MS)).toEqual({ moved: 0, complete: true });
    } finally {
      process.env.PATH = oldPath;
      resetGitAvailability();
    }
    expect(listPinnedNotes(store.db, ['shop'], 'feat/pay').map(pin => pin.scope)).toEqual(['branch']);
  });
});

describe('the session-start cache', () => {
  it('is keyed on the merge state, so a merge refreshes the panel and nothing else does', () => {
    const same = contextCacheVariantId(contextCacheKeys(['shop'], 'claude-code', true, '/work/shop', 'main', '1.2.3'));
    expect(contextCacheVariantId(contextCacheKeys(['shop'], 'claude-code', true, '/work/shop', 'main', '1.2.3'))).toBe(same);
    expect(contextCacheVariantId(contextCacheKeys(['shop'], 'claude-code', true, '/work/shop', 'main', '1.2.4'))).not.toBe(same);
    expect(contextCacheVariantId(contextCacheKeys(['shop'], 'claude-code', true, '/work/shop', 'main'))).not.toBe(same);
  });
});

describe('sending branch names to hosting', () => {
  it('is on by default and documented as a setting', () => {
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_SEND_BRANCH_TO_HOSTING).toBe('true');
    expect(sendBranchToHosting({})).toBe(true);
  });

  it('turns off with its own setting, and with branch memory itself', () => {
    expect(sendBranchToHosting({ MEMINDEX_SEND_BRANCH_TO_HOSTING: 'false' })).toBe(false);
    expect(sendBranchToHosting({ MEMINDEX_BRANCH_MEMORY_ENABLED: 'false' })).toBe(false);
  });

  it('does not drop the branch for an error that only mentions it', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        bodies.push((await request.json()) as Record<string, unknown>);
        return Response.json({ error: 'branch name is too long' }, { status: 400 });
      },
    });
    try {
      const client = new ServerClient({ serverBaseUrl: `http://127.0.0.1:${server.port}`, apiKey: 'key' });
      await expect(client.contextObservations({ projectId: 'p', branch: 'feat/x' } as never)).rejects.toThrow('400');
      await expect(client.contextObservations({ projectId: 'p', branch: 'feat/y' } as never)).rejects.toThrow('400');
      expect(bodies.map(body => body.branch)).toEqual(['feat/x', 'feat/y']);
    } finally {
      server.stop(true);
    }
  });

  it('retries without the branch when an older server refuses the field, and stops sending it', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        if ('branch' in body) return Response.json({ error: "Unrecognized key: 'branch'" }, { status: 400 });
        return Response.json({ observations: [], summaries: [] });
      },
    });
    try {
      const client = new ServerClient({ serverBaseUrl: `http://127.0.0.1:${server.port}`, apiKey: 'key' });
      await client.contextObservations({ projectId: 'p', branch: 'feat/x' } as never);
      await client.contextObservations({ projectId: 'p', branch: 'feat/y' } as never);
      expect(bodies.map(body => 'branch' in body)).toEqual([true, false, false]);
    } finally {
      server.stop(true);
    }
  });
});

const cacheScript = `
  import { ContextCacheService } from './src/services/worker/ContextCacheService.ts';
  import { contextCacheKeys, listContextCacheFiles, readContextCache } from './src/shared/context-cache.ts';
  const first = contextCacheKeys(['shop'], 'claude', true, '/work/shop', 'main', 'state-1');
  const second = contextCacheKeys(['shop'], 'claude', true, '/work/shop', 'main', 'state-2');
  const service = new ContextCacheService({ debounceMs: 60000, expandProjectReadKeys: projects => projects, renderVariant: async () => ({ body: 'x', cacheable: true }) });
  service.start();
  service.recordLiveRender(first, { body: 'PANEL ONE', cacheable: true }, Date.now());
  service.recordLiveRender(second, { body: 'PANEL TWO', cacheable: true }, Date.now());
  console.log(JSON.stringify({ one: readContextCache(first, Date.now())?.body ?? null, two: readContextCache(second, Date.now())?.body ?? null, files: listContextCacheFiles().length }));
  service.stop();
`;

describe('cache variants for old merge states', () => {
  it('are removed when the merge state moves on, so files do not pile up', () => {
    const dir = mkdtempSync(join(import.meta.dir, '.cache-'));
    try {
      const child = Bun.spawnSync([process.execPath, '-e', cacheScript], {
        cwd: process.cwd(),
        env: { ...process.env, MEMINDEX_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'config') },
      });
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      expect(JSON.parse(child.stdout.toString().trim().split('\n').pop()!)).toEqual({ one: null, two: 'PANEL TWO', files: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
