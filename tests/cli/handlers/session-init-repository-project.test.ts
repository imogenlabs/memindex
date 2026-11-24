// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

let root: string;
let repository: string;
let worktree: string;
let nested: string;
let bareWorktree: string;
let bareNested: string;
let relocatedWorktree: string;
let separateWorktree: string;
let separateNested: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'memindex-write-project-')));
  repository = path.join(root, 'repos', 'inventory');
  worktree = path.join(root, '_ccworktrees', 'repair-stock');
  nested = path.join(worktree, 'packages', 'stock');
  mkdirSync(repository, { recursive: true });
  mkdirSync(path.dirname(worktree), { recursive: true });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', timeout: 15000 });
  git(repository, 'init', '-q');
  git(repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-qm', 'fixture');
  git(repository, 'worktree', 'add', '-q', '-b', 'repair-stock', worktree);
  mkdirSync(nested, { recursive: true });
  const bareRepository = path.join(root, 'warehouse.git');
  bareWorktree = path.join(root, '_ccworktrees', 'repair-orders');
  bareNested = path.join(bareWorktree, 'packages', 'orders');
  git(root, 'clone', '--bare', '-q', repository, bareRepository);
  git(bareRepository, 'worktree', 'add', '-q', '-b', 'repair-orders', bareWorktree);
  mkdirSync(bareNested, { recursive: true });
  relocatedWorktree = path.join(root, '_ccworktrees', 'relocated-admin');
  git(repository, 'worktree', 'add', '-q', '-b', 'relocated-admin', relocatedWorktree);
  const gitPointer = path.join(relocatedWorktree, '.git');
  const originalGitDirectory = readFileSync(gitPointer, 'utf8').replace(/^gitdir: /, '').trim();
  const relocatedGitDirectory = path.join(root, 'admin', 'store', 'worktrees', 'relocated-admin');
  mkdirSync(path.dirname(relocatedGitDirectory), { recursive: true });
  renameSync(originalGitDirectory, relocatedGitDirectory);
  writeFileSync(gitPointer, `gitdir: ${relocatedGitDirectory}\n`);
  writeFileSync(path.join(relocatedGitDirectory, 'commondir'), `${path.join(repository, '.git')}\n`);
  const separateCheckout = path.join(root, 'repos', 'catalog');
  const separateGitDirectory = path.join(root, 'metadata', 'catalog-admin');
  separateWorktree = path.join(root, '_ccworktrees', 'repair-catalog');
  separateNested = path.join(separateWorktree, 'packages', 'catalog');
  mkdirSync(separateCheckout);
  mkdirSync(path.dirname(separateGitDirectory), { recursive: true });
  git(separateCheckout, 'init', '-q', '--separate-git-dir', separateGitDirectory);
  git(separateCheckout, 'config', 'core.worktree', separateCheckout);
  git(separateCheckout, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-qm', 'fixture');
  git(separateCheckout, 'worktree', 'add', '-q', '-b', 'repair-catalog', separateWorktree);
  mkdirSync(separateNested, { recursive: true });
});

afterAll(() => {
  if (root) removeTree(root, tmpdir());
});

function captureRequests(cwds: string[], withoutGit = false): {
  writes: Array<{ project: string; cwd: string; source: string }>;
  reads: string[][];
  legacyReads: string[][];
  fallbackProject?: string;
} {
  const env: Record<string, string | undefined> = {
    ...process.env,
    MEMINDEX_PROJECT_NAME_SOURCE: 'path',
    MEMINDEX_PROJECT_ENVIRONMENTS: '',
  };
  delete env.MEMINDEX_INTERNAL;
  delete env.CLAUDE_PROJECT_DIR;
  const script = `
    const writes = [], reads = [], legacyReads = [];
    const { sessionInitHandler, setSessionInitDependenciesForTesting } = await import('./src/cli/handlers/session-init.ts');
    const { getProjectContext } = await import('./src/utils/project-name.ts');
    setSessionInitDependenciesForTesting({
      loadFromFileOnce: () => ({
        MEMINDEX_EXCLUDED_PROJECTS: '', MEMINDEX_RUNTIME: 'worker',
        MEMINDEX_SEMANTIC_INJECT: 'true', MEMINDEX_SEMANTIC_INJECT_LIMIT: '5',
        MEMINDEX_SEMANTIC_INJECT_FORMAT: 'index',
      }),
      resolveRuntimeContext: () => ({ runtime: 'worker' }),
      shouldTrackProject: () => true,
      getSessionInitRequestTimeoutMs: () => 12000,
      executeWithWorkerFallback: async (route, method, body) => {
        if (route === '/api/sessions/init') {
          writes.push({ project: body.project, cwd: body.cwd, source: body.projectKeySource });
        }
        if (route === '/api/context/semantic') {
          reads.push(body.projects);
          return { context: '', count: 0 };
        }
        return { sessionDbId: 42, promptNumber: 1 };
      },
      isWorkerFallback: () => false,
    });
    ${withoutGit ? `process.env.PATH = ${JSON.stringify(path.join(root, 'no-executables'))};` : ''}
    const fallbackProject = ${withoutGit ? `getProjectContext(${JSON.stringify(cwds[0])}).primary` : 'undefined'};
    for (const [index, cwd] of ${JSON.stringify(cwds)}.entries()) {
      legacyReads.push(getProjectContext(cwd).allProjects);
      await sessionInitHandler.execute({
        sessionId: 'repository-write-' + index, cwd, platform: 'claude-code',
        prompt: 'Repair stock accounting using the previous inventory investigation.',
      });
    }
    console.log(JSON.stringify({ writes, reads, legacyReads, fallbackProject }));
  `;
  const result = Bun.spawnSync({
    cmd: [process.execPath, '--eval', script],
    cwd: process.cwd(), env, stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  const lines = new TextDecoder().decode(result.stdout).trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

describe('session-init repository write destination', () => {
  it('writes external worktree prompts to the repository while reading historical worktree notes', () => {
    const requests = captureRequests([repository, worktree, nested]);
    expect(requests.writes).toEqual([
      { project: 'inventory', cwd: repository, source: 'path' },
      { project: 'inventory', cwd: worktree, source: 'path' },
      { project: 'inventory', cwd: nested, source: 'path' },
    ]);
    expect(requests.reads).toEqual([
      ['inventory'],
      ['inventory', 'inventory/repair-stock'],
      ['inventory', 'inventory/repair-stock'],
    ]);
  });

  it('writes bare repository worktree prompts to the repository while preserving their read keys', () => {
    const requests = captureRequests([bareWorktree, bareNested]);
    expect(requests.writes).toEqual([
      { project: 'warehouse', cwd: bareWorktree, source: 'path' },
      { project: 'warehouse', cwd: bareNested, source: 'path' },
    ]);
    expect(requests.reads).toEqual([
      ['warehouse', 'warehouse/repair-orders'],
      ['warehouse', 'warehouse/repair-orders'],
    ]);
  });

  it('preserves the existing folder fallback when git is unavailable', () => {
    const requests = captureRequests([nested], true);
    expect(requests.fallbackProject).toBe('stock');
    expect(requests.writes).toEqual([
      { project: requests.fallbackProject, cwd: nested, source: 'path' },
    ]);
  });

  it('keeps canonical writes readable when the worktree administrative directory is relocated', () => {
    const requests = captureRequests([relocatedWorktree]);
    expect(requests.writes).toEqual([
      { project: 'inventory', cwd: relocatedWorktree, source: 'path' },
    ]);
    expect(requests.legacyReads[0]).toContain('inventory');
    expect(requests.legacyReads[0]).toContain('store/relocated-admin');
    expect(requests.legacyReads[0].at(-1)).toBe('store/relocated-admin');
    expect(requests.reads[0]).toContain('inventory');
    expect(requests.reads[0]).toContain('store/relocated-admin');
  });

  it('uses the configured main checkout for worktrees of a separate Git directory', () => {
    const requests = captureRequests([separateWorktree, separateNested]);
    expect(requests.writes).toEqual([
      { project: 'catalog', cwd: separateWorktree, source: 'path' },
      { project: 'catalog', cwd: separateNested, source: 'path' },
    ]);
    for (const projects of requests.legacyReads) {
      expect(projects).toContain('catalog');
      expect(projects).toContain('catalog-admin/repair-catalog');
      expect(projects.at(-1)).toBe('catalog-admin/repair-catalog');
    }
    for (const projects of requests.reads) {
      expect(projects).toContain('catalog');
      expect(projects).toContain('catalog-admin/repair-catalog');
    }
  });
});
