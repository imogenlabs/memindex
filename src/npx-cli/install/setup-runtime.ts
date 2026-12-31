import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, lstatSync, unlinkSync } from 'fs';
import { execFile, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { gunzipSync, inflateRawSync } from 'zlib';
import { removeTree } from '../../shared/safe-remove.js';
import { createRequire } from 'module';
import { dirname, join, delimiter } from 'path';
import { homedir } from 'os';
import { classifyError, ErrorSeverity } from './error-taxonomy.js';
import { installerError, type InstallSummary } from './error-reporter.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { bunCommonPaths, getToolPath, INCOMPLETE_SUFFIX, isExecutableFile, spawnVersionProbe } from './tool-path.js';
export { bunCommonPaths } from './tool-path.js';
import { IS_WINDOWS } from '../utils/paths.js';
import { readJsonFileWithBom, renameWithWindowsRetry, WINDOWS_RENAME_RETRY_CODES } from '../../shared/atomic-json.js';
import { withLegacySettingKeys } from '../../shared/env-compat.js';
import { settingsTarget } from '../../shared/settings-document.js';
import { getUvxBinDirs } from '../../shared/uvx-bin-dirs.js';
import { ensureTreeSitterCliBinary, type TreeSitterReleaseAssetDownload } from '../../services/smart-file-read/tree-sitter-cli-provision.js';
import { usesBuiltInVectorSearch } from '../../services/sync/native-vector/backend.js';
import { trimOnnxruntimeBinaries } from './trim-onnxruntime.js';

const INSTALL_TIMEOUT_MS = (() => {
  const override = process.env.MEMINDEX_INSTALL_TIMEOUT_MS;
  if (override && Number.isFinite(Number(override))) return Number(override);
  return 5 * 60 * 1000;
})();

export function platformBunRemediation(): string {
  return IS_WINDOWS
    ? 'Install Bun manually: `winget install Oven-sh.Bun` (or `powershell -c "irm https://bun.sh/install.ps1 | iex"`), then re-run `npx memindex install`.'
    : 'Install Bun manually: `curl -fsSL https://bun.sh/install | bash` (or `brew install oven-sh/bun/bun`), then re-run `npx memindex install`.';
}

export function platformUvRemediation(): string {
  return IS_WINDOWS
    ? 'Install uv manually: `winget install astral-sh.uv` (or `powershell -c "irm https://astral.sh/uv/install.ps1 | iex"`), then re-run `npx memindex install`.'
    : 'Install uv manually: `curl -LsSf https://astral.sh/uv/install.sh | sh` (or `brew install uv`), then re-run `npx memindex install`.';
}

function userHasOptedOutOfVectorSearch(): boolean {
  let raw: unknown;
  try {
    if (!existsSync(USER_SETTINGS_PATH)) return false;
    raw = readJsonFileWithBom(USER_SETTINGS_PATH);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn(`memindex: could not read ${USER_SETTINGS_PATH} while checking vector-search opt-out:`, err);
    return false;
  }
  if (!raw || typeof raw !== 'object') return false;
  if (Array.isArray(raw)) return false;
  const value = withLegacySettingKeys(settingsTarget(raw as Record<string, unknown>)).MEMINDEX_DISABLE_VECTOR_SEARCH;
  return value === true || value === 'true' || value === '1';
}

function builtInSearchApplies(): boolean {
  let settings: Record<string, unknown> = {};
  try {
    if (existsSync(USER_SETTINGS_PATH)) {
      const raw = readJsonFileWithBom(USER_SETTINGS_PATH);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        settings = withLegacySettingKeys(settingsTarget(raw as Record<string, unknown>));
      }
    }
  } catch {
    settings = {};
  }
  for (const key of ['MEMINDEX_CHROMA_ENABLED', 'MEMINDEX_CHROMA_MODE', 'MEMINDEX_CHROMA_EMBEDDING_FUNCTION']) {
    if (process.env[key] !== undefined) settings[key] = process.env[key];
  }
  return usesBuiltInVectorSearch(settings);
}

export function uvCommonPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const binName = IS_WINDOWS ? 'uv.exe' : 'uv';
  const discoveryEnv = env.UV_UNMANAGED_INSTALL ? { ...env, UV_INSTALL_DIR: env.UV_UNMANAGED_INSTALL } : env;
  return getUvxBinDirs({ env: discoveryEnv }).map(dir => join(dir, binName));
}

/** Discovery overrides never authorize writes to the Chroma executable. */
export function uvInstallPath(env: NodeJS.ProcessEnv = process.env): string {
  const destinationEnv: NodeJS.ProcessEnv = { ...env, MEMINDEX_CHROMA_UVX_PATH: undefined };
  if (env.UV_UNMANAGED_INSTALL) destinationEnv.UV_INSTALL_DIR = env.UV_UNMANAGED_INSTALL;
  return join(getUvxBinDirs({ env: destinationEnv })[0], IS_WINDOWS ? 'uv.exe' : 'uv');
}

/** Restore shell access previously provided by the vendor installers. */
export function configureRuntimeShellPath(tool: RuntimeTool, executable: string, env: NodeJS.ProcessEnv = process.env): void {
  if (IS_WINDOWS || (tool === 'uv' && (env.UV_NO_MODIFY_PATH || env.UV_UNMANAGED_INSTALL))) return;
  const bin = dirname(executable);
  if ((env.PATH ?? '').split(delimiter).some(entry => entry.replace(/\/+$/, '') === bin)) return;
  const home = env.HOME || homedir();
  const fish = (env.SHELL ?? '').includes('fish');
  const profile = fish ? join(env.XDG_CONFIG_HOME || join(home, '.config'), 'fish', 'config.fish')
    : (env.SHELL ?? '').includes('zsh') ? join(env.ZDOTDIR || home, '.zshrc')
    : process.platform === 'darwin'
      // Bash login shells read only the first of these that exists; never create one that hides another.
      ? (['.bash_profile', '.bash_login', '.profile'].map(name => join(home, name)).find(file => existsSync(file)) ?? join(home, '.bash_profile'))
      : join(home, '.bashrc');
  const quoted = "'" + bin.replace(/'/g, "'\\''") + "'";
  const line = fish ? `fish_add_path ${quoted}` : `export PATH=${quoted}:"$PATH"`;
  try {
    const previous = existsSync(profile) ? readFileSync(profile, 'utf8') : '';
    const literals = [bin, ...(bin.startsWith(home + '/') ? ['$HOME' + bin.slice(home.length), '${HOME}' + bin.slice(home.length), '~' + bin.slice(home.length)] : [])];
    const configured = previous.split('\n').filter(entry => !entry.trimStart().startsWith('#') && /PATH=|fish_add_path|set\s+-gx\s+PATH/.test(entry))
      .some(entry => entry.trim() === line || literals.some(literal => {
        const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?:^|[=:\"'\\s])${escaped}/?(?=[:\"'\\s]|$)`).test(entry);
      }));
    if (!configured) {
      mkdirSync(dirname(profile), { recursive: true });
      writeFileSync(profile, previous + (previous.endsWith('\n') ? '' : '\n') + line + '\n');
    }
    console.log(`Installed ${tool} at ${executable}. New shells load its PATH from ${profile}.`);
  } catch {
    console.warn(`Installed ${tool} at ${executable}. Add its directory to PATH: ${line}`);
  }
}

interface MarkerSchema {
  version: string;
  bun?: string;
  uv?: string;
  installedAt?: string;
}

const LEGACY_VERSION_MARKER_RE =
  /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function markerPath(targetDir: string): string {
  return join(targetDir, '.install-version');
}

export function getBunPath(): string | null {
  return getToolPath('bun', bunCommonPaths());
}

function isBunInstalled(): boolean {
  return getBunPath() !== null;
}

export function getBunVersion(): string | null {
  const bunPath = getBunPath();
  if (!bunPath) return null;

  try {
    const result = spawnVersionProbe(bunPath, ['--version']);
    return result.status === 0 ? result.stdout.trim() : null;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn('memindex: bun --version probe failed:', err);
    return null;
  }
}

function getUvPath(): string | null {
  return getToolPath('uv', uvCommonPaths());
}

function isUvInstalled(): boolean {
  return getUvPath() !== null;
}

export function getUvVersion(): string | null {
  const uvPath = getUvPath();
  if (!uvPath) return null;

  try {
    const result = spawnVersionProbe(uvPath, ['--version']);
    return result.status === 0 ? result.stdout.trim() : null;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn('memindex: uv --version probe failed:', err);
    return null;
  }
}

function describeExecError(error: unknown, includeStdoutWithStderr = false): string {
  if (error && typeof error === 'object') {
    const e = error as { message?: string; stdout?: Buffer | string; stderr?: Buffer | string };
    const parts: string[] = [];
    if (e.message) parts.push(e.message);
    const stderr = e.stderr ? e.stderr.toString().trim() : '';
    if (stderr) parts.push(`stderr: ${stderr}`);
    const stdout = e.stdout ? e.stdout.toString().trim() : '';
    if (stdout && (!stderr || includeStdoutWithStderr)) parts.push(`stdout: ${stdout}`);
    return parts.join('\n');
  }
  return String(error);
}

type RuntimeTool = 'bun' | 'uv';
type RuntimeLibc = 'glibc' | 'musl';

/** Probe only when selecting an install asset; unavailable ldd keeps the glibc default. */
export function detectRuntimeLibc(platform: NodeJS.Platform = process.platform): RuntimeLibc {
  if (platform === 'linux') {
    try {
      const { stdout, stderr } = spawnSync('ldd', ['--version'], {
        encoding: 'utf8',
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 1_000,
      });
      // musl can report its version on stderr with a nonzero exit status.
      if (/musl/i.test(`${stdout ?? ''}\n${stderr ?? ''}`)) return 'musl';
    } catch {
      // A missing or unreadable ldd must never prevent installation.
    }
  }
  return 'glibc';
}

/** Fetches vendor release assets; tests replace it so they never use the network. */
export type RuntimeReleaseAssetDownload = (
  url: string,
  timeoutMs: number,
  options?: RuntimeDownloadOptions,
) => Promise<Buffer>;

export interface RuntimeDownloadOptions {
  /** Stop early when nothing arrives, or when the rest can't arrive in time, so a backup source gets its turn. */
  abandonIfStuck?: boolean;
}

export type RuntimeFailureStage =
  | 'runtime_checksum_download'
  | 'runtime_checksum_invalid'
  | 'runtime_asset_download'
  | 'runtime_integrity'
  | 'runtime_archive'
  | 'runtime_filesystem'
  | 'runtime_not_runnable';

export class RuntimeProvisionError extends Error {
  constructor(readonly stage: RuntimeFailureStage, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'RuntimeProvisionError';
  }
}

export function runtimeFailureStage(error: unknown): RuntimeFailureStage | null {
  return error instanceof RuntimeProvisionError ? error.stage : null;
}

function runtimeStage<T>(stage: RuntimeFailureStage, action: () => T): T {
  try { return action(); } catch (error) { throw new RuntimeProvisionError(stage, error); }
}

/**
 * Runs `<staged binary> --version` before it is installed; tests replace it,
 * since their fixture binaries are not real executables.
 */
export type RuntimeExecutableProbe = (executablePath: string) => boolean | Promise<boolean>;

export interface RuntimeInstallProbes {
  probeExecutable?: RuntimeExecutableProbe;
  /** Whether this x64 process runs under Rosetta 2 on Apple silicon. */
  isRosettaTranslated?: () => boolean;
}

/** Same probe and one-second retry ensureBun applies to an installed binary. */
async function stagedExecutableRuns(executablePath: string): Promise<boolean> {
  const runs = (): boolean => {
    try {
      return spawnVersionProbe(executablePath, ['--version']).status === 0;
    } catch {
      return false;
    }
  };
  if (runs()) return true;
  await new Promise((r) => setTimeout(r, 1000));
  return runs();
}

/** Bun's install.sh check: an x64 shell on Apple silicon still gets the native build. */
export function isRosettaTranslated(): boolean {
  try {
    const { stdout } = spawnSync('sysctl', ['-n', 'sysctl.proc_translated'], {
      encoding: 'utf8',
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
      // The same budget as the ldd probe: sysctl answers from the kernel.
      timeout: 1_000,
    });
    return (stdout ?? '').trim() === '1';
  } catch {
    // Without sysctl, keep the architecture the process reports.
    return false;
  }
}

/** `baseline` selects Bun's build for x64 CPUs without AVX2. */
export function runtimeReleaseAsset(
  tool: RuntimeTool,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  libc: RuntimeLibc = detectRuntimeLibc(platform),
  baseline = false,
): string {
  if (!['linux', 'darwin', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) {
    throw new Error(`No ${tool} release asset is known for ${platform}-${arch}`);
  }
  if (baseline && (tool !== 'bun' || arch !== 'x64')) {
    throw new Error(`No baseline ${tool} release asset exists for ${platform}-${arch}`);
  }
  if (tool === 'bun') {
    const suffix = (platform === 'linux' && libc === 'musl' ? '-musl' : '') + (baseline ? '-baseline' : '');
    return `bun-${platform === 'win32' ? 'windows' : platform}-${arch === 'arm64' ? 'aarch64' : 'x64'}${suffix}.zip`;
  }
  const target = platform === 'win32' ? 'pc-windows-msvc' : platform === 'darwin' ? 'apple-darwin' : `unknown-linux-${libc === 'musl' ? 'musl' : 'gnu'}`;
  return `uv-${arch === 'arm64' ? 'aarch64' : 'x86_64'}-${target}.${platform === 'win32' ? 'zip' : 'tar.gz'}`;
}

/** Both vendors publish sha256sum lines. Only the exact asset name can authorize it. */
export function parseRuntimeChecksum(checksums: string, assetName: string): string {
  const matches = checksums.split(/\r?\n/).flatMap(line => {
    const match = /^([0-9a-f]{64})[ \t]+\*?([^\r\n]+)$/i.exec(line);
    return match && match[2] === assetName ? [match[1].toLowerCase()] : [];
  });
  if (matches.length !== 1) throw new Error(`Expected one SHA-256 entry for ${assetName}, found ${matches.length}`);
  return matches[0];
}

/** How long a download with a backup source may go without a single new byte. */
export const RUNTIME_DOWNLOAD_STALL_MS = 30_000;

/** Throws once the bytes still missing can't arrive before the deadline at the speed seen so far. */
export function assertDownloadCanFinish(received: number, total: number, elapsedMs: number, remainingMs: number): void {
  if (elapsedMs < RUNTIME_DOWNLOAD_STALL_MS || total <= 0) return;
  if ((received / elapsedMs) * remainingMs < total - received) {
    throw new Error(`Runtime asset download is too slow to finish (${received} of ${total} bytes in ${Math.round(elapsedMs / 1000)}s)`);
  }
}

async function unlessStalled<T>(stall: AbortController, next: Promise<T>): Promise<T> {
  const timer = setTimeout(() => stall.abort(new Error('Runtime asset download stalled')), RUNTIME_DOWNLOAD_STALL_MS);
  try { return await next; } finally { clearTimeout(timer); }
}

async function readRuntimeBody(response: Response, deadline: number | undefined, stall: AbortController): Promise<Buffer> {
  if (!response.body) return Buffer.from(await response.arrayBuffer());
  // Content-Length counts compressed bytes, so it says nothing about a body the server encoded.
  const total = response.headers.has('content-encoding') ? 0 : Number(response.headers.get('content-length')) || 0;
  const startedAt = Date.now();
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await unlessStalled(stall, reader.read());
      if (done) return Buffer.concat(chunks);
      chunks.push(value);
      received += value.byteLength;
      if (deadline !== undefined) assertDownloadCanFinish(received, total, Date.now() - startedAt, deadline - Date.now());
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}

export async function downloadRuntimeAsset(
  url: string,
  timeoutMs: number,
  optionsOrEnv: RuntimeDownloadOptions | NodeJS.ProcessEnv = process.env,
): Promise<Buffer> {
  const isOptions = optionsOrEnv !== process.env && 'abandonIfStuck' in optionsOrEnv;
  const options: RuntimeDownloadOptions = isOptions ? (optionsOrEnv as RuntimeDownloadOptions) : {};
  const env: NodeJS.ProcessEnv = isOptions ? process.env : (optionsOrEnv as NodeJS.ProcessEnv);
  // curl retains the proxy and bypass behavior of the former vendor installers,
  // including Node versions whose fetch does not use environment proxies.
  if (['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].some(key => env[key])) {
    return new Promise((resolve, reject) => {
      execFile(IS_WINDOWS ? 'curl.exe' : 'curl', ['--disable', '--fail', '--silent', '--show-error', '--location',
        '--proto', '=http,https', '--proto-redir', '=http,https',
        ...(timeoutMs === 0 ? [] : ['--max-time', String(timeoutMs / 1000)]),
        ...(options.abandonIfStuck && timeoutMs !== 0
          ? ['--connect-timeout', String(RUNTIME_DOWNLOAD_STALL_MS / 1000), '--speed-limit', '1', '--speed-time', String(RUNTIME_DOWNLOAD_STALL_MS / 1000)]
          : []), url], {
        encoding: 'buffer', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024,
        env: { ...env, http_proxy: env.http_proxy ?? env.HTTP_PROXY }, windowsHide: true,
      }, (error, stdout) => error ? reject(error) : resolve(stdout));
    });
  }
  const deadline = timeoutMs === 0 ? undefined : Date.now() + timeoutMs;
  const timeout = timeoutMs === 0 ? undefined : AbortSignal.timeout(timeoutMs);
  // Setting the install timeout to 0 turns off every download limit, this one included.
  const stall = options.abandonIfStuck && timeout ? new AbortController() : undefined;
  const signal = stall && timeout ? AbortSignal.any([stall.signal, timeout]) : timeout;
  const response = await (stall ? unlessStalled(stall, fetch(url, { signal, redirect: 'follow' })) : fetch(url, { signal, redirect: 'follow' }));
  if (!response.ok) throw new Error(`GET ${url} answered HTTP ${response.status}`);
  return stall ? await readRuntimeBody(response, deadline, stall) : Buffer.from(await response.arrayBuffer());
}

/** Read selected regular files only; archive paths are never used as disk paths. */
function runtimeExecutables(archive: Buffer, assetName: string, binaries: string[], folders: string[]): Map<string, Buffer> {
  const extracted = new Map<string, Buffer>();
  const select = (name: string): string | undefined => binaries.find(binary => folders.some(folder => name === `${folder}${binary}`));
  const add = (binary: string, bytes: Buffer): void => {
    if (extracted.has(binary)) throw new Error(`Duplicate ${binary} in ${assetName}`);
    if (!bytes.length) throw new Error(`Empty ${binary} in ${assetName}`);
    extracted.set(binary, bytes);
  };
  if (assetName.endsWith('.zip')) {
    // Follow tree-sitter-cli-conda's central-directory reader, also accepting
    // deflated entries. No external extraction tool or runtime package is needed.
    let eocd = -1;
    for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 22 - 0xffff); offset--) {
      if (archive.readUInt32LE(offset) === 0x06054b50 && offset + 22 + archive.readUInt16LE(offset + 20) === archive.length) {
        eocd = offset;
        break;
      }
    }
    if (eocd < 0) throw new Error(`No ZIP central directory in ${assetName}`);
    const entries = archive.readUInt16LE(eocd + 10);
    const centralStart = archive.readUInt32LE(eocd + 16);
    const centralEnd = centralStart + archive.readUInt32LE(eocd + 12);
    if (archive.readUInt32LE(eocd + 4) !== 0 || archive.readUInt16LE(eocd + 8) !== entries || centralEnd > eocd) {
      throw new Error(`Unsupported ZIP central directory in ${assetName}`);
    }
    let offset = centralStart;
    for (let entry = 0; entry < entries; entry++) {
      if (offset + 46 > centralEnd || archive.readUInt32LE(offset) !== 0x02014b50) {
        throw new Error(`Corrupt ZIP central directory in ${assetName}`);
      }
      const method = archive.readUInt16LE(offset + 10);
      const compressedSize = archive.readUInt32LE(offset + 20);
      const size = archive.readUInt32LE(offset + 24);
      const nameLength = archive.readUInt16LE(offset + 28);
      const next = offset + 46 + nameLength + archive.readUInt16LE(offset + 30) + archive.readUInt16LE(offset + 32);
      if (next > centralEnd) throw new Error(`Truncated ZIP entry in ${assetName}`);
      const name = archive.toString('utf8', offset + 46, offset + 46 + nameLength);
      const binary = select(name);
      if (binary) {
        const fileType = (archive.readUInt32LE(offset + 38) >>> 16) & 0o170000;
        if (fileType !== 0 && fileType !== 0o100000) throw new Error(`${name} is not a regular file`);
        if ((archive.readUInt16LE(offset + 8) & 1) || ![0, 8].includes(method)) {
          throw new Error(`Unsupported ZIP compression for ${name}`);
        }
        const local = archive.readUInt32LE(offset + 42);
        if (local + 30 > centralStart || archive.readUInt32LE(local) !== 0x04034b50) {
          throw new Error(`Corrupt ZIP local header for ${name}`);
        }
        const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
        if (start + compressedSize > centralStart) throw new Error(`Truncated ZIP data for ${name}`);
        const compressed = archive.subarray(start, start + compressedSize);
        const bytes = method === 0 ? compressed : inflateRawSync(compressed);
        if (bytes.length !== size) throw new Error(`Incorrect ZIP entry size for ${name}`);
        add(binary, bytes);
      }
      offset = next;
    }
  } else {
    // Like tree-sitter-cli-conda's tar reader, but for uv's gzip archive.
    const tar = gunzipSync(archive);
    const field = (header: Buffer, start: number, length: number): string =>
      header.subarray(start, start + length).toString('utf8').split('\0')[0];
    for (let offset = 0; offset < tar.length;) {
      if (offset + 512 > tar.length) throw new Error(`Truncated tar header in ${assetName}`);
      const header = tar.subarray(offset, offset + 512);
      if (header.every(byte => byte === 0)) break;
      const prefix = field(header, 345, 155);
      const name = (prefix ? `${prefix}/` : '') + field(header, 0, 100);
      const sizeField = field(header, 124, 12).trim();
      if (!/^[0-7]+$/.test(sizeField)) throw new Error(`Invalid tar entry size in ${assetName}`);
      const size = parseInt(sizeField, 8);
      const start = offset + 512;
      const end = start + Math.ceil(size / 512) * 512;
      if (!Number.isSafeInteger(end) || end > tar.length) throw new Error(`Truncated tar entry in ${assetName}`);
      const binary = select(name.replace(/^\.\//, ''));
      if (binary) {
        if (header[156] !== 0 && header[156] !== 0x30) throw new Error(`${name} is not a regular file`);
        add(binary, tar.subarray(start, start + size));
      }
      offset = end;
    }
  }
  if (!extracted.has(binaries[0])) throw new Error(`No ${binaries[0]} executable in ${assetName}`);
  return extracted;
}

/** A verified archive and the folders inside it that may hold the executables. */
interface RuntimeArchive {
  bytes: Buffer;
  fileName: string;
  folders: string[];
}

const PUBLIC_NPM_REGISTRY = 'https://registry.npmjs.org';

/** npx passes on the registry this person's npm uses, often a nearby mirror. Only a plain https one can be fetched without npm. */
export function bunPackageRegistries(env: NodeJS.ProcessEnv = process.env): string[] {
  const registries: string[] = [];
  try {
    const configured = new URL(env.npm_config_registry ?? '');
    if (configured.protocol === 'https:' && !configured.username && !configured.password) {
      registries.push(`${configured.origin}${configured.pathname}`.replace(/\/+$/, ''));
    }
  } catch {
    // No registry configured, or not a URL.
  }
  return [...new Set([...registries, PUBLIC_NPM_REGISTRY])];
}

/**
 * The same build from Bun's own npm package, named like its GitHub archive.
 * GitHub's download servers can't be reached from everywhere (China above all),
 * while npm answered moments ago, or this installer would not be running.
 * The archive is checked against the digest the registry publishes for it.
 */
async function bunArchiveFromNpm(
  assetName: string,
  download: (url: string, stage: RuntimeFailureStage, options?: RuntimeDownloadOptions) => Promise<Buffer>,
): Promise<RuntimeArchive> {
  const name = assetName.replace(/\.zip$/, '');
  let lastError: unknown;
  const registries = bunPackageRegistries();
  for (const [index, registry] of registries.entries()) {
    // A mirror that hangs must leave time for the registry after it.
    const options = { abandonIfStuck: index < registries.length - 1 };
    try {
      const manifest = await download(`${registry}/@oven%2f${name}/latest`, 'runtime_checksum_download', options);
      const { tarball, expected } = runtimeStage('runtime_checksum_invalid', () => {
        const { dist } = JSON.parse(manifest.toString('utf8')) as { dist: { tarball: string; integrity: string } };
        const digest = /(?:^|\s)sha512-([A-Za-z0-9+/]{86}==)(?:\s|$)/.exec(dist.integrity)?.[1];
        if (!digest) throw new Error(`No SHA-512 is published for @oven/${name}`);
        if (!dist.tarball.startsWith('https://')) throw new Error(`No https download is published for @oven/${name}`);
        return { tarball: dist.tarball, expected: digest };
      });
      const bytes = await download(tarball, 'runtime_asset_download', options);
      const actual = createHash('sha512').update(bytes).digest('base64');
      if (actual !== expected) {
        throw new RuntimeProvisionError('runtime_integrity', new Error(
          `@oven/${name} has SHA-512 ${actual}, not the published ${expected}; it was not opened`,
        ));
      }
      return { bytes, fileName: `${name}.tgz`, folders: ['package/bin/'] };
    } catch (error) {
      // Bytes that fail verification end the install. Nothing else is tried after them.
      if (runtimeFailureStage(error) === 'runtime_integrity') throw error;
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * Move a staged executable into place. Security programs on some Windows PCs
 * keep a new program open for longer than the rename waits. They still let the
 * same verified bytes be written, so with nothing there to lose, write them.
 */
async function placeRuntimeExecutable(
  staged: string,
  target: string,
  bytes: Buffer,
  platform: NodeJS.Platform,
  runs: RuntimeExecutableProbe | null,
): Promise<void> {
  const incomplete = target + INCOMPLETE_SUFFIX;
  try {
    renameWithWindowsRetry(staged, target, renameSync, platform === 'win32');
    try { rmSync(incomplete, { force: true, maxRetries: 3 }); } catch { /* The next install runs again. */ }
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (platform !== 'win32' || !WINDOWS_RENAME_RETRY_CODES.has(code) || existsSync(target)) throw error;
    let created = false;
    try {
      writeFileSync(incomplete, '');
      const file = openSync(target, 'wx');
      created = true;
      try { writeFileSync(file, bytes); } finally { closeSync(file); }
      if (!runs || await runs(target)) {
        rmSync(incomplete, { force: true, maxRetries: 3 });
        return;
      }
    } catch {
      // Report why the move failed, not why the second try did.
    }
    try {
      if (created) rmSync(target, { force: true, maxRetries: 3 });
      rmSync(incomplete, { force: true, maxRetries: 3 });
    } catch { /* The note beside it stays, so the next install replaces the file. */ }
    throw error;
  }
}

/** A security program can hold a staged file open for a moment. A leftover folder never fails the install. */
async function removeStagingDir(stagingDir: string, binDir: string): Promise<void> {
  for (const waitMs of [100, 400, 1000, 0]) {
    try { removeTree(stagingDir, binDir); return; }
    catch { if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs)); }
  }
}

/**
 * Verify before opening the archive; stage complete binaries beside their
 * destination and install them only after the staged primary runs.
 */
export async function installRuntimeRelease(
  tool: RuntimeTool,
  executablePath: string,
  downloadReleaseAsset: RuntimeReleaseAssetDownload = downloadRuntimeAsset,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  libc: RuntimeLibc = detectRuntimeLibc(platform),
  probes: RuntimeInstallProbes = {},
): Promise<void> {
  const probeExecutable = probes.probeExecutable ?? stagedExecutableRuns;
  const translated = platform === 'darwin' && arch === 'x64' && (probes.isRosettaTranslated ?? isRosettaTranslated)();
  const assetArch = translated ? 'arm64' : arch;
  const assetName = runtimeReleaseAsset(tool, platform, assetArch, libc);
  // Bun's installers pick the baseline build on x64 CPUs without AVX2 (old
  // CPUs, many VMs). Rather than read CPU flags, try the baseline when the
  // regular build doesn't run here.
  const assetNames = tool === 'bun' && assetArch === 'x64'
    ? [assetName, runtimeReleaseAsset(tool, platform, assetArch, libc, true)]
    : [assetName];
  const repository = tool === 'bun' ? 'oven-sh/bun' : 'astral-sh/uv';
  const deadline = INSTALL_TIMEOUT_MS === 0 ? undefined : Date.now() + INSTALL_TIMEOUT_MS;
  const download = async (url: string, stage: RuntimeFailureStage, options?: RuntimeDownloadOptions): Promise<Buffer> => {
    try {
      const remainingMs = deadline === undefined ? 0 : deadline - Date.now();
      if (deadline !== undefined && remainingMs <= 0) throw new Error(`${tool} release download timed out`);
      return await downloadReleaseAsset(url, remainingMs, options);
    } catch (error) { throw new RuntimeProvisionError(stage, error); }
  };
  let baseUrl: string | undefined;
  let checksums: string | undefined;
  // Only Bun has a second source, and only Bun is required to install.
  const hasBackup = tool === 'bun';
  const archiveFromGitHub = async (name: string): Promise<RuntimeArchive> => {
    if (!baseUrl) {
      const releaseBytes = await download(
        `https://api.github.com/repos/${repository}/releases/latest`,
        'runtime_checksum_download',
        { abandonIfStuck: hasBackup },
      );
      const tag = runtimeStage('runtime_checksum_invalid', () => {
        const release = JSON.parse(releaseBytes.toString('utf8'));
        if (typeof release.tag_name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(release.tag_name)) {
          throw new Error(`Invalid ${tool} release tag`);
        }
        return release.tag_name as string;
      });
      baseUrl = `https://github.com/${repository}/releases/download/${tag}`;
    }
    checksums ??= (await download(`${baseUrl}/${tool === 'bun' ? 'SHASUMS256.txt' : `${assetName}.sha256`}`, 'runtime_checksum_download', { abandonIfStuck: hasBackup })).toString('utf8');
    const published = checksums;
    const expected = runtimeStage('runtime_checksum_invalid', () => parseRuntimeChecksum(published, name));
    // Downloads stay in memory, so a failed request or verification leaves no partial file.
    const bytes = await download(`${baseUrl}/${name}`, 'runtime_asset_download', { abandonIfStuck: hasBackup });
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== expected) {
      throw new RuntimeProvisionError('runtime_integrity', new Error(`${name} has SHA-256 ${actual}, not the vendor's ${expected}; it was not opened`));
    }
    return { bytes, fileName: name, folders: ['', `${name.replace(/\.(zip|tar\.gz)$/, '')}/`] };
  };
  let gitHubError: unknown;
  const verifiedArchive = async (name: string): Promise<RuntimeArchive> => {
    if (gitHubError === undefined) {
      try { return await archiveFromGitHub(name); }
      catch (error) {
        // Only a download that never arrived has a backup. Bytes or checksums that are wrong still stop the install.
        if (!hasBackup || !['runtime_checksum_download', 'runtime_asset_download'].includes(runtimeFailureStage(error) ?? '')) throw error;
        gitHubError = error;
      }
    }
    try { return await bunArchiveFromNpm(name, download); }
    catch (error) {
      const stage = runtimeFailureStage(error);
      if (stage === 'runtime_integrity') throw error;
      throw new RuntimeProvisionError(runtimeFailureStage(gitHubError)!, new Error(
        `${(gitHubError as Error).message}; the backup download failed too: ${error instanceof Error ? error.message : String(error)}`,
        { cause: gitHubError },
      ));
    }
  };
  const suffix = platform === 'win32' ? '.exe' : '';
  const binaries = tool === 'bun' ? [`bun${suffix}`] : [`uv${suffix}`, `uvx${suffix}`];
  const notRunnable: string[] = [];
  for (const name of assetNames) {
    const archive = await verifiedArchive(name);
    const extracted = runtimeStage('runtime_archive', () => runtimeExecutables(archive.bytes, archive.fileName, binaries, archive.folders));
    const binDir = dirname(executablePath);
    const stagingDir = runtimeStage('runtime_filesystem', () => {
      mkdirSync(binDir, { recursive: true });
      return mkdtempSync(join(binDir, '.runtime-'));
    });
    let keepStaging = false;
    try {
      runtimeStage('runtime_filesystem', () => {
        for (const [binary, bytes] of extracted) {
          const staged = join(stagingDir, binary);
          writeFileSync(staged, bytes);
          if (platform !== 'win32') chmodSync(staged, 0o755);
        }
      });
      // A build this CPU can't run must never replace a working binary.
      if (!(await probeExecutable(join(stagingDir, binaries[0])))) {
        notRunnable.push(name);
        continue;
      }
      const destinations = [...binaries].reverse().filter(binary => extracted.has(binary)).map(binary => ({
        binary, target: binary === binaries[0] ? executablePath : join(binDir, binary),
        bytes: extracted.get(binary)!,
        primary: binary === binaries[0],
      }));
      runtimeStage('runtime_filesystem', () => {
        for (const { target } of destinations) {
          try {
            if (!lstatSync(target).isFile()) throw new Error(`Runtime destination is not a regular file: ${target}`);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
      });
      const installed: string[] = [];
      const backups: Array<{ target: string; backup: string }> = [];
      try {
        for (const { binary, target, bytes, primary } of destinations) {
          if (existsSync(target)) {
            const backup = join(stagingDir, `${binary}.previous`);
            renameSync(target, backup);
            backups.push({ target, backup });
          }
          await placeRuntimeExecutable(join(stagingDir, binary), target, bytes, platform, primary ? probeExecutable : null);
          installed.push(target);
        }
      } catch (error) {
        for (const target of installed.reverse()) {
          try { unlinkSync(target); } catch { /* Putting the backup back below replaces it, or says it could not. */ }
        }
        const notRestored: string[] = [];
        for (const { target, backup } of backups.reverse()) {
          try { renameSync(backup, target); } catch { notRestored.push(backup); }
        }
        keepStaging = notRestored.length > 0;
        throw new RuntimeProvisionError('runtime_filesystem', keepStaging
          ? new Error(`${error instanceof Error ? error.message : String(error)}; the previous program could not be put back and is kept at ${notRestored.join(' and ')}`, { cause: error })
          : error);
      }
      return;
    } finally {
      if (!keepStaging) await removeStagingDir(stagingDir, binDir);
    }
  }
  throw new RuntimeProvisionError('runtime_not_runnable', new Error(
    `${notRunnable.join(' and ')} verified but \`${binaries[0]} --version\` did not run on this machine; nothing was installed`,
  ));
}

async function runBunInstaller(): Promise<void> {
  const executable = bunCommonPaths()[0];
  await installRuntimeRelease('bun', executable);
  configureRuntimeShellPath('bun', executable);

  if (!isBunInstalled()) {
    throw new Error(
      'Bun installation completed but binary not found. Please restart your terminal and try again.',
    );
  }
}

async function installBun(): Promise<void> {
  try {
    await runBunInstaller();
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const manualInstructions = IS_WINDOWS
      ? '  - winget install Oven-sh.Bun\n  - Or: powershell -c "irm https://bun.sh/install.ps1 | iex"'
      : '  - curl -fsSL https://bun.sh/install | bash\n  - Or: brew install oven-sh/bun/bun';
    throw new Error(
      `Failed to install Bun. Please install manually:\n${manualInstructions}\nThen restart your terminal and try again.\n` +
        `Underlying error: ${describeExecError(err)}`,
    );
  }
}

async function runUvInstaller(): Promise<void> {
  const executable = uvInstallPath();
  await installRuntimeRelease('uv', executable);
  configureRuntimeShellPath('uv', executable);

  if (!isUvInstalled()) {
    throw new Error(
      'uv installation completed but binary not found. Please restart your terminal and try again.',
    );
  }
}

async function installUv(): Promise<void> {
  try {
    await runUvInstaller();
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const manualInstructions = IS_WINDOWS
      ? '  - winget install astral-sh.uv\n  - Or: powershell -c "irm https://astral.sh/uv/install.ps1 | iex"'
      : '  - curl -LsSf https://astral.sh/uv/install.sh | sh\n  - Or: brew install uv (macOS)';
    throw new Error(
      `Failed to install uv. Please install manually:\n${manualInstructions}\nThen restart your terminal and try again.\n` +
        `Underlying error: ${describeExecError(err)}`,
    );
  }
}

const ZOD_REQUIRED_SUBPATHS = ['zod/v3', 'zod/v4', 'zod/v4-mini'] as const;

export function verifyCriticalModules(targetDir: string): void {
  const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'));
  const dependencies = Object.keys(pkg.dependencies || {});

  const nodeModulesPath = join(targetDir, 'node_modules');
  const requireFromTarget = createRequire(join(nodeModulesPath, 'noop.js'));
  const resolvePaths = [nodeModulesPath];

  const unresolvable: string[] = [];

  for (const dep of dependencies) {
    try {
      requireFromTarget.resolve(dep, { paths: resolvePaths });
    } catch {
      try {
        requireFromTarget.resolve(`${dep}/package.json`, { paths: resolvePaths });
      } catch {
        unresolvable.push(dep);
      }
    }
  }

  if (dependencies.includes('zod')) {
    for (const subpath of ZOD_REQUIRED_SUBPATHS) {
      try {
        requireFromTarget.resolve(subpath, { paths: resolvePaths });
      } catch {
        unresolvable.push(subpath);
      }
    }
  }

  if (unresolvable.length > 0) {
    throw new Error(
      `Post-install check failed: unresolvable modules: ${unresolvable.join(', ')}`,
    );
  }
}

function summaryOrEphemeral(summary?: InstallSummary): InstallSummary {
  return summary ?? { warnings: [], failedIDEs: [] };
}

export async function ensureBun(summary?: InstallSummary): Promise<{ bunPath: string; version: string }> {
  const sum = summaryOrEphemeral(summary);
  if (!isBunInstalled()) {
    try {
      await installBun();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      installerError(ErrorSeverity.ABORT, {
        component: 'bun-install',
        phase: 'setup-runtime',
        cause: err,
        remediation: platformBunRemediation(),
      }, sum);
    }
  }

  let bunPath = getBunPath();
  if (!bunPath) {
    bunPath = bunCommonPaths().find(isExecutableFile) ?? null;
  }
  if (!bunPath) {
    installerError(ErrorSeverity.ABORT, {
      component: 'bun-install',
      phase: 'setup-runtime',
      cause: new Error('Bun executable not found after auto-install attempt'),
      remediation: platformBunRemediation(),
    }, sum);
    throw new Error('unreachable');
  }

  let version = getBunVersion();
  if (!version) {
    await new Promise((r) => setTimeout(r, 1000));
    version = getBunVersion();
  }
  if (!version) {
    installerError(ErrorSeverity.WARN_CONTINUE, {
      component: 'bun-version-probe',
      phase: 'setup-runtime',
      cause: new Error(`Bun at ${bunPath} did not respond to --version after retry`),
    }, sum);
    return { bunPath, version: 'unknown' };
  }
  return { bunPath, version };
}

export async function ensureUv(
  summary?: InstallSummary,
  options: { allowVectorSearchOptOut?: boolean } = {},
): Promise<{ uvPath: string; version: string }> {
  const sum = summaryOrEphemeral(summary);
  if (builtInSearchApplies()) {
    return { uvPath: getUvPath() ?? '', version: getUvVersion() ?? 'not needed' };
  }
  if (!isUvInstalled()) {
    try {
      await installUv();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (options.allowVectorSearchOptOut && userHasOptedOutOfVectorSearch()) {
        installerError(ErrorSeverity.WARN_CONTINUE, {
          component: 'uv-install',
          phase: 'setup-runtime',
          cause: err,
        }, sum);
        return { uvPath: '', version: 'unknown' };
      }
      installerError(ErrorSeverity.ABORT, {
        component: 'uv-install',
        phase: 'setup-runtime',
        cause: err,
        remediation: platformUvRemediation(),
      }, sum);
    }
  }

  let uvPath = getUvPath();
  if (!uvPath) {
    uvPath = uvCommonPaths().find(isExecutableFile) ?? null;
  }
  if (!uvPath) {
    if (options.allowVectorSearchOptOut && userHasOptedOutOfVectorSearch()) {
      installerError(ErrorSeverity.WARN_CONTINUE, {
        component: 'uv-install',
        phase: 'setup-runtime',
        cause: new Error('uv binary not found after install; vector search disabled — continuing.'),
      }, sum);
      return { uvPath: '', version: 'unknown' };
    }
    installerError(ErrorSeverity.ABORT, {
      component: 'uv-install',
      phase: 'setup-runtime',
      cause: new Error('uv binary not found after auto-install attempt'),
      remediation: platformUvRemediation(),
    }, sum);
    throw new Error('unreachable');
  }

  let version = getUvVersion();
  if (!version) {
    await new Promise((r) => setTimeout(r, 1000));
    version = getUvVersion();
  }
  if (!version) {
    installerError(ErrorSeverity.WARN_CONTINUE, {
      component: 'uv-version-probe',
      phase: 'setup-runtime',
      cause: new Error(`uv at ${uvPath} did not respond to --version after retry`),
    }, sum);
    return { uvPath, version: 'unknown' };
  }
  return { uvPath, version };
}

// The CPU architectures the engine may be loaded under: this installer's own,
// and Bun's, which runs the worker. They differ for Node under Rosetta next to
// a native Bun. Unknown (null) keeps every architecture of the platform.
function runtimeArches(bunPath: string): string[] | null {
  try {
    const result = spawnVersionProbe(bunPath, ['-p', 'process.arch']);
    const bunArch = result.status === 0 ? String(result.stdout).trim() : '';
    return bunArch ? [...new Set([process.arch, bunArch])] : null;
  } catch {
    return null;
  }
}

export async function installPluginDependencies(targetDir: string, bunPath: string): Promise<void> {
  if (!existsSync(join(targetDir, 'package.json'))) {
    throw new Error(`installPluginDependencies: no package.json at ${targetDir}`);
  }

  const arches = runtimeArches(bunPath);

  const runBunInstall = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      execFile(bunPath, ['install', '--frozen-lockfile', '--ignore-scripts'], {
        cwd: targetDir,
        timeout: INSTALL_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        ...(IS_WINDOWS ? { windowsHide: true } : {}),
      }, (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stdout, stderr })) : resolve());
    });

  try {
    await runBunInstall();
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    throw new Error(`bun install failed in ${targetDir}\n${describeExecError(err)}`);
  }

  verifyCriticalModules(targetDir);
  trimOnnxruntimeBinaries(targetDir, arches);
}

export async function provisionTreeSitterCli(
  targetDir: string,
  severity: ErrorSeverity.ABORT | ErrorSeverity.WARN_CONTINUE,
  summary: InstallSummary,
  installTimeoutMs: number = INSTALL_TIMEOUT_MS,
  downloadReleaseAsset?: TreeSitterReleaseAssetDownload,
): Promise<boolean> {
  try {
    await ensureTreeSitterCliBinary(targetDir, installTimeoutMs, undefined, undefined, downloadReleaseAsset);
    return true;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const processError = err as Error & { code?: number | string; killed?: boolean };
    const failure = processError.killed
      ? 'timed out'
      : typeof processError.code === 'number'
        ? `exited with code ${processError.code}`
        : err.message;
    const matchContext = { component: 'tree-sitter-cli-cache', phase: 'dependency-install' };
    const cause = Object.assign(new Error(`tree-sitter-cli provisioning failed in ${targetDir}: ${failure}`), {
      code: processError.code,
      killed: processError.killed,
    });
    installerError(severity, {
      ...matchContext,
      cause,
      details: describeExecError(err, true).slice(0, 4000),
      ...(severity === ErrorSeverity.WARN_CONTINUE && classifyError(cause, matchContext).id !== 'tree-sitter-cli-cannot-run'
        ? { remediation: 'smart_search and smart_outline stay disabled until the tree-sitter CLI is provisioned: run `npx memindex repair`.' }
        : {}),
    }, summary);
    return false;
  }
}

export function readInstallMarker(targetDir: string): MarkerSchema | null {
  const path = markerPath(targetDir);
  if (!existsSync(path)) return null;
  const content = readFileSync(path, 'utf-8');
  try {
    const marker = JSON.parse(content);
    if (marker && typeof marker === 'object' && typeof marker.version === 'string') {
      return marker as MarkerSchema;
    }
  } catch {
  }

  const legacyVersion = content.trim();
  if (LEGACY_VERSION_MARKER_RE.test(legacyVersion)) {
    return { version: legacyVersion.replace(/^v/i, '') };
  }

  return null;
}

export function writeInstallMarker(
  targetDir: string,
  version: string,
  bunVersion: string,
  uvVersion: string,
): void {
  const payload: MarkerSchema = {
    version,
    bun: bunVersion,
    uv: uvVersion,
    installedAt: new Date().toISOString(),
  };
  writeFileSync(markerPath(targetDir), JSON.stringify(payload));
}

export function isInstallCurrent(targetDir: string, expectedVersion: string): boolean {
  if (!existsSync(join(targetDir, 'node_modules'))) return false;
  const marker = readInstallMarker(targetDir);
  if (!marker) return false;
  if (marker.version !== expectedVersion) return false;
  const currentBun = getBunVersion();
  if (currentBun && !marker.bun) return false;
  if (!currentBun && marker.bun) return false;
  if (currentBun && marker.bun && currentBun !== marker.bun) return false;
  return true;
}
