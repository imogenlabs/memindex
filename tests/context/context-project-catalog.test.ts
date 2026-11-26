import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const fixture = String.raw`
  import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { contextCacheDir } from './src/shared/context-cache.ts';
  import { emitContextInvalidation } from './src/shared/context-invalidation.ts';
  import { ContextCacheService } from './src/services/worker/ContextCacheService.ts';

  const catalogPath = join(contextCacheDir(), 'project-catalog.json');
  mkdirSync(contextCacheDir(), { recursive: true });
  let queries = 0;
  let fail = false;
  const service = new ContextCacheService({
    renderVariant: async () => ({ body: 'unused', cacheable: true }),
    expandProjectReadKeys: projects => projects,
    listCatalogProjects: () => {
      queries++;
      if (fail) throw new Error('owned catalog query failure');
      return ['known-project', 'new-project'];
    },
  });
  service.start();
  try {
    // Writes before the first all-project SessionStart need no catalog work.
    emitContextInvalidation({ projects: ['new-project'] }, 'before-catalog');
    const queriesBeforeStored = queries;
    writeFileSync(catalogPath, JSON.stringify(['known-project']));
    emitContextInvalidation({ projects: ['known-project'] }, 'known-project-write');
    const queriesAfterKnown = queries;
    emitContextInvalidation({ projects: ['new-project'] }, 'new-project-write');
    const afterNew = JSON.parse(readFileSync(catalogPath, 'utf8'));
    const queriesAfterNew = queries;
    emitContextInvalidation('all', 'all-project-write');
    const queriesAfterAll = queries;
    fail = true;
    let error = null;
    try { emitContextInvalidation({ projects: ['unlisted-project'] }, 'catalog-query-fails'); }
    catch (caught) { error = String(caught); }
    const afterFailure = JSON.parse(readFileSync(catalogPath, 'utf8'));
    console.log(JSON.stringify({ queriesBeforeStored, queriesAfterKnown, queriesAfterNew, queriesAfterAll, afterNew, afterFailure, error }));
  } finally {
    service.stop();
    await service.flushPendingRenders();
  }
`;

function run(): any {
  const root = mkdtempSync(join(tmpdir(), 'memindex-project-catalog-'));
  try {
    for (const name of ['data', 'home', 'tmp']) mkdirSync(join(root, name));
    const child = Bun.spawnSync([process.execPath, '-e', fixture], {
      cwd: join(import.meta.dir, '../..'),
      env: {
        ...process.env,
        HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'),
        MEMINDEX_DATA_DIR: join(root, 'data'), CLAUDE_CONFIG_DIR: join(root, 'config'),
      },
      stdout: 'pipe', stderr: 'pipe', timeout: 10_000,
    });
    expect(child.exitCode, new TextDecoder().decode(child.stderr)).toBe(0);
    return JSON.parse(new TextDecoder().decode(child.stdout).trim().split('\n').at(-1)!);
  } finally {
    removeTree(root, tmpdir());
  }
}

describe('stored all-project catalog invalidation', () => {
  it('refreshes a stored list for new projects and broad writes without querying for known projects', () => {
    const result = run();
    expect(result.queriesBeforeStored).toBe(0);
    expect(result.queriesAfterKnown).toBe(0);
    expect(result.afterNew).toEqual(['known-project', 'new-project']);
    expect(result.queriesAfterNew).toBe(1);
    expect(result.queriesAfterAll).toBe(2);
  });

  it('keeps writes successful and the last catalog intact when refreshing its list fails', () => {
    const result = run();
    expect(result.error).toBeNull();
    expect(result.afterFailure).toEqual(result.afterNew);
  });
});
