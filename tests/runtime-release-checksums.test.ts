import * as childProcess from 'node:child_process';
import { spawnSync } from 'child_process';
import { tarOf } from './helpers/fake-conda-package';
import { IS_WINDOWS } from '../src/npx-cli/utils/paths';
import type { RuntimeReleaseAssetDownload } from '../src/npx-cli/install/setup-runtime';
import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'fs';
import { createHash } from 'crypto';
import { basename, join, dirname } from 'path';
import { tmpdir } from 'os';
import { gzipSync, deflateRawSync, crc32 } from 'zlib';
import { removeTree } from '../src/shared/safe-remove.js';
import * as runtime from '../src/npx-cli/install/setup-runtime.js';
const { detectRuntimeLibc, runtimeReleaseAsset, parseRuntimeChecksum, installRuntimeRelease, bunCommonPaths, uvCommonPaths } = runtime as any;
function zipOf(entries: Record<string, Buffer>, deflated: string[] = []): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf-8');
    const method = deflated.includes(name) ? 8 : 0;
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, compressed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, end]);
}

describe('runtime libc detection', () => {
  function stubLdd() {
    return spyOn(childProcess, 'spawnSync').mockReturnValue({
      pid: 0, output: [], stdout: '', stderr: '', status: 0, signal: null,
    });
  }
  let ldd: ReturnType<typeof stubLdd>;

  beforeEach(() => { ldd = stubLdd(); });
  afterEach(() => { ldd.mockRestore(); });

  it.each([
    ['musl on stdout', 'musl libc (x86_64)\nVersion 1.2.5', '', 0, 'musl'],
    ['musl on stderr', '', 'musl libc (aarch64)\nVersion 1.2.5', 1, 'musl'],
    ['glibc', 'ldd (GNU libc) 2.40', '', 0, 'glibc'],
    ['empty output', '', '', 0, 'glibc'],
    ['missing ldd', null, null, null, 'glibc'],
  ] as const)('detects libc with %s', (_name, stdout, stderr, status, expected) => {
    ldd.mockReturnValue({
      pid: 0, output: [], stdout, stderr, status, signal: null,
      ...(status === null ? { error: Object.assign(new Error('spawnSync ldd ENOENT'), { code: 'ENOENT' }) } : {}),
    } as ReturnType<typeof spawnSync>);

    expect(detectRuntimeLibc('linux')).toBe(expected);
    expect(ldd).toHaveBeenCalledWith('ldd', ['--version'], {
      encoding: 'utf8', shell: false, stdio: ['ignore', 'pipe', 'pipe'], timeout: 1_000,
    });
    for (const tool of ['bun', 'uv'] as const) {
      for (const arch of ['x64', 'arm64']) {
        expect(runtimeReleaseAsset(tool, 'linux', arch)).toBe(runtimeReleaseAsset(tool, 'linux', arch, expected));
      }
    }
  });

  it('falls back to glibc when the probe throws', () => {
    ldd.mockImplementation(() => { throw new Error('ldd output could not be read'); });
    expect(detectRuntimeLibc('linux')).toBe('glibc');
    expect(runtimeReleaseAsset('bun', 'linux', 'x64')).toBe('bun-linux-x64.zip');
    expect(runtimeReleaseAsset('uv', 'linux', 'x64')).toBe('uv-x86_64-unknown-linux-gnu.tar.gz');
  });

  it.each(['darwin', 'win32'] as const)('does not probe ldd on %s', platform => {
    expect(detectRuntimeLibc(platform)).toBe('glibc');
    runtimeReleaseAsset('bun', platform, 'x64');
    runtimeReleaseAsset('uv', platform, 'arm64');
    expect(ldd).not.toHaveBeenCalled();
  });

  it('does not probe ldd when libc is overridden', () => {
    expect(runtimeReleaseAsset('bun', 'linux', 'x64', 'musl')).toBe('bun-linux-x64-musl.zip');
    expect(runtimeReleaseAsset('uv', 'linux', 'arm64', 'glibc')).toBe('uv-aarch64-unknown-linux-gnu.tar.gz');
    expect(ldd).not.toHaveBeenCalled();
  });
});

describe('verified runtime release installation', () => {
  let root: string;
  const executable = Buffer.from('#!/bin/sh\nexit 77\n');
  // Fixture binaries are not real executables; the probe tests below exercise a failing probe.
  const runs = { probeExecutable: () => true, isRosettaTranslated: () => false };
  const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
  const platforms = [
    ['linux', 'x64', 'glibc', 'bun-linux-x64.zip', 'uv-x86_64-unknown-linux-gnu.tar.gz'],
    ['linux', 'arm64', 'glibc', 'bun-linux-aarch64.zip', 'uv-aarch64-unknown-linux-gnu.tar.gz'],
    ['darwin', 'x64', 'glibc', 'bun-darwin-x64.zip', 'uv-x86_64-apple-darwin.tar.gz'],
    ['darwin', 'arm64', 'glibc', 'bun-darwin-aarch64.zip', 'uv-aarch64-apple-darwin.tar.gz'],
    ['win32', 'x64', 'glibc', 'bun-windows-x64.zip', 'uv-x86_64-pc-windows-msvc.zip'],
    ['win32', 'arm64', 'glibc', 'bun-windows-aarch64.zip', 'uv-aarch64-pc-windows-msvc.zip'],
    ['linux', 'x64', 'musl', 'bun-linux-x64-musl.zip', 'uv-x86_64-unknown-linux-musl.tar.gz'],
    ['linux', 'arm64', 'musl', 'bun-linux-aarch64-musl.zip', 'uv-aarch64-unknown-linux-musl.tar.gz'],
    ['darwin', 'x64', 'musl', 'bun-darwin-x64.zip', 'uv-x86_64-apple-darwin.tar.gz'],
    ['darwin', 'arm64', 'musl', 'bun-darwin-aarch64.zip', 'uv-aarch64-apple-darwin.tar.gz'],
    ['win32', 'x64', 'musl', 'bun-windows-x64.zip', 'uv-x86_64-pc-windows-msvc.zip'],
    ['win32', 'arm64', 'musl', 'bun-windows-aarch64.zip', 'uv-aarch64-pc-windows-msvc.zip'],
  ] as const;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'verified-runtime-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  function archiveFor(asset: string, includeUvx = true): Buffer {
    const stem = asset.replace(/\.(zip|tar\.gz)$/, '');
    const isWindows = asset.includes('windows');
    const primary = `${asset.startsWith('bun-') ? 'bun' : 'uv'}${isWindows ? '.exe' : ''}`;
    // Bun uses a wrapper directory; uv's Windows ZIP has root-level binaries.
    const prefix = isWindows && asset.startsWith('uv-') ? '' : `${stem}/`;
    const files: Record<string, Buffer> = { [`${prefix}${primary}`]: executable };
    if (asset.startsWith('uv-') && includeUvx) files[`${prefix}uvx${isWindows ? '.exe' : ''}`] = executable;
    return asset.endsWith('.zip') ? zipOf(files, Object.keys(files)) : gzipSync(tarOf(files));
  }

  function serving(asset: string, archive = archiveFor(asset), checksums = `${sha256(archive)}  ${asset}\n`) {
    const downloads: string[] = [];
    const download: RuntimeReleaseAssetDownload = async (url, timeoutMs) => {
      if (url.startsWith('https://api.github.com/')) return Buffer.from(JSON.stringify({ tag_name: 'fixture-release' }));
      downloads.push(url);
      expect(timeoutMs).toBeGreaterThan(0);
      const base = `https://github.com/${asset.startsWith('bun-') ? 'oven-sh/bun' : 'astral-sh/uv'}/releases/download/fixture-release/`;
      if (url === `${base}${asset}`) return archive;
      if (url === `${base}${asset.startsWith('bun-') ? 'SHASUMS256.txt' : `${asset}.sha256`}`) return Buffer.from(checksums);
      throw new Error(`Unexpected download: ${url}`);
    };
    return { download, downloads };
  }

  it('pins metadata, checksum and archive requests to one release', async () => {
    const asset = 'uv-x86_64-unknown-linux-gnu.tar.gz';
    const archive = archiveFor(asset);
    const urls: string[] = [];
    await installRuntimeRelease('uv', join(root, 'uv'), async (url: string) => {
      urls.push(url);
      if (url === 'https://api.github.com/repos/astral-sh/uv/releases/latest') return Buffer.from(JSON.stringify({ tag_name: '0.9.0' }));
      if (url === 'https://github.com/astral-sh/uv/releases/download/0.9.0/' + asset + '.sha256') return Buffer.from(`${sha256(archive)}  ${asset}\n`);
      if (url === 'https://github.com/astral-sh/uv/releases/download/0.9.0/' + asset) return archive;
      throw new Error('Unpinned request: ' + url);
    }, 'linux', 'x64', 'glibc', runs);
    expect(urls).toHaveLength(3);
  });

  it('leaves an existing uvx untouched when uv is a directory', async () => {
    const asset = 'uv-x86_64-unknown-linux-gnu.tar.gz';
    mkdirSync(join(root, 'uv'));
    writeFileSync(join(root, 'uvx'), 'old uvx');
    await expect(installRuntimeRelease('uv', join(root, 'uv'), serving(asset).download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow();
    expect(readFileSync(join(root, 'uvx'), 'utf8')).toBe('old uvx');
  });

  it('restores uvx when the primary rename fails after destination checks', async () => {
    const asset = 'uv-x86_64-unknown-linux-gnu.tar.gz';
    writeFileSync(join(root, 'uvx'), 'old uvx');
    writeFileSync(join(root, 'uv'), 'old uv');
    const fs = await import('fs');
    const originalRename = fs.renameSync;
    const rename = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === join(root, 'uv') && basename(String(from)) === 'uv') throw new Error('primary move failed');
      originalRename(from, to);
    });
    try {
      await expect(installRuntimeRelease('uv', join(root, 'uv'), serving(asset).download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow('primary move failed');
      expect(readFileSync(join(root, 'uvx'), 'utf8')).toBe('old uvx');
      expect(readFileSync(join(root, 'uv'), 'utf8')).toBe('old uv');
    } finally { rename.mockRestore(); }
  });

  it('selects uv installation settings without writing to a Chroma discovery override', () => {
    writeFileSync(join(root, 'uvx'), 'standalone uvx');
    expect((runtime as any).uvInstallPath({ MEMINDEX_CHROMA_UVX_PATH: join(root, 'uvx'), UV_INSTALL_DIR: join(root, 'owned') })).toBe(join(root, 'owned', IS_WINDOWS ? 'uv.exe' : 'uv'));
    expect(uvCommonPaths({ UV_UNMANAGED_INSTALL: join(root, 'unmanaged') })).toContain(join(root, 'unmanaged', IS_WINDOWS ? 'uv.exe' : 'uv'));
    expect((runtime as any).uvInstallPath({ UV_UNMANAGED_INSTALL: join(root, 'unmanaged') })).toBe(join(root, 'unmanaged', IS_WINDOWS ? 'uv.exe' : 'uv'));
  });

  it.each(platforms)('selects and installs verified assets for %s-%s (%s)', async (platform, arch, libc, bunAsset, uvAsset) => {
    for (const [tool, asset] of [['bun', bunAsset], ['uv', uvAsset]] as const) {
      expect(runtimeReleaseAsset(tool, platform, arch, libc)).toBe(asset);
      const binary = `${tool}${platform === 'win32' ? '.exe' : ''}`;
      const destination = join(root, tool, binary);
      const { download, downloads } = serving(asset);

      await installRuntimeRelease(tool, destination, download, platform, arch, libc, runs);

      expect(readFileSync(destination)).toEqual(executable);
      if (tool === 'uv') expect(readFileSync(join(dirname(destination), `uvx${platform === 'win32' ? '.exe' : ''}`))).toEqual(executable);
      if (platform !== 'win32' && !IS_WINDOWS) expect(statSync(destination).mode & 0o777).toBe(0o755);
      expect(downloads).toHaveLength(2);
      expect(readdirSync(dirname(destination)).some(name => name.startsWith('.runtime-'))).toBe(false);
    }
  });

  it.each([
    ['musl', '', 'musl libc (x86_64)', 1, 'bun-linux-x64-musl.zip', 'uv-x86_64-unknown-linux-musl.tar.gz'],
    ['glibc', 'ldd (GNU libc) 2.40', '', 0, 'bun-linux-x64.zip', 'uv-x86_64-unknown-linux-gnu.tar.gz'],
    ['missing ldd', null, null, null, 'bun-linux-x64.zip', 'uv-x86_64-unknown-linux-gnu.tar.gz'],
  ] as const)('installs the detected default assets with %s', async (_name, stdout, stderr, status, bunAsset, uvAsset) => {
    const ldd = spyOn(childProcess, 'spawnSync').mockReturnValue({
      pid: 0, output: [], stdout, stderr, status, signal: null,
      ...(status === null ? { error: Object.assign(new Error('spawnSync ldd ENOENT'), { code: 'ENOENT' }) } : {}),
    } as ReturnType<typeof spawnSync>);
    try {
      for (const [tool, asset] of [['bun', bunAsset], ['uv', uvAsset]] as const) {
        const destination = join(root, tool, tool);
        const { download, downloads } = serving(asset);
        await installRuntimeRelease(tool, destination, download, 'linux', 'x64', undefined, runs);
        expect(readFileSync(destination)).toEqual(executable);
        expect(downloads).toHaveLength(2);
      }
      expect(ldd).toHaveBeenCalledTimes(2);
    } finally {
      ldd.mockRestore();
    }
  });

  it('writes to the env-directed paths used by the unchanged probes', async () => {
    const destinations = [
      ['bun', bunCommonPaths({ BUN_INSTALL: join(root, 'bun') })[0]],
      ['uv', uvCommonPaths({ UV_INSTALL_DIR: join(root, 'uv') })[0]],
    ] as const;
    for (const [tool, destination] of destinations) {
      const asset = runtimeReleaseAsset(tool, process.platform, process.arch, 'glibc');
      await installRuntimeRelease(tool, destination, serving(asset).download, process.platform, process.arch, 'glibc', runs);
      expect(readFileSync(destination)).toEqual(executable);
    }
  });

  it.each(['bun', 'uv'] as const)('%s rejects unsupported platforms and architectures before downloading', async tool => {
    for (const [platform, arch] of [['freebsd', 'x64'], ['linux', 'ia32'], ['linux', 'riscv64']] as const) {
      const { download, downloads } = serving(runtimeReleaseAsset(tool, 'linux', 'x64', 'glibc'));
      await expect(installRuntimeRelease(tool, join(root, tool), download, platform, arch, 'glibc', runs))
        .rejects.toThrow(`No ${tool} release asset is known for ${platform}-${arch}`);
      expect(downloads).toEqual([]);
      expect(readdirSync(root)).toEqual([]);
    }
  });

  it.each(['bun-linux-x64.zip', 'uv-x86_64-unknown-linux-gnu.tar.gz'])('parses exact checksum entries for %s', asset => {
    const digest = sha256(Buffer.from('archive'));
    const checksums = `${'a'.repeat(64)}  ${asset}.extra\r\n${digest.toUpperCase()} *${asset}\r\n`;
    expect(parseRuntimeChecksum(checksums, asset)).toBe(digest);
    for (const name of [`${asset}.extra`, `${asset}-profile`, `prefix-${asset}`, `folder/${asset}`]) {
      expect(() => parseRuntimeChecksum(`${digest}  ${name}\n`, asset)).toThrow('Expected one SHA-256 entry');
    }
    expect(() => parseRuntimeChecksum(`${digest}\n`, asset)).toThrow('Expected one SHA-256 entry');
    expect(() => parseRuntimeChecksum(`${digest}  ${asset}\n${digest}  ${asset}\n`, asset)).toThrow('found 2');
  });

  it.each(['bun', 'uv'] as const)('%s rejects tampered bytes before trying to open them', async tool => {
    const asset = runtimeReleaseAsset(tool, 'linux', 'x64', 'glibc');
    const { download } = serving(asset, Buffer.from('not even an archive'), `${sha256(archiveFor(asset))}  ${asset}\n`);
    await expect(installRuntimeRelease(tool, join(root, tool), download, 'linux', 'x64', 'glibc', runs))
      .rejects.toThrow('it was not opened');
    expect(readdirSync(root)).toEqual([]);
  });

  it.each(['bun', 'uv'] as const)('%s rejects tampered, malformed, or missing checksums without installing', async tool => {
    const asset = runtimeReleaseAsset(tool, 'linux', 'x64', 'glibc');
    const archive = archiveFor(asset);
    for (const checksums of [`${'0'.repeat(64)}  ${asset}\n`, `not-a-digest  ${asset}\n`, `${sha256(archive)}  ${asset}.extra\n`, '']) {
      const { download } = serving(asset, archive, checksums);
      await expect(installRuntimeRelease(tool, join(root, tool), download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow();
      expect(readdirSync(root)).toEqual([]);
    }
  });

  it.each(['bun', 'uv'] as const)('%s leaves no files after either download fails', async tool => {
    const asset = runtimeReleaseAsset(tool, 'linux', 'x64', 'glibc');
    for (const failArchive of [false, true]) {
      const download: RuntimeReleaseAssetDownload = async url => {
        if (url.startsWith('https://api.github.com/')) return Buffer.from(JSON.stringify({ tag_name: 'fixture-release' }));
        if (failArchive && url.endsWith(tool === 'bun' ? 'SHASUMS256.txt' : '.sha256')) {
          return Buffer.from(`${sha256(archiveFor(asset))}  ${asset}\n`);
        }
        throw new Error('GET release asset answered HTTP 503');
      };
      await expect(installRuntimeRelease(tool, join(root, tool), download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow('HTTP 503');
      expect(readdirSync(root)).toEqual([]);
    }
  });

  it.each(['bun', 'uv'] as const)('%s leaves no binaries after verified but unextractable bytes', async tool => {
    const asset = runtimeReleaseAsset(tool, 'linux', 'x64', 'glibc');
    const { download } = serving(asset, Buffer.from('invalid archive with a matching digest'));
    await expect(installRuntimeRelease(tool, join(root, tool), download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow();
    expect(readdirSync(root)).toEqual([]);
  });

  it('rejects a truncated tar member even when its archive checksum matches', async () => {
    const asset = runtimeReleaseAsset('uv', 'linux', 'x64', 'glibc');
    const tar = tarOf({ 'uv-x86_64-unknown-linux-gnu/uv': executable });
    const { download } = serving(asset, gzipSync(tar.subarray(0, 1025)));
    await expect(installRuntimeRelease('uv', join(root, 'uv'), download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow('Truncated tar entry');
    expect(readdirSync(root)).toEqual([]);
  });

  it('requires the primary executable and ignores unrelated archive paths', async () => {
    for (const tool of ['bun', 'uv'] as const) {
      const asset = runtimeReleaseAsset(tool, 'linux', 'x64', 'glibc');
      const files = { [`other/${tool}`]: executable };
      const { download } = serving(asset, tool === 'bun' ? zipOf(files) : gzipSync(tarOf(files)));
      await expect(installRuntimeRelease(tool, join(root, tool), download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow(`No ${tool} executable`);
      expect(readdirSync(root)).toEqual([]);
    }
  });

  it('rejects duplicate executable entries before writing either one', async () => {
    const asset = runtimeReleaseAsset('bun', 'linux', 'x64', 'glibc');
    const { download } = serving(asset, zipOf({ bun: executable, 'bun-linux-x64/bun': executable }));
    await expect(installRuntimeRelease('bun', join(root, 'bun'), download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow('Duplicate bun');
    expect(readdirSync(root)).toEqual([]);
  });

  it('accepts stored ZIP entries as well as deflated ones', async () => {
    const asset = runtimeReleaseAsset('bun', 'linux', 'x64', 'glibc');
    await installRuntimeRelease('bun', join(root, 'bun'), serving(asset, zipOf({ 'bun-linux-x64/bun': executable })).download, 'linux', 'x64', 'glibc', runs);
    expect(readFileSync(join(root, 'bun'))).toEqual(executable);
  });

  it('rejects truncated ZIP data even when the archive checksum matches', async () => {
    const asset = runtimeReleaseAsset('bun', 'linux', 'x64', 'glibc');
    const archive = archiveFor(asset);
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE(archive.length, central + 20);
    await expect(installRuntimeRelease('bun', join(root, 'bun'), serving(asset, archive).download, 'linux', 'x64', 'glibc', runs))
      .rejects.toThrow('Truncated ZIP data');
    expect(readdirSync(root)).toEqual([]);
  });

  it('preserves an existing binary when a replacement fails verification', async () => {
    const asset = runtimeReleaseAsset('bun', 'linux', 'x64', 'glibc');
    const destination = join(root, 'bun');
    writeFileSync(destination, 'existing binary');
    const { download } = serving(asset, archiveFor(asset), `${'0'.repeat(64)}  ${asset}\n`);
    await expect(installRuntimeRelease('bun', destination, download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow('it was not opened');
    expect(readFileSync(destination, 'utf8')).toBe('existing binary');
    expect(readdirSync(root)).toEqual(['bun']);
  });

  it('installs uv without uvx when the archive omits the companion', async () => {
    const asset = runtimeReleaseAsset('uv', 'linux', 'x64', 'glibc');
    await installRuntimeRelease('uv', join(root, 'uv'), serving(asset, archiveFor(asset, false)).download, 'linux', 'x64', 'glibc', runs);
    expect(readdirSync(root)).toEqual(['uv']);
  });

  it('cleans staging files if moving a binary into place fails', async () => {
    const asset = runtimeReleaseAsset('bun', 'linux', 'x64', 'glibc');
    const destination = join(root, 'bun');
    mkdirSync(destination);
    await expect(installRuntimeRelease('bun', destination, serving(asset).download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow();
    expect(readdirSync(root)).toEqual(['bun']);
    expect(readdirSync(destination)).toEqual([]);
  });

  describe('only installs a build that runs here', () => {
    const bunX64 = 'bun-linux-x64.zip';
    const bunBaseline = 'bun-linux-x64-baseline.zip';
    const base = 'https://github.com/oven-sh/bun/releases/download/fixture-release/';

    function servingBun(assets: Record<string, Buffer>, checksums?: string) {
      const downloads: string[] = [];
      const shasums = checksums ?? Object.entries(assets).map(([name, archive]) => `${sha256(archive)}  ${name}`).join('\n') + '\n';
      const download: RuntimeReleaseAssetDownload = async url => {
        if (url.startsWith('https://api.github.com/')) return Buffer.from(JSON.stringify({ tag_name: 'fixture-release' }));
        downloads.push(url.slice(base.length));
        if (url === `${base}SHASUMS256.txt`) return Buffer.from(shasums);
        const name = url.slice(base.length);
        if (assets[name]) return assets[name];
        throw new Error(`Unexpected download: ${url}`);
      };
      return { download, downloads };
    }

    it('falls back to the baseline build, verified against its own entry, when the x64 build does not run', async () => {
      const baselineBinary = Buffer.from('baseline bun');
      const baselineArchive = zipOf({ 'bun-linux-x64-baseline/bun': baselineBinary });
      const { download, downloads } = servingBun({ [bunX64]: archiveFor(bunX64), [bunBaseline]: baselineArchive });
      const probed: string[] = [];
      const destination = join(root, 'bin', 'bun');

      await installRuntimeRelease('bun', destination, download, 'linux', 'x64', 'glibc', {
        isRosettaTranslated: () => false,
        probeExecutable: path => {
          probed.push(readFileSync(path, 'utf8'));
          expect(dirname(path)).not.toBe(dirname(destination));
          expect(existsSync(destination)).toBe(false);
          return readFileSync(path).equals(baselineBinary);
        },
      });

      expect(readFileSync(destination)).toEqual(baselineBinary);
      expect(probed).toEqual([executable.toString('utf8'), 'baseline bun']);
      expect(downloads).toEqual(['SHASUMS256.txt', bunX64, bunBaseline]);
      expect(readdirSync(dirname(destination))).toEqual(['bun']);
    });

    it('picks the musl baseline on musl Linux', async () => {
      const musl = 'bun-linux-x64-musl.zip';
      const muslBaseline = 'bun-linux-x64-musl-baseline.zip';
      const { download, downloads } = servingBun({ [musl]: archiveFor(musl), [muslBaseline]: archiveFor(muslBaseline) });
      let calls = 0;
      await installRuntimeRelease('bun', join(root, 'bun'), download, 'linux', 'x64', 'musl', {
        isRosettaTranslated: () => false,
        probeExecutable: () => ++calls === 2,
      });
      expect(downloads).toEqual(['SHASUMS256.txt', musl, muslBaseline]);
      expect(runtimeReleaseAsset('bun', 'win32', 'x64', 'glibc', true)).toBe('bun-windows-x64-baseline.zip');
      expect(runtimeReleaseAsset('bun', 'darwin', 'x64', 'glibc', true)).toBe('bun-darwin-x64-baseline.zip');
      expect(() => runtimeReleaseAsset('bun', 'linux', 'arm64', 'glibc', true)).toThrow('No baseline bun');
      expect(() => runtimeReleaseAsset('uv', 'linux', 'x64', 'glibc', true)).toThrow('No baseline uv');
    });

    it('aborts and keeps the existing binary when the baseline build does not run either', async () => {
      const destination = join(root, 'bun');
      writeFileSync(destination, 'existing binary');
      const { download } = servingBun({ [bunX64]: archiveFor(bunX64), [bunBaseline]: archiveFor(bunBaseline) });
      await expect(installRuntimeRelease('bun', destination, download, 'linux', 'x64', 'glibc', {
        isRosettaTranslated: () => false,
        probeExecutable: () => false,
      })).rejects.toThrow(`${bunX64} and ${bunBaseline} verified but \`bun --version\` did not run on this machine; nothing was installed`);
      expect(readFileSync(destination, 'utf8')).toBe('existing binary');
      expect(readdirSync(root)).toEqual(['bun']);
    });

    it('never falls back when the regular build fails verification', async () => {
      const { download, downloads } = servingBun(
        { [bunX64]: archiveFor(bunX64), [bunBaseline]: archiveFor(bunBaseline) },
        `${'0'.repeat(64)}  ${bunX64}\n${sha256(archiveFor(bunBaseline))}  ${bunBaseline}\n`,
      );
      await expect(installRuntimeRelease('bun', join(root, 'bun'), download, 'linux', 'x64', 'glibc', runs)).rejects.toThrow('it was not opened');
      expect(downloads).toEqual(['SHASUMS256.txt', bunX64]);
      expect(readdirSync(root)).toEqual([]);
    });

    it('rejects a baseline build that fails its own checksum entry', async () => {
      const baselineArchive = archiveFor(bunBaseline);
      const { download } = servingBun(
        { [bunX64]: archiveFor(bunX64), [bunBaseline]: baselineArchive },
        `${sha256(archiveFor(bunX64))}  ${bunX64}\n${'0'.repeat(64)}  ${bunBaseline}\n`,
      );
      await expect(installRuntimeRelease('bun', join(root, 'bun'), download, 'linux', 'x64', 'glibc', {
        isRosettaTranslated: () => false,
        probeExecutable: () => false,
      })).rejects.toThrow(`${bunBaseline} has SHA-256`);
      expect(readdirSync(root)).toEqual([]);
    });

    it.each([
      ['bun', 'bun-linux-aarch64.zip'],
      ['uv', 'uv-aarch64-unknown-linux-gnu.tar.gz'],
      ['uv', 'uv-x86_64-unknown-linux-gnu.tar.gz'],
    ] as const)('%s aborts without a fallback when %s does not run', async (tool, asset) => {
      const arch = asset.includes('aarch64') ? 'arm64' : 'x64';
      const destination = join(root, tool);
      writeFileSync(destination, 'existing binary');
      const { download, downloads } = serving(asset);
      await expect(installRuntimeRelease(tool, destination, download, 'linux', arch, 'glibc', {
        isRosettaTranslated: () => false,
        probeExecutable: () => false,
      })).rejects.toThrow(`${asset} verified but \`${tool} --version\` did not run on this machine`);
      expect(downloads).toHaveLength(2);
      expect(readFileSync(destination, 'utf8')).toBe('existing binary');
      expect(readdirSync(root)).toEqual([tool]);
    });

    it.each([
      ['bun', 'bun-darwin-aarch64.zip'],
      ['uv', 'uv-aarch64-apple-darwin.tar.gz'],
    ] as const)('installs the native %s build for an x64 process under Rosetta', async (tool, asset) => {
      const { download, downloads } = serving(asset);
      await installRuntimeRelease(tool, join(root, tool), download, 'darwin', 'x64', 'glibc', {
        isRosettaTranslated: () => true,
        probeExecutable: () => true,
      });
      expect(downloads[downloads.length - 1]).toEndWith(`/${asset}`);
      expect(readFileSync(join(root, tool))).toEqual(executable);
    });

    it('only asks about Rosetta for an x64 process on macOS', async () => {
      let asked = 0;
      const isRosettaTranslated = () => { asked++; return true; };
      for (const [platform, arch, asset] of [
        ['linux', 'x64', 'bun-linux-x64.zip'],
        ['win32', 'x64', 'bun-windows-x64.zip'],
        ['darwin', 'arm64', 'bun-darwin-aarch64.zip'],
      ] as const) {
        const { download } = serving(asset);
        await installRuntimeRelease('bun', join(root, platform, 'bun'), download, platform, arch, 'glibc', { isRosettaTranslated, probeExecutable: () => true });
      }
      expect(asked).toBe(0);
      const { download, downloads } = serving('bun-darwin-x64.zip');
      await installRuntimeRelease('bun', join(root, 'native', 'bun'), download, 'darwin', 'x64', 'glibc', { isRosettaTranslated: () => false, probeExecutable: () => true });
      expect(downloads[1]).toEndWith('/bun-darwin-x64.zip');
    });
  });

  it.each(['bun', 'uv'] as const)('%s preserves verification ABORT diagnostics and manual remediation with timers disabled', tool => {
    const source = new URL('../src/npx-cli/install/setup-runtime.ts', import.meta.url).href;
    const toolPaths = new URL('../src/npx-cli/install/tool-path.ts', import.meta.url).href;
    const asset = runtimeReleaseAsset(tool, process.platform, process.arch, 'glibc');
    const result = spawnSync(process.execPath, ['--eval', `
      const { mock } = await import('bun:test');
      const childProcess = await import('node:child_process');
      const actualSpawnSync = childProcess.spawnSync;
      mock.module('child_process', () => ({
        ...childProcess,
        spawnSync: (command, ...args) => command === 'sysctl' ? { stdout: '0', stderr: '', status: 0 } : command === 'ldd'
          ? { stdout: 'ldd (GNU libc) 2.40', stderr: '', status: 0 }
          : actualSpawnSync(command, ...args),
      }));
      const paths = await import(${JSON.stringify(toolPaths)});
      mock.module(${JSON.stringify(toolPaths)}, () => ({
        ...paths,
        findBunExecutablePath: () => null,
        getToolPath: () => null,
        bunCommonPaths: () => [${JSON.stringify(join(root, 'bin', 'bun'))}],
      }));
      globalThis.fetch = async (url, options) => {
        if (options.signal !== undefined) throw new Error('Expected no download timeout when the override is zero');
        if (String(url).startsWith('https://api.github.com/')) return Response.json({ tag_name: 'fixture-release' });
        return new Response(
          String(url).endsWith(${JSON.stringify(tool === 'bun' ? 'SHASUMS256.txt' : '.sha256')})
            ? ${JSON.stringify(`${'0'.repeat(64)}  ${asset}\n`)}
            : 'unverified archive bytes'
        );
      };
      const runtime = await import(${JSON.stringify(source)});
      try { await runtime.${tool === 'bun' ? 'ensureBun' : 'ensureUv'}(); process.exitCode = 2; }
      catch (error) { console.log(JSON.stringify({ name: error.name, message: error.message, remediation: error.remediation })); }
    `], {
      encoding: 'utf8', timeout: 10_000,
      env: {
        ...process.env,
        MEMINDEX_DATA_DIR: join(root, 'data'),
        MEMINDEX_INSTALL_TIMEOUT_MS: '0',
        HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '', ALL_PROXY: '', all_proxy: '',
        MEMINDEX_CHROMA_EMBEDDING_FUNCTION: 'chroma',
        UV_INSTALL_DIR: join(root, 'bin'),
      },
    });
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(JSON.parse(result.stdout)).toMatchObject({
      name: 'InstallAbortError',
      message: expect.stringContaining('it was not opened'),
      remediation: expect.stringContaining(`Install ${tool === 'bun' ? 'Bun' : 'uv'} manually:`),
    });
    const record = JSON.parse(readFileSync(join(root, 'data', 'last-install-error.json'), 'utf8'));
    expect(record.component).toBe(`${tool}-install`);
    expect(record.remediation).toContain('npx memindex install');
    expect(existsSync(join(root, 'bin'))).toBe(false);
  });

  it('contains no piped installer commands in either automatic install path', () => {
    const source = readFileSync(new URL('../src/npx-cli/install/setup-runtime.ts', import.meta.url), 'utf8');
    for (const name of ['runBunInstaller', 'runUvInstaller']) {
      const start = source.indexOf(`async function ${name}(`);
      expect(start).toBeGreaterThan(0);
      const body = source.slice(start, source.indexOf('\n}\n', start));
      expect(body).toContain('await installRuntimeRelease(');
      expect(body).not.toMatch(/curl|powershell|\biex\b|\|\s*(?:ba)?sh|execSync/);
    }
    expect(source).not.toMatch(/execSync\(/);
  });
});

