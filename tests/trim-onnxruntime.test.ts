import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, readFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { trimOnnxruntimeBinaries } from '../src/npx-cli/install/trim-onnxruntime.js';

const REPO_ROOT = resolve(import.meta.dir, '..');
const VERSION_CHECK_PATH = join(REPO_ROOT, 'plugin', 'scripts', 'version-check.js');
const PLATFORMS = ['darwin', 'linux', 'win32'];
const ARCHES = ['arm64', 'x64'];
const OTHER_PLATFORM = process.platform === 'linux' ? 'darwin' : 'linux';

let tmpRoot: string;

beforeAll(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'trim-onnx-'));
});

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

function writeOnnxTree(pluginRoot: string): string {
  const binRoot = join(pluginRoot, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3');
  for (const plat of PLATFORMS) {
    for (const cpu of ARCHES) {
      mkdirSync(join(binRoot, plat, cpu), { recursive: true });
      writeFileSync(join(binRoot, plat, cpu, 'onnxruntime_binding.node'), 'x');
    }
  }
  return binRoot;
}

function left(binRoot: string): string[] {
  return PLATFORMS.flatMap((plat) =>
    existsSync(join(binRoot, plat)) ? readdirSync(join(binRoot, plat)).sort().map((cpu) => `${plat}/${cpu}`) : [],
  );
}

test("the Setup hook ships the product's guarded delete unchanged", () => {
  expect(readFileSync(join(REPO_ROOT, 'plugin', 'scripts', 'safe-remove.cjs'), 'utf8'))
    .toBe(readFileSync(join(REPO_ROOT, 'scripts', 'safe-remove.cjs'), 'utf8'));
});

describe('trimOnnxruntimeBinaries', () => {
  test('keeps only the folder for the running platform', () => {
    const root = join(tmpRoot, 'running');
    const binRoot = writeOnnxTree(root);

    trimOnnxruntimeBinaries(root, ['x64'], 'linux');

    expect(left(binRoot)).toEqual(['linux/x64']);
    expect(existsSync(join(binRoot, 'linux', 'x64', 'onnxruntime_binding.node'))).toBe(true);
  });

  test('removes nothing when this platform has no folder (unsupported machine)', () => {
    const root = join(tmpRoot, 'unsupported');
    const binRoot = writeOnnxTree(root);

    expect(trimOnnxruntimeBinaries(root, ['x64'], 'freebsd')).toEqual([]);

    expect(left(binRoot)).toHaveLength(6);
  });

  test('keeps the architectures of every program that may load the engine (Rosetta Node, native Bun)', () => {
    const root = join(tmpRoot, 'rosetta');
    const binRoot = writeOnnxTree(root);

    trimOnnxruntimeBinaries(root, ['x64', 'arm64'], 'darwin');

    expect(left(binRoot)).toEqual(['darwin/arm64', 'darwin/x64']);
  });

  test('keeps every architecture of this platform when the worker runtime is unknown', () => {
    const root = join(tmpRoot, 'unknown-arch');
    const binRoot = writeOnnxTree(root);

    trimOnnxruntimeBinaries(root, null, 'win32');

    expect(left(binRoot)).toEqual(['win32/arm64', 'win32/x64']);
  });

  test.skipIf(process.platform === 'win32')('never deletes through a link that leaves the plugin folder', () => {
    const root = join(tmpRoot, 'linked');
    const outside = join(tmpRoot, 'linked-outside');
    const outsideBin = writeOnnxTree(outside);
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    symlinkSync(join(outside, 'node_modules', 'onnxruntime-node'), join(root, 'node_modules', 'onnxruntime-node'));

    expect(trimOnnxruntimeBinaries(root, ['x64'], 'linux')).toEqual([]);

    expect(left(outsideBin)).toHaveLength(6);
  });

  test('does nothing when onnxruntime-node is not installed, and when run twice', () => {
    const empty = join(tmpRoot, 'empty');
    mkdirSync(join(empty, 'node_modules'), { recursive: true });
    expect(trimOnnxruntimeBinaries(empty)).toEqual([]);

    const root = join(tmpRoot, 'twice');
    const binRoot = writeOnnxTree(root);
    trimOnnxruntimeBinaries(root, ['arm64'], 'darwin');
    expect(trimOnnxruntimeBinaries(root, ['arm64'], 'darwin')).toEqual([]);
    expect(left(binRoot)).toEqual(['darwin/arm64']);
  });
});

function runHook(name: string, reportedBunArch: string, linkInstead = false, leafLink = false): { result: ReturnType<typeof spawnSync>; bin: string } {
  const pluginRoot = join(tmpRoot, name);
  const fakeBinDir = join(pluginRoot, '.bin');
  mkdirSync(fakeBinDir, { recursive: true });
  writeFileSync(
    join(pluginRoot, 'package.json'),
    JSON.stringify({ name: 'fake-plugin', version: '0.0.0', dependencies: { zod: '^3.0.0' } }),
  );
  writeFileSync(join(pluginRoot, '.install-version'), JSON.stringify({ version: '0.0.0' }));

  const nm = join(pluginRoot, 'node_modules');
  const elsewhere = join(tmpRoot, `${name}-outside`);
  const engine = linkInstead ? join(elsewhere, 'onnxruntime-node') : join(nm, 'onnxruntime-node');
  const bin = join(engine, 'bin', 'napi-v3');
  const precious = join(tmpRoot, `${name}-precious`);
  const fakeBun = [
    '#!/usr/bin/env bash',
    'if [ "$1" = "--version" ]; then echo 9.9.9; exit 0; fi',
    `if [ "$1" = "-p" ]; then printf %s "${reportedBunArch}"; exit 0; fi`,
    'if [ "$1" = "install" ]; then',
    `  mkdir -p "${nm}/zod/v3" "${nm}/zod/v4" "${nm}/zod/v4-mini"`,
    `  echo '{"name":"zod","version":"0.0.0","exports":{".":"./index.js","./v3":"./v3/index.js","./v4":"./v4/index.js","./v4-mini":"./v4-mini/index.js"}}' > "${nm}/zod/package.json"`,
    `  for f in index.js v3/index.js v4/index.js v4-mini/index.js; do echo 'export default {};' > "${nm}/zod/$f"; done`,
    `  for p in ${PLATFORMS.join(' ')}; do for c in ${ARCHES.join(' ')}; do mkdir -p "${bin}/$p/$c"; echo x > "${bin}/$p/$c/onnxruntime_binding.node"; done; done`,
    linkInstead ? `  ln -s "${engine}" "${nm}/onnxruntime-node"` : '  true',
    leafLink ? `  mkdir -p "${precious}"; echo x > "${precious}/precious"; rm -rf "${bin}/${OTHER_PLATFORM}"; ln -s "${precious}" "${bin}/${OTHER_PLATFORM}"` : '  true',
    '  exit 0',
    'fi',
    'exit 0',
  ].join('\n') + '\n';
  writeFileSync(join(fakeBinDir, 'bun'), fakeBun);
  chmodSync(join(fakeBinDir, 'bun'), 0o755);

  const result = spawnSync('node', [VERSION_CHECK_PATH], {
    cwd: pluginRoot,
    encoding: 'utf-8',
    env: {
      ...process.env,
      PATH: `${fakeBinDir}:${process.env.PATH ?? ''}`,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      MEMINDEX_DATA_DIR: join(pluginRoot, '.memindex'),
      CLAUDE_CONFIG_DIR: join(pluginRoot, '.claude'),
    },
    timeout: 15_000,
  });
  return { result, bin };
}

describe.skipIf(process.platform === 'win32')('version-check trims after its own bun install', () => {
  test("leaves only this machine's onnxruntime-node folder", () => {
    const { result, bin } = runHook('hook', process.arch);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('plugin dependencies installed successfully');
    expect(left(bin)).toEqual([`${process.platform}/${process.arch}`]);
  });

  test("also keeps the folder for Bun's architecture when it differs from Node's", () => {
    const bunArch = process.arch === 'arm64' ? 'x64' : 'arm64';
    const { bin } = runHook('hook-rosetta', bunArch);

    expect(left(bin)).toEqual([`${process.platform}/arm64`, `${process.platform}/x64`]);
  });

  test('keeps every architecture of this platform when Bun cannot say what it is', () => {
    const { bin } = runHook('hook-unknown', '');

    expect(left(bin)).toEqual([`${process.platform}/arm64`, `${process.platform}/x64`]);
  });

  test('does not delete through a link that leaves the plugin folder', () => {
    const { bin } = runHook('hook-linked', process.arch, true);

    expect(left(bin)).toHaveLength(6);
  });

  test('unlinks a link standing in for an unwanted folder and leaves what it points to', () => {
    const { bin } = runHook('hook-leaf', process.arch, false, true);

    expect(existsSync(join(tmpRoot, 'hook-leaf-precious', 'precious'))).toBe(true);
    expect(existsSync(join(bin, OTHER_PLATFORM))).toBe(false);
    expect(left(bin)).toEqual([`${process.platform}/${process.arch}`]);
  });
});
