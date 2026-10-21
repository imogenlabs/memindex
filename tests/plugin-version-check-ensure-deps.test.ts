import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const VERSION_CHECK_PATH = join(REPO_ROOT, 'plugin', 'scripts', 'version-check.js');
const SPAWN_TIMEOUT_MS = 15_000;
const INSTALL_DIAGNOSTIC = '[version-check] installing plugin dependencies';
const INSTALL_SUCCESS_DIAGNOSTIC = '[version-check] plugin dependencies installed successfully';
const INSTALL_FAILURE_DIAGNOSTIC = '[version-check] bun install failed';
const INSTALL_INCOMPLETE_DIAGNOSTIC =
  '[version-check] bun install exited 0 but dependencies are still missing';
const BUN_INVOKED_MARKER = '.bun-invoked';
const PARTIAL_FETCH_ARTIFACT_REL = join('node_modules', 'zod', 'partial-fetch.tmp');
const ZOD_COMPLETE_EXPORTS: Record<string, string> = {
  '.': './index.js',
  './v3': './v3/index.js',
  './v4': './v4/index.js',
  './v4-mini': './v4-mini/index.js',
};
const SKIP_NON_UNIX = process.platform === 'win32';

let tmpRoot: string;

const NODE_BIN = 'node';

function runVersionCheck(pluginRoot: string, fakeBinDir: string): Promise<{ stderr: string; stdout: string; code: number | null }> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(NODE_BIN, [VERSION_CHECK_PATH], {
      cwd: pluginRoot,
      env: {
        ...process.env,
        PATH: `${fakeBinDir}:${process.env.PATH ?? ''}`,
        CLAUDE_PLUGIN_ROOT: pluginRoot,
        MEMINDEX_DATA_DIR: join(pluginRoot, '.memindex'),
        CLAUDE_CONFIG_DIR: join(pluginRoot, '.claude'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stderr = '';
    let stdout = '';
    let timer: ReturnType<typeof setTimeout> | null = null;

    try {
      child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
      child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });

      child.stdin.end();

      timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        reject(new Error(`version-check subprocess exceeded ${SPAWN_TIMEOUT_MS}ms`));
      }, SPAWN_TIMEOUT_MS);

      child.on('close', (code) => {
        if (timer) clearTimeout(timer);
        resolveResult({ stderr, stdout, code });
      });
      child.on('error', (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch {}
      reject(err);
    }
  });
}

function writeFakePackage(
  pluginRoot: string,
  name: string,
  exportsMap: Record<string, string>,
): void {
  const pkgDir = join(pluginRoot, 'node_modules', ...name.split('/'));
  mkdirSync(pkgDir, { recursive: true });

  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify({ name, version: '0.0.0', type: 'module', exports: exportsMap }),
  );

  for (const target of Object.values(exportsMap)) {
    const rel = target.replace(/^\.\//, '');
    const stubPath = join(pkgDir, ...rel.split('/'));
    mkdirSync(dirname(stubPath), { recursive: true });
    writeFileSync(stubPath, 'export default {};\n');
  }
}

function writeFakeBinOnlyPackage(pluginRoot: string, name: string, binName: string): void {
  const pkgDir = join(pluginRoot, 'node_modules', ...name.split('/'));
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify({ name, version: '0.0.0', bin: { [binName]: './cli.js' } }),
  );
  writeFileSync(join(pkgDir, 'cli.js'), '#!/usr/bin/env node\n');
}

function resolvesFromPluginTree(pluginRoot: string, specifier: string): boolean {
  const nodeModulesPath = join(pluginRoot, 'node_modules');
  const probe = [
    "const { createRequire } = require('module');",
    "const { join } = require('path');",
    `const nm = ${JSON.stringify(nodeModulesPath)};`,
    "const req = createRequire(join(nm, 'noop.js'));",
    `req.resolve(${JSON.stringify(specifier)}, { paths: [nm] });`,
  ].join('\n');
  const probeResult = spawnSync(NODE_BIN, ['-e', probe], {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return probeResult.status === 0;
}

function fakeInstallLinesFor(
  pluginRoot: string,
  name: string,
  exportsMap: Record<string, string>,
): string[] {
  const pkgDir = join(pluginRoot, 'node_modules', ...name.split('/'));
  const manifest = JSON.stringify({ name, version: '0.0.0', type: 'module', exports: exportsMap });
  const lines = [
    `  mkdir -p "${pkgDir}"`,
    `  cat > "${pkgDir}/package.json" <<'PKGJSON'`,
    manifest,
    'PKGJSON',
  ];
  for (const target of Object.values(exportsMap)) {
    const rel = target.replace(/^\.\//, '');
    const stubPath = join(pkgDir, ...rel.split('/'));
    lines.push(`  mkdir -p "${dirname(stubPath)}"`);
    lines.push(`  printf 'export default {};\\n' > "${stubPath}"`);
  }
  return lines;
}

type BunBehavior =
  | 'install-zod'
  | 'install-zod-and-late-dep'
  | 'noop-zero'
  | 'partial-then-fail';

function makeFreshPlugin(
  name: string,
  bunBehavior: BunBehavior = 'install-zod',
  dependencies: Record<string, string> = { zod: '^3.0.0' },
): { pluginRoot: string; fakeBinDir: string } {
  const pluginRoot = join(tmpRoot, name);
  mkdirSync(pluginRoot, { recursive: true });
  writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({
    name: 'fake-plugin',
    version: '0.0.0',
    dependencies,
  }));
  writeFileSync(join(pluginRoot, '.install-version'), JSON.stringify({ version: '0.0.0' }));

  const fakeBinDir = join(pluginRoot, '.bin');
  mkdirSync(fakeBinDir, { recursive: true });

  const fakeBunPath = join(fakeBinDir, 'bun');
  let installBody: string[];
  if (bunBehavior === 'install-zod') {
    installBody = [...fakeInstallLinesFor(pluginRoot, 'zod', ZOD_COMPLETE_EXPORTS), '  exit 0'];
  } else if (bunBehavior === 'install-zod-and-late-dep') {
    installBody = [
      ...fakeInstallLinesFor(pluginRoot, 'zod', ZOD_COMPLETE_EXPORTS),
      ...fakeInstallLinesFor(pluginRoot, 'late-added-dep', { '.': './index.js' }),
      '  exit 0',
    ];
  } else if (bunBehavior === 'noop-zero') {
    installBody = [
      '  echo "fake bun integrity check silently failed" 1>&2',
      '  exit 0',
    ];
  } else {
    installBody = [
      `  mkdir -p "${pluginRoot}/node_modules/zod"`,
      `  : > "${pluginRoot}/${PARTIAL_FETCH_ARTIFACT_REL}"`,
      '  echo "fake bun install failure mid-fetch" 1>&2',
      '  exit 42',
    ];
  }

  const fakeBunScript = [
    '#!/usr/bin/env bash',
    'if [ "$1" = "--version" ]; then echo 9.9.9; exit 0; fi',
    'if [ "$1" = "install" ]; then',
    `  : > "${join(pluginRoot, BUN_INVOKED_MARKER)}"`,
    ...installBody,
    'fi',
    'exit 0',
  ].join('\n') + '\n';
  writeFileSync(fakeBunPath, fakeBunScript);
  chmodSync(fakeBunPath, 0o755);

  return { pluginRoot, fakeBinDir };
}

function bunWasInvoked(pluginRoot: string): boolean {
  return existsSync(join(pluginRoot, BUN_INVOKED_MARKER));
}

beforeAll(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'version-check-deps-'));
});

afterAll(() => {
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
});

describe.skipIf(SKIP_NON_UNIX)('version-check Setup-phase ensurePluginDependencies (gh #2649, #3755)', () => {
  test('installs plugin dependencies when node_modules is missing on fresh extract', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('plugin-fresh');

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain(INSTALL_DIAGNOSTIC);
    expect(stderr).toContain(INSTALL_SUCCESS_DIAGNOSTIC);
    expect(resolvesFromPluginTree(pluginRoot, 'zod')).toBe(true);
    expect(resolvesFromPluginTree(pluginRoot, 'zod/v3')).toBe(true);
  });

  test('installs when node_modules exists but is empty (gh #3755)', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('plugin-empty-node-modules');
    mkdirSync(join(pluginRoot, 'node_modules'), { recursive: true });

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain(INSTALL_DIAGNOSTIC);
    expect(stderr).toContain('missing: zod');
    expect(bunWasInvoked(pluginRoot)).toBe(true);
    expect(stderr).toContain(INSTALL_SUCCESS_DIAGNOSTIC);
    expect(resolvesFromPluginTree(pluginRoot, 'zod/v3')).toBe(true);
  });

  test('preserves a partial node_modules after a failed install and retries on the next run', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('plugin-partial-fail', 'partial-then-fail');

    const first = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(first.code).toBe(0);
    expect(first.stderr).toContain(INSTALL_FAILURE_DIAGNOSTIC);
    expect(first.stderr).toContain('exit 42');
    expect(existsSync(join(pluginRoot, 'node_modules'))).toBe(true);
    expect(existsSync(join(pluginRoot, PARTIAL_FETCH_ARTIFACT_REL))).toBe(true);

    rmSync(join(pluginRoot, BUN_INVOKED_MARKER), { force: true });
    const second = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(second.code).toBe(0);
    expect(bunWasInvoked(pluginRoot)).toBe(true);
    expect(second.stderr).toContain(INSTALL_DIAGNOSTIC);
    expect(second.stderr).toContain(INSTALL_FAILURE_DIAGNOSTIC);
    expect(second.stderr).toContain('exit 42');
    expect(existsSync(join(pluginRoot, PARTIAL_FETCH_ARTIFACT_REL))).toBe(true);
  });

  test('skips install when the declared closure fully resolves', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('plugin-complete-tree');
    writeFakePackage(pluginRoot, 'zod', ZOD_COMPLETE_EXPORTS);

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).not.toContain(INSTALL_DIAGNOSTIC);
    expect(bunWasInvoked(pluginRoot)).toBe(false);
  });

  test('detects and names a missing scoped dependency', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin(
      'plugin-missing-scoped',
      'noop-zero',
      { zod: '^3.0.0', '@fake-scope/missing-pkg': '^1.0.0' },
    );
    writeFakePackage(pluginRoot, 'zod', ZOD_COMPLETE_EXPORTS);

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain(`${INSTALL_DIAGNOSTIC} (missing: @fake-scope/missing-pkg)`);
    expect(bunWasInvoked(pluginRoot)).toBe(true);
  });

  test('treats a bin-only dependency as present, not missing (gh #2730)', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin(
      'plugin-bin-only-dep',
      'install-zod',
      { zod: '^3.0.0', 'faux-cli': '^1.0.0' },
    );
    writeFakePackage(pluginRoot, 'zod', ZOD_COMPLETE_EXPORTS);
    writeFakeBinOnlyPackage(pluginRoot, 'faux-cli', 'faux');

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).not.toContain('faux-cli');
    expect(stderr).not.toContain(INSTALL_DIAGNOSTIC);
    expect(bunWasInvoked(pluginRoot)).toBe(false);
  });

  test('detects an unresolvable zod subpath even when zod itself resolves (gh #3755)', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('plugin-zod-missing-subpath', 'noop-zero');
    writeFakePackage(pluginRoot, 'zod', {
      '.': './index.js',
      './v4': './v4/index.js',
      './v4-mini': './v4-mini/index.js',
    });

    expect(resolvesFromPluginTree(pluginRoot, 'zod')).toBe(true);
    expect(resolvesFromPluginTree(pluginRoot, 'zod/v3')).toBe(false);

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain(`${INSTALL_DIAGNOSTIC} (missing: zod/v3)`);
    expect(bunWasInvoked(pluginRoot)).toBe(true);
  });

  test('reports failure when bun install exits 0 but installs nothing (gh #3755)', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('plugin-exit-zero-noop', 'noop-zero');

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain(INSTALL_DIAGNOSTIC);
    expect(stderr).toContain(INSTALL_INCOMPLETE_DIAGNOSTIC);
    expect(stderr).toContain('zod');
    expect(stderr).not.toContain(INSTALL_SUCCESS_DIAGNOSTIC);
  });

  test('detects and repairs a dependency added to the manifest after a complete install (gh #3755)', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin(
      'plugin-newly-added-dep',
      'install-zod-and-late-dep',
      { zod: '^3.0.0', 'late-added-dep': '^1.0.0' },
    );
    writeFakePackage(pluginRoot, 'zod', ZOD_COMPLETE_EXPORTS);
    expect(resolvesFromPluginTree(pluginRoot, 'late-added-dep')).toBe(false);

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain(`${INSTALL_DIAGNOSTIC} (missing: late-added-dep)`);
    expect(stderr).toContain(INSTALL_SUCCESS_DIAGNOSTIC);
    expect(resolvesFromPluginTree(pluginRoot, 'late-added-dep')).toBe(true);
  });

  test('does not accept a dependency resolved from OUTSIDE the plugin tree (gh #3872 review)', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('leak-host/plugin');
    mkdirSync(join(pluginRoot, 'node_modules'), { recursive: true });
    writeFakePackage(join(tmpRoot, 'leak-host'), 'zod', ZOD_COMPLETE_EXPORTS);

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain(`${INSTALL_DIAGNOSTIC} (missing: zod)`);
    expect(stderr).toContain(INSTALL_SUCCESS_DIAGNOSTIC);
    expect(existsSync(join(pluginRoot, 'node_modules', 'zod', 'package.json'))).toBe(true);
  });
});

describe.skipIf(SKIP_NON_UNIX)('version-check install marker self-heal (#3092)', () => {
  const RUNTIME_NOT_SET_UP_HINT = 'runtime not yet set up';

  function readMarker(pluginRoot: string): Record<string, unknown> {
    return JSON.parse(readFileSync(join(pluginRoot, '.install-version'), 'utf-8'));
  }

  test('writes the marker for a complete marketplace-only install and stays quiet', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('marker-missing-complete');
    rmSync(join(pluginRoot, '.install-version'));
    writeFakePackage(pluginRoot, 'zod', ZOD_COMPLETE_EXPORTS);

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).not.toContain(RUNTIME_NOT_SET_UP_HINT);
    expect(bunWasInvoked(pluginRoot)).toBe(false);
    const marker = readMarker(pluginRoot);
    expect(marker.version).toBe('0.0.0');
    expect(typeof marker.installedAt).toBe('string');
    expect(marker.bun).toBe('9.9.9');
  });

  test('writes the marker after it installs the missing dependencies', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('marker-missing-installs');
    rmSync(join(pluginRoot, '.install-version'));

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain(INSTALL_SUCCESS_DIAGNOSTIC);
    expect(stderr).not.toContain(RUNTIME_NOT_SET_UP_HINT);
    expect(readMarker(pluginRoot).version).toBe('0.0.0');
  });

  test('refreshes a stale marker instead of nagging when the closure is complete', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('marker-stale-complete');
    writeFileSync(join(pluginRoot, '.install-version'), JSON.stringify({ version: '0.0.0-old' }));
    writeFakePackage(pluginRoot, 'zod', ZOD_COMPLETE_EXPORTS);

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).not.toContain('upgraded to v');
    expect(readMarker(pluginRoot).version).toBe('0.0.0');
  });

  test('keeps the marker absent and names the missing modules when the install fails', async () => {
    const { pluginRoot, fakeBinDir } = makeFreshPlugin('marker-missing-install-fails', 'partial-then-fail');
    rmSync(join(pluginRoot, '.install-version'));

    const { stderr, code } = await runVersionCheck(pluginRoot, fakeBinDir);

    expect(code).toBe(0);
    expect(stderr).toContain('plugin dependencies missing (zod');
    expect(stderr).toContain('npx memindex@latest install');
    expect(existsSync(join(pluginRoot, '.install-version'))).toBe(false);
    expect(existsSync(join(pluginRoot, PARTIAL_FETCH_ARTIFACT_REL))).toBe(true);
  });
});
