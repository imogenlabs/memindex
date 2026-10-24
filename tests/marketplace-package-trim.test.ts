import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { writeTrimmedMarketplaceManifest, writeTrimmedMarketplacePackageJson } from '../src/npx-cli/commands/install.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

describe('writeTrimmedMarketplacePackageJson', () => {
  let workDir: string;
  let packageRoot: string;
  let marketplaceDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(path.join(tmpdir(), 'memindex-trim-'));
    packageRoot = path.join(workDir, 'pkg');
    marketplaceDir = path.join(workDir, 'marketplace');
    mkdirSync(packageRoot, { recursive: true });
    mkdirSync(marketplaceDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function writeRootPackageJson(pkg: Record<string, unknown>): void {
    writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify(pkg, null, 2));
  }

  function readMarketplacePackageJson(): any {
    return JSON.parse(readFileSync(path.join(marketplaceDir, 'package.json'), 'utf-8'));
  }

  it('strips devDependencies and trustedDependencies but keeps runtime deps', () => {
    writeRootPackageJson({
      name: 'memindex',
      dependencies: { 'better-auth': '^1.6.16', '@better-auth/api-key': '^1.6.16' },
      devDependencies: {
        '@derekstride/tree-sitter-sql': '^0.3.11',
        '@tree-sitter-grammars/tree-sitter-lua': '^0.4.1',
      },
      trustedDependencies: ['tree-sitter-c'],
    });

    writeTrimmedMarketplacePackageJson(packageRoot, marketplaceDir);

    const trimmed = readMarketplacePackageJson();
    expect(trimmed.devDependencies).toBeUndefined();
    expect(trimmed.trustedDependencies).toBeUndefined();
    expect(trimmed.dependencies).toEqual({
      'better-auth': '^1.6.16',
      '@better-auth/api-key': '^1.6.16',
    });
  });

  it('leaves no conflicting tree-sitter grammar in the real root package.json output', () => {
    const realRoot = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'));
    writeRootPackageJson(realRoot);

    writeTrimmedMarketplacePackageJson(packageRoot, marketplaceDir);

    const trimmed = readMarketplacePackageJson();
    const allDeps = JSON.stringify({ ...trimmed.dependencies, ...trimmed.devDependencies });
    expect(allDeps).not.toContain('tree-sitter');
    expect(trimmed.dependencies['better-auth']).toBeDefined();
    expect(trimmed.dependencies['@better-auth/api-key']).toBeDefined();
  });

  it('does nothing when the source package.json is absent', () => {
    expect(() => writeTrimmedMarketplacePackageJson(packageRoot, marketplaceDir)).not.toThrow();
  });
});

describe('writeTrimmedMarketplaceManifest', () => {
  let marketplaceDir: string;

  beforeEach(() => {
    marketplaceDir = mkdtempSync(path.join(tmpdir(), 'memindex-manifest-trim-'));
    mkdirSync(path.join(marketplaceDir, '.claude-plugin'), { recursive: true });
    mkdirSync(path.join(marketplaceDir, 'plugin'), { recursive: true });
  });

  afterEach(() => {
    rmSync(marketplaceDir, { recursive: true, force: true });
  });

  function manifestPath(): string {
    return path.join(marketplaceDir, '.claude-plugin', 'marketplace.json');
  }

  function pluginNames(): string[] {
    return JSON.parse(readFileSync(manifestPath(), 'utf-8')).plugins.map((plugin: { name: string }) => plugin.name);
  }

  it('keeps both plugins from the real manifest when their source directories ship', () => {
    mkdirSync(path.join(marketplaceDir, 'integrations', 'cowork'), { recursive: true });
    writeFileSync(manifestPath(), readFileSync(path.join(projectRoot, '.claude-plugin', 'marketplace.json'), 'utf-8'));

    writeTrimmedMarketplaceManifest(marketplaceDir);

    expect(pluginNames()).toEqual(['memindex', 'memindex-cowork']);
    const manifest = JSON.parse(readFileSync(manifestPath(), 'utf-8'));
    expect(manifest.name).toBe('memindex');
    expect(manifest.plugins[0].source).toBe('./plugin');
    expect(manifest.plugins[1].source).toBe('./integrations/cowork');
  });

  it('omits Cowork from an installed manifest when its source directory does not ship', () => {
    writeFileSync(manifestPath(), readFileSync(path.join(projectRoot, '.claude-plugin', 'marketplace.json'), 'utf-8'));

    writeTrimmedMarketplaceManifest(marketplaceDir);

    expect(pluginNames()).toEqual(['memindex']);
  });

  it('keeps an entry once its source directory ships, and keeps non-path sources', () => {
    mkdirSync(path.join(marketplaceDir, 'integrations', 'cowork'), { recursive: true });
    writeFileSync(manifestPath(), JSON.stringify({
      name: 'memindex',
      plugins: [
        { name: 'memindex', source: './plugin' },
        { name: 'memindex-cowork', source: './integrations/cowork' },
        { name: 'remote', source: { source: 'github', repo: 'someone/else' } },
      ],
    }));

    writeTrimmedMarketplaceManifest(marketplaceDir);

    expect(pluginNames()).toEqual(['memindex', 'memindex-cowork', 'remote']);
  });

  it('does nothing when the manifest is absent', () => {
    expect(() => writeTrimmedMarketplaceManifest(marketplaceDir)).not.toThrow();
  });
});
