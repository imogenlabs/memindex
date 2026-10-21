import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { verifyCriticalModules } from '../../src/npx-cli/install/setup-runtime';

function writeFakePackage(
  targetDir: string,
  name: string,
  exportsMap: Record<string, string>,
): void {
  const pkgDir = join(targetDir, 'node_modules', ...name.split('/'));
  mkdirSync(pkgDir, { recursive: true });

  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify({ name, version: '0.0.0', type: 'module', exports: exportsMap }),
  );

  for (const target of Object.values(exportsMap)) {
    const rel = target.replace(/^\.\//, '');
    const stubPath = join(pkgDir, ...rel.split('/'));
    mkdirSync(join(stubPath, '..'), { recursive: true });
    writeFileSync(stubPath, 'export default {};\n');
  }
}

function writeFakeBinOnlyPackage(targetDir: string, name: string, binName: string): void {
  const pkgDir = join(targetDir, 'node_modules', ...name.split('/'));
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify({ name, version: '0.0.0', bin: { [binName]: './cli.js' } }),
  );
  writeFileSync(join(pkgDir, 'cli.js'), '#!/usr/bin/env node\n');
}

function writeRootPackage(targetDir: string, dependencies: Record<string, string>): void {
  writeFileSync(
    join(targetDir, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '0.0.0', dependencies }),
  );
}

describe('verifyCriticalModules', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(
      tmpdir(),
      `verify-critical-modules-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(join(tempDir, 'node_modules'), { recursive: true });
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
    }
  });

  it('throws naming zod/v3 when zod is missing the ./v3 subpath export', () => {
    writeRootPackage(tempDir, { zod: '^4.0.0' });
    writeFakePackage(tempDir, 'zod', {
      '.': './index.js',
      './v4': './v4/index.js',
      './v4-mini': './v4-mini/index.js',
    });

    expect(() => verifyCriticalModules(tempDir)).toThrow(/zod\/v3/);
  });

  it('passes when zod exposes all required subpath exports', () => {
    writeRootPackage(tempDir, { zod: '^4.0.0' });
    writeFakePackage(tempDir, 'zod', {
      '.': './index.js',
      './v3': './v3/index.js',
      './v4': './v4/index.js',
      './v4-mini': './v4-mini/index.js',
    });

    expect(() => verifyCriticalModules(tempDir)).not.toThrow();
  });

  it('does NOT false-fail on a bin-only dependency (e.g. tree-sitter-cli)', () => {
    writeRootPackage(tempDir, { zod: '^4.0.0', 'faux-cli': '^1.0.0' });
    writeFakePackage(tempDir, 'zod', {
      '.': './index.js',
      './v3': './v3/index.js',
      './v4': './v4/index.js',
      './v4-mini': './v4-mini/index.js',
    });
    writeFakeBinOnlyPackage(tempDir, 'faux-cli', 'faux');

    expect(() => verifyCriticalModules(tempDir)).not.toThrow();
  });
});
