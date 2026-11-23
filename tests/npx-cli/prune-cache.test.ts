import { describe, it, expect, afterEach, spyOn } from 'bun:test';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync, symlinkSync, readFileSync, renameSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { logger } from '../../src/utils/logger.js';
import {
  describePrunedVersion,
  planCachePrune,
  planPluginCachePrune,
  prunePluginCache,
  prunePluginCacheSafely,
  readRegisteredCacheVersions,
  workingCacheVersions,
  DEFAULT_CACHE_RETENTION,
} from '../../src/npx-cli/utils/prune-cache.js';

function writeCacheVersion(root: string, version: string, complete: boolean): void {
  const versionDir = join(root, version);
  mkdirSync(join(versionDir, 'scripts'), { recursive: true });
  writeFileSync(join(versionDir, 'scripts', 'worker-service.cjs'), '');
  writeFileSync(join(versionDir, 'package.json'), JSON.stringify({ version, dependencies: { 'left-pad': '1.3.0' } }));
  if (complete) {
    mkdirSync(join(versionDir, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(join(versionDir, 'node_modules', 'left-pad', 'package.json'), '{"name":"left-pad"}');
  }
}

describe('planCachePrune', () => {
  it('keeps the newest two versions by default and prunes the rest', () => {
    const { keep, prune } = planCachePrune(
      ['13.24.0', '13.25.0', '13.25.1', '13.20.0'],
      DEFAULT_CACHE_RETENTION,
    );
    expect(keep).toEqual(['13.25.1', '13.25.0']);
    expect(prune).toEqual(['13.24.0', '13.20.0']);
  });

  it('protects the live worker version even when it is older than N-1', () => {
    const { keep, prune } = planCachePrune(
      ['13.25.1', '13.25.0', '13.20.0'],
      2,
      { protectedVersions: ['13.20.0'] },
    );
    expect(keep).toContain('13.20.0');
    expect(prune).not.toContain('13.20.0');
  });

  it('ignores names that are not version directories', () => {
    const { keep, prune } = planCachePrune(
      ['13.25.1', '13.25.0', '13.24.0', '.tmp', 'node_modules'],
      2,
    );
    expect(keep).not.toContain('.tmp');
    expect(prune).not.toContain('.tmp');
    expect(prune).toContain('13.24.0');
  });

  it('ranks release ahead of prerelease at the same base', () => {
    const { keep } = planCachePrune(
      ['13.25.1', '13.25.1-beta.1', '13.24.0'],
      2,
    );
    expect(keep).toEqual(['13.25.1', '13.25.1-beta.1']);
  });

  it('prunes nothing when the version count is within the keep budget', () => {
    const { prune } = planCachePrune(['13.25.1', '13.25.0'], 2);
    expect(prune).toEqual([]);
  });

  it('does not let an orphaned newest directory consume a retention slot', () => {
    const { keep, prune } = planCachePrune(
      ['13.26.0', '13.25.0', '13.24.0'],
      2,
      { orphanedVersions: ['13.26.0'] },
    );
    expect(keep).toEqual(['13.25.0', '13.24.0']);
    expect(prune).toEqual(['13.26.0']);
  });
});

describe('prunePluginCache', () => {
  let root: string;

  afterEach(() => {
    if (root && existsSync(root)) rmSync(root, { recursive: true, force: true });
  });

  it('removes superseded version directories on disk and keeps the newest', () => {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-'));
    for (const version of ['13.20.0', '13.24.0', '13.25.0', '13.25.1']) {
      mkdirSync(join(root, version));
    }

    const result = prunePluginCache({ cacheRoot: root, keepCount: 2 });

    expect(result.removed.sort()).toEqual(['13.20.0', '13.24.0']);
    expect(existsSync(join(root, '13.25.1'))).toBe(true);
    expect(existsSync(join(root, '13.25.0'))).toBe(true);
    expect(existsSync(join(root, '13.24.0'))).toBe(false);
    expect(existsSync(join(root, '13.20.0'))).toBe(false);
  });

  it('returns an empty result when the cache root does not exist', () => {
    root = join(tmpdir(), 'memindex-prune-missing-does-not-exist');
    const result = prunePluginCache({ cacheRoot: root, keepCount: 2 });
    expect(result.removed).toEqual([]);
    expect(result.kept).toEqual([]);
  });

  it('prunes an orphaned newest directory and keeps usable rollback versions', () => {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-orphan-'));
    for (const version of ['13.24.0', '13.25.0', '13.26.0']) {
      mkdirSync(join(root, version));
    }
    writeFileSync(join(root, '13.26.0', '.orphaned_at'), '');

    const result = prunePluginCache({ cacheRoot: root, keepCount: 2 });

    expect(result.removed).toEqual(['13.26.0']);
    expect(existsSync(join(root, '13.26.0'))).toBe(false);
    expect(existsSync(join(root, '13.25.0'))).toBe(true);
    expect(existsSync(join(root, '13.24.0'))).toBe(true);
  });
});

describe('prunePluginCache — never deletes the install that can still start a worker', () => {
  let root: string;
  const originalOverride = process.env.MEMINDEX_WORKER_SCRIPT_PATH;

  afterEach(() => {
    if (originalOverride === undefined) delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
    else process.env.MEMINDEX_WORKER_SCRIPT_PATH = originalOverride;
    if (root && existsSync(root)) rmSync(root, { recursive: true, force: true });
  });

  it('keeps the only dependency-complete version while the newer copies still lack dependencies', () => {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-working-'));
    writeCacheVersion(root, '13.26.0', false);
    writeCacheVersion(root, '13.25.0', false);
    writeCacheVersion(root, '13.24.0', true);
    writeCacheVersion(root, '13.23.0', true);

    const result = prunePluginCache({ cacheRoot: root, keepCount: 2 });

    expect(result.removed).toEqual(['13.23.0']);
    expect(existsSync(join(root, '13.24.0', 'scripts', 'worker-service.cjs'))).toBe(true);
  });

  it('keeps the version the worker resolver picks, even outside the newest two', () => {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-resolved-'));
    for (const version of ['13.20.0', '13.24.0', '13.25.0', '13.25.1']) writeCacheVersion(root, version, true);
    process.env.MEMINDEX_WORKER_SCRIPT_PATH = join(root, '13.20.0', 'scripts', 'worker-service.cjs');

    const result = prunePluginCache({ cacheRoot: root, keepCount: 2 });

    expect(result.removed).toEqual(['13.24.0']);
    expect(existsSync(join(root, '13.20.0'))).toBe(true);
  });

  it('protects nothing extra for a resolver pick outside the cache', () => {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-outside-'));
    writeCacheVersion(root, '13.25.0', false);
    const outside = { scriptPath: join(tmpdir(), 'elsewhere', '13.20.0', 'scripts', 'worker-service.cjs'), version: '13.20.0' };
    expect(workingCacheVersions(root, outside)).toEqual(['13.25.0']);
  });
});

describe('planPluginCachePrune', () => {
  let root: string;

  afterEach(() => {
    if (root && existsSync(root)) rmSync(root, { recursive: true, force: true });
  });

  it('reads .orphaned_at markers from disk and previews the same removals', () => {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-plan-'));
    for (const version of ['13.24.0', '13.25.0', '13.26.0']) {
      mkdirSync(join(root, version));
    }
    writeFileSync(join(root, '13.26.0', '.orphaned_at'), '');

    const { keep, prune } = planPluginCachePrune(root, 2);
    expect(prune).toEqual(['13.26.0']);
    expect(keep).toEqual(['13.25.0', '13.24.0']);
    expect(existsSync(join(root, '13.26.0'))).toBe(true);
  });
});

describe('readRegisteredCacheVersions', () => {
  let root: string;

  afterEach(() => {
    if (root && existsSync(root)) rmSync(root, { recursive: true, force: true });
  });

  function writeRegistry(contents: string): string {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-registry-'));
    const registryPath = join(root, 'installed_plugins.json');
    writeFileSync(registryPath, contents);
    return registryPath;
  }

  it('returns the cache directory names memindex is registered at', () => {
    const registryPath = writeRegistry(JSON.stringify({
      version: 2,
      plugins: {
        'memindex@memindex': [{ scope: 'user', installPath: '/home/u/.claude/plugins/cache/memindex/memindex/13.20.0', version: '13.20.0' }],
        'other@someone': [{ installPath: '/home/u/.claude/plugins/cache/someone/other/9.9.9' }],
      },
    }));
    expect(readRegisteredCacheVersions(registryPath)).toEqual(['13.20.0']);
  });

  it('returns nothing when the registry is missing or has no memindex entry', () => {
    expect(readRegisteredCacheVersions(join(tmpdir(), 'memindex-no-such-registry.json'))).toEqual([]);
    expect(readRegisteredCacheVersions(writeRegistry(JSON.stringify({ version: 2, plugins: {} })))).toEqual([]);
  });

  it('throws on a corrupt registry so nothing is pruned blind', () => {
    const registryPath = writeRegistry('{ not json');
    expect(() => readRegisteredCacheVersions(registryPath)).toThrow(/Corrupt JSON/);
  });

  it('keeps a downgraded registered install that is older than the newest two', () => {
    const registryPath = writeRegistry(JSON.stringify({
      plugins: { 'memindex@memindex': [{ installPath: join(root, 'cache', '13.20.0') }] },
    }));
    const cacheRoot = join(root, 'cache');
    for (const version of ['13.20.0', '13.24.0', '13.25.0', '13.25.1']) {
      mkdirSync(join(cacheRoot, version), { recursive: true });
    }

    const result = prunePluginCache({
      cacheRoot,
      keepCount: 2,
      protectedVersions: readRegisteredCacheVersions(registryPath),
    });

    expect(result.removed).toEqual(['13.24.0']);
    expect(existsSync(join(cacheRoot, '13.20.0'))).toBe(true);
  });
});

describe('cache versions still used by a session', () => {
  let root: string;

  afterEach(() => {
    if (root && existsSync(root)) removeTree(root, tmpdir());
  });

  function setup(): void {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-in-use-'));
    for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) mkdirSync(join(root, version));
  }

  function record(version: string, filename: string, contents: string): void {
    mkdirSync(join(root, version, '.in_use'), { recursive: true });
    writeFileSync(join(root, version, '.in_use', filename), contents);
  }

  it('keeps an orphaned version whose in-use record names a running process in both preview and prune', () => {
    setup();
    writeFileSync(join(root, '1.0.0', '.orphaned_at'), '');
    record('1.0.0', String(process.pid), JSON.stringify({ pid: process.pid, procStart: 'host-specific-token' }));

    const plan = planPluginCachePrune(root, 2);
    expect({ keep: plan.keep, prune: plan.prune }).toEqual({ keep: ['1.3.0', '1.2.0', '1.0.0'], prune: ['1.1.0'] });
    expect(plan.protection.hostInUseVersions).toEqual(['1.0.0']);
    expect(plan.pruneReasons).toEqual({ '1.1.0': 'superseded' });
    expect(plan.rejectedHostRecords).toEqual([]);
    expect(prunePluginCache({ cacheRoot: root }).removed).toEqual(['1.1.0']);
    expect(existsSync(join(root, '1.0.0', '.in_use', String(process.pid)))).toBe(true);
  });

  it('keeps a live filename PID when its record is empty or interrupted', () => {
    setup();
    record('1.0.0', String(process.pid), '{ interrupted');
    record('1.1.0', String(process.pid), '');
    expect(planPluginCachePrune(root, 2).prune).toEqual([]);
  });

  it('ignores malformed records without a PID and records for an absent process', () => {
    setup();
    record('1.0.0', 'notes', '{}');
    record('1.1.0', '2147483647', JSON.stringify({ pid: 2147483647 }));
    expect(planPluginCachePrune(root, 2).prune).toEqual(['1.1.0', '1.0.0']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps a version when its in-use directory cannot be read', () => {
    setup();
    record('1.0.0', String(process.pid), JSON.stringify({ pid: process.pid }));
    const inUseDirectory = join(root, '1.0.0', '.in_use');
    chmodSync(inUseDirectory, 0o000);
    try {
      expect(planPluginCachePrune(root, 2).keep).toContain('1.0.0');
      expect(prunePluginCache({ cacheRoot: root }).removed).toEqual(['1.1.0']);
    } finally {
      chmodSync(inUseDirectory, 0o700);
    }
  });

  it('keeps a live host even when its recorded start timestamp disagrees', () => {
    setup();
    record('1.0.0', String(process.pid), JSON.stringify({ pid: process.pid, procStart: 'Thu Jan  1 00:00:00 1970' }));
    const plan = planPluginCachePrune(root, 2);
    expect(plan.keep).toContain('1.0.0');
    expect(plan.protection.hostInUseVersions).toContain('1.0.0');
    expect(prunePluginCache({ cacheRoot: root }).removed).toEqual(['1.1.0']);
    expect(existsSync(join(root, '1.0.0'))).toBe(true);
  });

  it('lists expired session records oldest version first whatever order the folders are listed in', () => {
    root = mkdtempSync(join(tmpdir(), 'memindex-prune-in-use-'));
    const versions = ['1.10.0', '1.2.0', '1.9.0', '1.0.0', '1.11.0', '1.3.0', '1.1.0', '1.12.0'];
    for (const version of versions) {
      mkdirSync(join(root, version));
      record(version, 'b-invalid', '{}');
      record(version, 'a-invalid', '{}');
    }
    const plan = planPluginCachePrune(root, 2);
    expect(plan.rejectedHostRecords.map(entry => `${entry.version} ${entry.file}`)).toEqual(
      ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.9.0', '1.10.0'].flatMap(version => [`${version} a-invalid`, `${version} b-invalid`]),
    );
  });

  it('uses the removal plan to explain an orphan and its expired session record', () => {
    setup();
    writeFileSync(join(root, '1.0.0', '.orphaned_at'), '');
    record('1.0.0', '2147483647', JSON.stringify({ pid: 2147483647, procStart: 'old' }));
    record('1.1.0', 'invalid', '{}');
    const plan = planPluginCachePrune(root, 2);
    expect(plan.pruneReasons).toEqual({ '1.1.0': 'superseded', '1.0.0': 'orphaned' });
    expect(plan.rejectedHostRecords).toEqual([
      { version: '1.0.0', file: '2147483647', pid: 2147483647, reason: 'process-exited' },
      { version: '1.1.0', file: 'invalid', pid: null, reason: 'invalid-pid' },
    ]);
    expect(describePrunedVersion('1.0.0', plan)).toBe('1.0.0 (orphaned; .in_use 2147483647 pid 2147483647 process-exited)');
    const log = spyOn(logger, 'info').mockImplementation(() => {});
    try {
      const result = prunePluginCache({ cacheRoot: root, prunerVersion: '1.3.0' });
      expect(result.pruneReasons).toEqual(plan.pruneReasons);
      expect(result.rejectedHostRecords).toEqual(plan.rejectedHostRecords);
      expect(log).toHaveBeenCalledWith('SYSTEM', 'Pruned plugin cache version', {
        version: '1.0.0', reason: 'orphaned',
        rejectedHostRecords: [{ version: '1.0.0', file: '2147483647', pid: 2147483647, reason: 'process-exited' }],
        prunerPid: process.pid, prunerVersion: '1.3.0', prunerScript: process.argv[1],
        protection: plan.protection,
      });
    } finally { log.mockRestore(); }
  });

  it('keeps the running installer version even when a newer worker would be selected', () => {
    setup();
    const runningScriptPath = join(root, '1.0.0', 'scripts', 'npx-cli.cjs');
    expect(planPluginCachePrune(root, 2, [], runningScriptPath).prune).toEqual(['1.1.0']);
    expect(prunePluginCache({ cacheRoot: root, runningScriptPath }).removed).toEqual(['1.1.0']);
    expect(existsSync(join(root, '1.0.0'))).toBe(true);
  });
});

describe('cache sweep accounting and boundaries', () => {
  let fixture: string;
  afterEach(() => {
    if (fixture) removeTree(fixture, tmpdir());
  });

  it('logs removed versions and bytes while keeping the newest two, in-use and running copies', () => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-cache-sweep-'));
    const root = join(fixture, 'cache');
    for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0']) {
      mkdirSync(join(root, version, 'nested'), { recursive: true });
      writeFileSync(join(root, version, 'nested', 'payload'), '12345');
    }
    mkdirSync(join(root, '1.0.0', '.in_use'));
    writeFileSync(join(root, '1.0.0', '.in_use', String(process.pid)), JSON.stringify({ pid: process.pid }));
    const log = spyOn(logger, 'info').mockImplementation(() => {});
    try {
      const result = prunePluginCache({ cacheRoot: root, runningScriptPath: join(root, '1.1.0', 'scripts', 'worker-service.cjs') });
      expect(result.removed).toEqual(['1.2.0']);
      expect(result.bytes).toBe(5);
      expect(log).toHaveBeenCalledWith('SYSTEM', 'Pruned old plugin cache versions', { versions: ['1.2.0'], bytes: 5 });
      for (const version of ['1.0.0', '1.1.0', '1.3.0', '1.4.0']) expect(existsSync(join(root, version))).toBe(true);
      expect(existsSync(join(root, '1.2.0'))).toBe(false);
    } finally { log.mockRestore(); }
  });

  it('does not follow links outside the cache when counting or removing an old version', () => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-cache-links-'));
    const root = join(fixture, 'cache');
    const outside = join(fixture, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep'), 'outside data');
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) mkdirSync(join(root, version), { recursive: true });
    writeFileSync(join(root, '1.0.0', 'payload'), 'abc');
    symlinkSync(outside, join(root, '1.0.0', 'link'), 'dir');
    const result = prunePluginCache({ cacheRoot: root });
    expect(result.removed).toEqual(['1.0.0']);
    expect(result.bytes).toBe(3);
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('outside data');
  });

  it('keeps symlinked versions and refuses a symlinked cache root', () => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-cache-root-link-'));
    const outside = join(fixture, 'outside');
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) mkdirSync(join(outside, version), { recursive: true });
    const root = join(fixture, 'cache');
    symlinkSync(outside, root, 'dir');
    expect(prunePluginCache({ cacheRoot: root }).removed).toEqual([]);
    expect(existsSync(join(outside, '1.0.0'))).toBe(true);
    const otherCache = join(fixture, 'other-cache');
    mkdirSync(otherCache);
    symlinkSync(outside, join(otherCache, '1.0.0'), 'dir');
    expect(prunePluginCache({ cacheRoot: otherCache }).removed).toEqual([]);
    expect(existsSync(join(otherCache, '1.0.0'))).toBe(true);
  });

  it('refuses an installed cache whose parent redirects outside the plugin folder before probing a worker', async () => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-cache-parent-link-'));
    const previousConfig = process.env.CLAUDE_CONFIG_DIR;
    const config = join(fixture, 'config');
    const outside = join(fixture, 'outside');
    mkdirSync(join(config, 'plugins'), { recursive: true });
    mkdirSync(join(outside, 'memindex', 'memindex', '1.0.0'), { recursive: true });
    symlinkSync(outside, join(config, 'plugins', 'cache'), 'dir');
    process.env.CLAUDE_CONFIG_DIR = config;
    try {
      await expect(prunePluginCacheSafely()).rejects.toThrow(/symbolic link/);
      expect(existsSync(join(outside, 'memindex', 'memindex', '1.0.0'))).toBe(true);
    } finally {
      if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previousConfig;
    }
  });

  it('rechecks the cache boundary after the asynchronous worker probe', async () => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-cache-probe-link-'));
    const previousConfig = process.env.CLAUDE_CONFIG_DIR;
    const config = join(fixture, 'config');
    const cache = join(config, 'plugins', 'cache');
    const outside = join(fixture, 'outside');
    for (const base of [cache, outside]) {
      for (const version of ['1.0.0', '1.1.0', '1.2.0']) {
        mkdirSync(join(base, 'memindex', 'memindex', version), { recursive: true });
      }
    }
    const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => {
      renameSync(cache, join(fixture, 'original-cache'));
      symlinkSync(outside, cache, 'dir');
      return new Response(JSON.stringify({ version: '1.2.0' }));
    });
    process.env.CLAUDE_CONFIG_DIR = config;
    try {
      await expect(prunePluginCacheSafely()).rejects.toThrow(/symbolic link/);
      expect(existsSync(join(outside, 'memindex', 'memindex', '1.0.0'))).toBe(true);
      expect(existsSync(join(fixture, 'original-cache', 'memindex', 'memindex', '1.0.0'))).toBe(true);
    } finally {
      fetch.mockRestore();
      if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previousConfig;
    }
  });
});
