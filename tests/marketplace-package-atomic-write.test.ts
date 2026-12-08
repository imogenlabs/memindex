import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  writeTrimmedMarketplaceManifest,
  writeTrimmedMarketplacePackageJson,
} from '../src/npx-cli/commands/install.js';
import { removeTree } from '../src/shared/safe-remove.js';

describe.skipIf(process.platform === 'win32')('marketplace manifest and package.json atomic writes', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'marketplace-atomic-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  it('replaces marketplace.json atomically (new inode) rather than truncating in place', () => {
    const marketplaceDir = join(root, 'marketplace');
    const pluginDir = join(marketplaceDir, '.claude-plugin');
    mkdirSync(pluginDir, { recursive: true });
    mkdirSync(join(marketplaceDir, 'shipped-plugin'), { recursive: true });
    const manifestPath = join(pluginDir, 'marketplace.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        plugins: [
          { name: 'shipped', source: './shipped-plugin' },
          { name: 'missing', source: './not-shipped' },
        ],
      }, null, 2),
    );
    const beforeIno = statSync(manifestPath).ino;

    writeTrimmedMarketplaceManifest(marketplaceDir);

    const afterIno = statSync(manifestPath).ino;
    expect(afterIno).not.toBe(beforeIno);
    const updated = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { plugins: Array<{ name: string }> };
    expect(updated.plugins.map(p => p.name)).toEqual(['shipped']);
  });

  it('replaces marketplace package.json atomically (new inode) rather than truncating in place', () => {
    const packageRoot = join(root, 'pkg');
    const marketplaceDir = join(root, 'marketplace');
    mkdirSync(packageRoot, { recursive: true });
    mkdirSync(marketplaceDir, { recursive: true });
    writeFileSync(
      join(packageRoot, 'package.json'),
      JSON.stringify({ name: 'memindex', devDependencies: { a: '1' }, trustedDependencies: ['b'] }, null, 2),
    );
    const targetPath = join(marketplaceDir, 'package.json');
    writeFileSync(targetPath, '{"old":true}\n');
    const beforeIno = statSync(targetPath).ino;

    writeTrimmedMarketplacePackageJson(packageRoot, marketplaceDir);

    const afterIno = statSync(targetPath).ino;
    expect(afterIno).not.toBe(beforeIno);
    const updated = JSON.parse(readFileSync(targetPath, 'utf-8')) as Record<string, unknown>;
    expect(updated.devDependencies).toBeUndefined();
    expect(updated.trustedDependencies).toBeUndefined();
  });
});
