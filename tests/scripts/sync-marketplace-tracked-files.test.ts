import { describe, it, expect } from 'bun:test';
import { execFileSync } from 'child_process';
import { join } from 'path';

const { compileExcludes, isExcluded } = require('../../scripts/mirror-dir.cjs');
const { getMarketplaceExcludes } = require('../../scripts/sync-marketplace.cjs');

const root = join(import.meta.dir, '..', '..');

describe('sync-marketplace keeps tracked plugin files', () => {
  it('excludes no file that git tracks under plugin/', () => {
    const tracked = execFileSync('git', ['ls-files', 'plugin'], { cwd: root, encoding: 'utf-8' })
      .split('\n')
      .filter(Boolean);
    expect(tracked).toContain('plugin/.mcp.json');

    const intended = new Set(['plugin/bun.lock']);
    const rules = compileExcludes(getMarketplaceExcludes(root));
    const dropped = tracked.filter((file: string) => !intended.has(file) && isExcluded(rules, file, false));
    expect(dropped).toEqual([]);
  });
});
