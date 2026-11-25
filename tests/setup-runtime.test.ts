import { removeTree } from '../src/shared/safe-remove.js';
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync, readdirSync } from 'fs';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { gzipSync } from 'zlib';
import {
  readInstallMarker,
  writeInstallMarker,
  isInstallCurrent,
  platformBunRemediation,
  platformUvRemediation,
  bunCommonPaths,
  uvCommonPaths,
  installPluginDependencies,
  provisionTreeSitterCli,
} from '../src/npx-cli/install/setup-runtime';
import { ensureTreeSitterCliBinary, isTreeSitterCliBinaryUsable, treeSitterCliBinaryPath } from '../src/services/smart-file-read/tree-sitter-cli-provision';
import { treeSitterReleaseAssetUrl } from '../src/services/smart-file-read/tree-sitter-cli-checksums';
import { createInstallSummary, InstallAbortError } from '../src/npx-cli/install/error-reporter';
import { ErrorSeverity } from '../src/npx-cli/install/error-taxonomy';
import { IS_WINDOWS } from '../src/npx-cli/utils/paths';

const SETUP_RUNTIME_SOURCE_PATH = join(import.meta.dir, '..', 'src', 'npx-cli', 'install', 'setup-runtime.ts');
const SHARED_SPAWN_SOURCE_PATH = join(import.meta.dir, '..', 'src', 'shared', 'spawn.ts');
const DOCTOR_SOURCE_PATH = join(import.meta.dir, '..', 'src', 'npx-cli', 'commands', 'doctor.ts');

function probeBunVersion(): string | null {
  try {
    const result = spawnSync('bun', ['--version'], {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return result.status === 0 ? result.stdout.trim() : null;
  } catch {
    return null;
  }
}

describe('setup-runtime install marker', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(
      tmpdir(),
      `setup-runtime-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      removeTree(tempDir, tmpdir());
    } catch {
    }
  });

  describe('readInstallMarker', () => {
    it('returns null when marker file is missing', () => {
      expect(readInstallMarker(tempDir)).toBeNull();
    });

    it('returns null when marker file is invalid JSON', () => {
      writeFileSync(join(tempDir, '.install-version'), 'not valid json');
      expect(readInstallMarker(tempDir)).toBeNull();
    });

    it('returns parsed marker when file is valid', () => {
      writeInstallMarker(tempDir, '1.2.3', '1.0.0', '0.5.0');
      const marker = readInstallMarker(tempDir);
      expect(marker).not.toBeNull();
      expect(marker?.version).toBe('1.2.3');
      expect(marker?.bun).toBe('1.0.0');
      expect(marker?.uv).toBe('0.5.0');
    });

    it('returns parsed marker when file is a legacy plain-text version', () => {
      writeFileSync(join(tempDir, '.install-version'), '12.4.4\n');
      const marker = readInstallMarker(tempDir);
      expect(marker).toEqual({ version: '12.4.4' });
    });

    it('normalizes a leading v in legacy plain-text versions', () => {
      writeFileSync(join(tempDir, '.install-version'), 'v12.4.4\n');
      const marker = readInstallMarker(tempDir);
      expect(marker).toEqual({ version: '12.4.4' });
    });
  });

  describe('writeInstallMarker', () => {
    it('writes a JSON file with the canonical schema { version, bun, uv, installedAt }', () => {
      writeInstallMarker(tempDir, '12.4.7', '1.2.0', '0.4.18');

      const path = join(tempDir, '.install-version');
      expect(existsSync(path)).toBe(true);

      const parsed = JSON.parse(readFileSync(path, 'utf-8'));
      expect(parsed.version).toBe('12.4.7');
      expect(parsed.bun).toBe('1.2.0');
      expect(parsed.uv).toBe('0.4.18');
      expect(typeof parsed.installedAt).toBe('string');
      expect(() => new Date(parsed.installedAt).toISOString()).not.toThrow();
    });

    it('only writes the four documented fields', () => {
      writeInstallMarker(tempDir, '1.0.0', '1.0.0', '0.1.0');
      const parsed = JSON.parse(readFileSync(join(tempDir, '.install-version'), 'utf-8'));
      expect(Object.keys(parsed).sort()).toEqual(['bun', 'installedAt', 'uv', 'version'].sort());
    });
  });

  describe('isInstallCurrent', () => {
    it('returns false when node_modules is missing', () => {
      writeInstallMarker(tempDir, '1.0.0', '1.0.0', '0.1.0');
      expect(isInstallCurrent(tempDir, '1.0.0')).toBe(false);
    });

    it('returns false when marker is missing (but node_modules exists)', () => {
      mkdirSync(join(tempDir, 'node_modules'));
      expect(isInstallCurrent(tempDir, '1.0.0')).toBe(false);
    });

    it('returns false when marker version does not match expected', () => {
      mkdirSync(join(tempDir, 'node_modules'));
      const bunVersion = probeBunVersion() ?? '1.0.0';
      writeInstallMarker(tempDir, '1.0.0', bunVersion, '0.1.0');
      expect(isInstallCurrent(tempDir, '2.0.0')).toBe(false);
    });

    it('returns true when marker matches version and bun version matches', () => {
      const bunVersion = probeBunVersion();
      if (!bunVersion) {
        return;
      }
      mkdirSync(join(tempDir, 'node_modules'));
      writeInstallMarker(tempDir, '1.0.0', bunVersion, '0.1.0');
      expect(isInstallCurrent(tempDir, '1.0.0')).toBe(true);
    });

    it('returns false for a matching legacy plain-text marker when bun is available', () => {
      const bunVersion = probeBunVersion();
      if (!bunVersion) {
        return;
      }
      mkdirSync(join(tempDir, 'node_modules'));
      writeFileSync(join(tempDir, '.install-version'), '1.0.0\n');
      expect(isInstallCurrent(tempDir, '1.0.0')).toBe(false);
    });
  });

  describe('platform remediation strings (Phase 5)', () => {
    it('bun remediation is non-empty and references Bun install', () => {
      const text = platformBunRemediation();
      expect(text.length).toBeGreaterThan(0);
      expect(text).toContain('Bun');
      expect(text).toContain('memindex install');
    });

    it('uv remediation is non-empty and references uv install', () => {
      const text = platformUvRemediation();
      expect(text.length).toBeGreaterThan(0);
      expect(text.toLowerCase()).toContain('uv');
      expect(text).toContain('memindex install');
    });
  });
});

describe('setup-runtime binary detection honours installer env vars', () => {
  const bunName = IS_WINDOWS ? 'bun.exe' : 'bun';
  const uvName = IS_WINDOWS ? 'uv.exe' : 'uv';

  it('bunCommonPaths honours BUN_INSTALL', () => {
    const paths = bunCommonPaths({ BUN_INSTALL: '/opt/bun' });
    expect(paths).toContain(join('/opt/bun', 'bin', bunName));
  });

  it('uvCommonPaths honours UV_INSTALL_DIR', () => {
    const paths = uvCommonPaths({ UV_INSTALL_DIR: '/opt/uv/bin' });
    expect(paths).toContain(join('/opt/uv/bin', uvName));
  });

  it('uvCommonPaths honours XDG_BIN_HOME', () => {
    const paths = uvCommonPaths({ XDG_BIN_HOME: '/xdg/bin' });
    expect(paths).toContain(join('/xdg/bin', uvName));
  });

  it('bunCommonPaths returns absolute paths and no duplicates', () => {
    const paths = bunCommonPaths({ BUN_INSTALL: '/opt/bun' });
    expect(paths.length).toBe(new Set(paths).size);
    expect(paths.every(p => p.length > 0)).toBe(true);
  });
});

describe('installPluginDependencies passes the bun path as an argument, not through a shell', () => {
  it('runs a bun path containing spaces and injection syntax without evaluating it', async () => {
    if (IS_WINDOWS) return;

    const unique = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const marker = join(tmpdir(), `pwned-${unique}`);
    const base = join(tmpdir(), `bun space $(touch ${marker}) ${unique}`);
    const targetDir = join(base, 'target');
    const argsFile = join(tmpdir(), `args-${unique}.txt`);
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(targetDir, 'package.json'), JSON.stringify({ dependencies: {} }));

    const fakeBun = join(base, 'bun');
    writeFileSync(fakeBun, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\nexit 0\n`);
    chmodSync(fakeBun, 0o755);

    try {
      await installPluginDependencies(targetDir, fakeBun);
      const recorded = readFileSync(argsFile, 'utf-8').trim().split('\n');
      expect(recorded).toEqual(['install', '--frozen-lockfile', '--ignore-scripts']);
      expect(existsSync(marker)).toBe(false);
    } finally {
      removeTree(base, tmpdir());
      rmSync(marker, { force: true });
      rmSync(argsFile, { force: true });
    }
  });
});

describe('setup-runtime Windows spawn hygiene', () => {
  it('does not use shell: IS_WINDOWS for bun/uv version probes', () => {
    const source = readFileSync(SETUP_RUNTIME_SOURCE_PATH, 'utf-8');
    const sharedSpawnSource = readFileSync(SHARED_SPAWN_SOURCE_PATH, 'utf-8');
    const toolPathSource = readFileSync(join(import.meta.dir, '../src/npx-cli/install/tool-path.ts'), 'utf-8');
    expect(source).not.toContain('shell: IS_WINDOWS');
    expect(source).toContain('spawnVersionProbe');
    expect(toolPathSource).toContain('buildSpawnSyncInvocation(command, args, options)');
    expect(toolPathSource).toContain('lookupWindowsCommand(command)');
    expect(sharedSpawnSource).toContain("spawnSync(windowsWhereExecutablePath(), [command]");
    expect(sharedSpawnSource).toContain('windowsHide: true');
  });
});

describe('doctor marketplace runtime hygiene', () => {
  it('checks the executable marketplace root marker, not only node_modules', () => {
    const source = readFileSync(DOCTOR_SOURCE_PATH, 'utf-8');
    expect(source).toContain("name: 'Marketplace runtime'");
    expect(source).toContain('isInstallCurrent(marketplaceDir, readPluginVersion())');
    expect(source).toContain('no npx install marker');
    expect(source).toContain('install marker stale');
  });
});

describe('tree-sitter CLI provisioning (#2910)', () => {
  const TREE_SITTER_BINARY_NAME = process.platform === 'win32' ? 'tree-sitter.exe' : 'tree-sitter';
  const TREE_SITTER_INSTALL_TIMEOUT_MS = 30_000;
  const REPO_TREE_SITTER_BINARY = join(import.meta.dir, '..', 'node_modules', 'tree-sitter-cli', TREE_SITTER_BINARY_NAME);
  let tempDir: string;
  let previousDataDir: string | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'tree-sitter-provision-'));
    previousDataDir = process.env.MEMINDEX_DATA_DIR;
    process.env.MEMINDEX_DATA_DIR = join(tempDir, 'data');
  });

  afterEach(() => {
    if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
    else process.env.MEMINDEX_DATA_DIR = previousDataDir;
    removeTree(tempDir, tmpdir());
  });

  function writeCliPackage(installScript?: string): string {
    const cliDir = join(tempDir, 'node_modules', 'tree-sitter-cli');
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(join(cliDir, 'package.json'), JSON.stringify({ name: 'tree-sitter-cli', version: '0.26.9', bin: { 'tree-sitter': 'tree-sitter' } }));
    if (installScript !== undefined) writeFileSync(join(cliDir, 'install.js'), installScript);
    return cliDir;
  }

  function copyRealBinaryInto(cliDir: string): void {
    const target = join(cliDir, TREE_SITTER_BINARY_NAME);
    copyFileSync(REPO_TREE_SITTER_BINARY, target);
    if (process.platform !== 'win32') chmodSync(target, 0o755);
  }

  const materializingInstallScript = (): string => [
    `const fs = require('fs');`,
    `const target = require('path').join(process.cwd(), ${JSON.stringify(TREE_SITTER_BINARY_NAME)});`,
    `fs.copyFileSync(${JSON.stringify(REPO_TREE_SITTER_BINARY)}, target);`,
    process.platform === 'win32' ? '' : 'fs.chmodSync(target, 0o755);',
  ].join('\n');

  const partialDownloadScript = (exitStatement: string): string => [
    `require('fs').writeFileSync(require('path').join(process.cwd(), ${JSON.stringify(TREE_SITTER_BINARY_NAME)}), 'half a download');`,
    exitStatement,
  ].join('\n');

  const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');
  const pinRepoBinary = () => sha256(readFileSync(REPO_TREE_SITTER_BINARY));

  function expectNothingLeftInPlace(cliDir: string): void {
    expect(existsSync(treeSitterCliBinaryPath(tempDir))).toBe(false);
    expect(readdirSync(cliDir).filter(entry => entry.startsWith('.provision-'))).toEqual([]);
  }

  // Stands in for the direct download of the release asset, so no test reaches
  // the network; `downloads` lists every URL asked for.
  function releaseAssetServing(answer: () => Buffer) {
    const downloads: string[] = [];
    const download = async (url: string): Promise<Buffer> => {
      downloads.push(url);
      return answer();
    };
    return { download, downloads };
  }
  const releaseAssetUnavailable = () => releaseAssetServing(() => {
    throw new Error('GET release asset answered HTTP 503');
  });

  it('runs the package install script when the executable is missing', async () => {
    const cliDir = writeCliPackage(materializingInstallScript());

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, pinRepoBinary)).resolves.toBe('release');
    expect(existsSync(treeSitterCliBinaryPath(tempDir))).toBe(true);
    expect(readdirSync(cliDir).filter(entry => entry.startsWith('.provision-'))).toEqual([]);
  });

  // The File Read Gate and the parser only check that the executable exists, so
  // a half-written one would send Claude to smart_outline, which cannot parse.
  it('leaves no executable in place when the download fails partway and the direct download fails too', async () => {
    const cliDir = writeCliPackage(partialDownloadScript('process.exitCode = 2;'));
    const { download, downloads } = releaseAssetUnavailable();

    const provisioning = ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, pinRepoBinary, undefined, download);
    // The install script's own error, with the direct download's reason added.
    await expect(provisioning).rejects.toMatchObject({ code: 2 });
    await expect(provisioning).rejects.toThrow('Downloading the release asset directly failed too: GET release asset answered HTTP 503');
    expect(downloads).toEqual([treeSitterReleaseAssetUrl('0.26.9')!]);
    expectNothingLeftInPlace(cliDir);
  });

  // The timeout is one budget for both attempts: a script that used it up gets
  // no second download on top.
  it('leaves no executable in place when the download is killed by the timeout', async () => {
    const cliDir = writeCliPackage(partialDownloadScript('setTimeout(() => {}, 5000);'));
    const { download, downloads } = releaseAssetServing(() => gzipSync(readFileSync(REPO_TREE_SITTER_BINARY)));

    await expect(ensureTreeSitterCliBinary(tempDir, 1000, pinRepoBinary, undefined, download)).rejects.toMatchObject({ killed: true });
    expect(downloads).toEqual([]);
    expectNothingLeftInPlace(cliDir);
  });

  // tree-sitter-cli's install.js turns keep-alive off and has no error handler:
  // on some networks its request is reset every time ("socket hang up") while a
  // plain fetch of the same asset succeeds.
  it('downloads the release asset directly when the install script fails', async () => {
    const cliDir = writeCliPackage("console.error('Error: socket hang up'); process.exitCode = 1;");
    const { download, downloads } = releaseAssetServing(() => gzipSync(readFileSync(REPO_TREE_SITTER_BINARY)));

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, pinRepoBinary, undefined, download)).resolves.toBe('release');
    expect(downloads).toEqual([treeSitterReleaseAssetUrl('0.26.9')!]);
    expect(sha256(readFileSync(treeSitterCliBinaryPath(tempDir)))).toBe(pinRepoBinary());
    expect(await isTreeSitterCliBinaryUsable(tempDir)).toBe(true);
    expect(readdirSync(cliDir).filter(entry => entry.startsWith('.provision-'))).toEqual([]);
  });

  // install.js can also exit 0 after the connection drops mid-transfer, leaving
  // a truncated executable.
  it('downloads the release asset directly when the install script exits 0 on a truncated executable', async () => {
    writeCliPackage(partialDownloadScript(''));
    const { download, downloads } = releaseAssetServing(() => gzipSync(readFileSync(REPO_TREE_SITTER_BINARY)));

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, pinRepoBinary, undefined, download)).resolves.toBe('release');
    expect(downloads).toHaveLength(1);
    expect(sha256(readFileSync(treeSitterCliBinaryPath(tempDir)))).toBe(pinRepoBinary());
  });

  it('does not download directly when the install script delivers the pinned executable', async () => {
    writeCliPackage(materializingInstallScript());
    const { download, downloads } = releaseAssetServing(() => gzipSync(readFileSync(REPO_TREE_SITTER_BINARY)));

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, pinRepoBinary, undefined, download)).resolves.toBe('release');
    expect(downloads).toEqual([]);
  });

  // The direct download gets no more trust than install.js: the pinned digest
  // decides, before anything runs.
  it.skipIf(process.platform === 'win32')('refuses, without running it, a directly downloaded executable whose SHA-256 is not the pinned one', async () => {
    const ranMarker = join(tempDir, 'direct-download-ran');
    const cliDir = writeCliPackage("console.error('Error: socket hang up'); process.exitCode = 1;");
    const { download } = releaseAssetServing(() => gzipSync(Buffer.from(`#!/bin/sh\ntouch '${ranMarker}'\necho 'tree-sitter 0.26.9'\n`)));

    const provisioning = ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, pinRepoBinary, undefined, download);
    await expect(provisioning).rejects.toMatchObject({ code: 1 });
    await expect(provisioning).rejects.toThrow(/directly failed too: .* not the pinned [0-9a-f]{64}; it was not run/);
    expect(existsSync(ranMarker)).toBe(false);
    expectNothingLeftInPlace(cliDir);
  });

  it('leaves no executable in place when the direct download is not a gzip stream', async () => {
    const cliDir = writeCliPackage("console.error('Error: socket hang up'); process.exitCode = 1;");
    const { download } = releaseAssetServing(() => gzipSync(readFileSync(REPO_TREE_SITTER_BINARY)).subarray(0, 12));

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, pinRepoBinary, undefined, download))
      .rejects.toThrow('Downloading the release asset directly failed too');
    expectNothingLeftInPlace(cliDir);
  });

  it('never moves an executable that does not answer --version into place', async () => {
    const cliDir = writeCliPackage(partialDownloadScript(''));

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, () => sha256('half a download')))
      .rejects.toThrow('matches the pinned SHA-256 but cannot run on this system');
    expectNothingLeftInPlace(cliDir);
  });

  it.skipIf(process.platform === 'win32')('refuses, without running it, an executable whose SHA-256 is not the pinned one', async () => {
    const ranMarker = join(tempDir, 'downloaded-executable-ran');
    const cliDir = writeCliPackage([
      `const target = require('path').join(process.cwd(), 'tree-sitter');`,
      `require('fs').writeFileSync(target, ${JSON.stringify(`#!/bin/sh
touch '${ranMarker}'
echo 'tree-sitter 0.26.9'
`)});`,
      `require('fs').chmodSync(target, 0o755);`,
    ].join('\n'));

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, pinRepoBinary, undefined, releaseAssetUnavailable().download)).rejects.toThrow('not the pinned');
    expect(existsSync(ranMarker)).toBe(false);
    expectNothingLeftInPlace(cliDir);
  });

  it('downloads nothing when no SHA-256 is pinned for the package version', async () => {
    const downloadMarker = join(tempDir, 'install-script-ran');
    const cliDir = writeCliPackage(`require('fs').writeFileSync(${JSON.stringify(downloadMarker)}, '');`);

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, () => undefined)).rejects.toThrow('No SHA-256 is pinned');
    expect(existsSync(downloadMarker)).toBe(false);
    expectNothingLeftInPlace(cliDir);
  });

  it.skipIf(process.platform === 'win32')('closes stdin before accepting a package-local version response', async () => {
    const cliDir = writeCliPackage();
    const binaryPath = join(cliDir, 'tree-sitter');
    const script = [
      '#!/usr/bin/env node',
      "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('tree-sitter 0.26.8\\n'));",
    ].join('\n');
    writeFileSync(binaryPath, script);
    chmodSync(binaryPath, 0o755);

    // The digest is checked before any probe runs, so the fixture script is pinned.
    const startedAt = Date.now();
    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS, () => sha256(script))).resolves.toBe('already-usable');
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it('never borrows a tree-sitter package from an ancestor node_modules', async () => {
    copyRealBinaryInto(writeCliPackage());

    await expect(ensureTreeSitterCliBinary(join(tempDir, 'nested', 'cache'), TREE_SITTER_INSTALL_TIMEOUT_MS)).rejects.toThrow('install script not found');
  });

  it('rejects a tree-sitter package path that is not a directory', async () => {
    mkdirSync(join(tempDir, 'node_modules'), { recursive: true });
    writeFileSync(join(tempDir, 'node_modules', 'tree-sitter-cli'), 'not a directory');

    await expect(ensureTreeSitterCliBinary(tempDir, TREE_SITTER_INSTALL_TIMEOUT_MS)).rejects.toThrow('package path is not a directory');
  });

  it('install: a provisioning failure only warns, so the install still reaches sign-in', async () => {
    writeCliPackage("console.error('release asset unavailable'); process.exitCode = 2;");
    const summary = createInstallSummary();

    await expect(provisionTreeSitterCli(tempDir, ErrorSeverity.WARN_CONTINUE, summary, undefined, releaseAssetUnavailable().download)).resolves.toBe(false);

    expect(summary.warnings).toEqual([
      expect.objectContaining({
        component: 'tree-sitter-cli-cache',
        remediation: expect.stringContaining('npx memindex repair'),
      }),
    ]);
    expect(existsSync(join(tempDir, 'data', 'last-install-error.json'))).toBe(false);
  });

  it('repair: a provisioning failure aborts and keeps the provisioner output', async () => {
    writeCliPackage([
      "console.log('Downloading https://example/tree-sitter');",
      "console.error('release asset unavailable');",
      'process.exitCode = 2;',
    ].join('\n'));

    let caught: unknown = null;
    try {
      await provisionTreeSitterCli(tempDir, ErrorSeverity.ABORT, createInstallSummary(), undefined, releaseAssetUnavailable().download);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InstallAbortError);
    expect(caught).toMatchObject({
      category: { id: 'tree-sitter-cli-cache-provisioning-failed' },
      cause: { code: 2 },
    });
    const record = JSON.parse(readFileSync(join(tempDir, 'data', 'last-install-error.json'), 'utf-8'));
    expect(record.details).toContain('Downloading https://example/tree-sitter');
    expect(record.details).toContain('release asset unavailable');
    // Both attempts are on record, so the reader can tell a network problem from a bad asset.
    expect(record.details).toContain('Downloading the release asset directly failed too: GET release asset answered HTTP 503');
  });

  it('repair: reports a provisioner that runs past the install timeout', async () => {
    writeCliPackage('setTimeout(() => {}, 5000);');

    let caught: unknown = null;
    try {
      await provisionTreeSitterCli(tempDir, ErrorSeverity.ABORT, createInstallSummary(), 1000);
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({ cause: { killed: true } });
  });

  it('reports nothing when the CLI already works', async () => {
    // A real install's package version matches its executable, whose digest is pinned.
    const cliDir = writeCliPackage();
    const realVersion = JSON.parse(readFileSync(join(dirname(REPO_TREE_SITTER_BINARY), 'package.json'), 'utf-8')).version;
    writeFileSync(join(cliDir, 'package.json'), JSON.stringify({ name: 'tree-sitter-cli', version: realVersion, bin: { 'tree-sitter': 'tree-sitter' } }));
    copyRealBinaryInto(cliDir);
    const summary = createInstallSummary();

    await expect(provisionTreeSitterCli(tempDir, ErrorSeverity.ABORT, summary)).resolves.toBe(true);
    expect(summary.warnings).toEqual([]);
  });
});
