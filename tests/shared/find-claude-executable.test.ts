import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { join } from 'path';
import {
  findClaudeExecutable,
  resetClaudeExecutableCache,
  CAPABILITY_PROBE_ARGS,
  isClaudeExecutableUnspawnable,
  _internals,
} from '../../src/shared/find-claude-executable.js';
import { logger } from '../../src/utils/logger.js';

interface FakeCli {
  version: string;
  supportsDontAsk: boolean;
  broken?: boolean;
  ranButFailed?: boolean;
  capabilityTimeouts?: number;
}

const ORIGINALS = { ..._internals };

let fakeClis: Map<string, FakeCli>;
let probeCalls: Array<{ path: string; args: string[] }>;
let capabilityProbeCounts: Map<string, number>;
let realPaths: Map<string, string>;
let whichOutput: string | null;

function installFakes(options: {
  settingsPath?: string;
  platform?: NodeJS.Platform;
  whereOutputs?: Record<string, string>;
  links?: Record<string, string>;
  wingetPackages?: string[];
  localAppData?: string;
} = {}): void {
  _internals.platform = () => options.platform ?? 'darwin';
  _internals.homedir = () => '/home/tester';
  _internals.loadSettings = () => ({ CLAUDE_CODE_PATH: options.settingsPath ?? '' }) as ReturnType<typeof ORIGINALS.loadSettings>;
  _internals.existsSync = (path) => fakeClis.has(String(path));
  _internals.realpathSync = ((path: string) => {
    if (options.links?.[path]) throw new Error('UNKNOWN');
    return realPaths.get(path) ?? path;
  }) as typeof ORIGINALS.realpathSync;
  Object.assign(_internals, {
    lstatSync: (path: string) => ({ isSymbolicLink: () => Boolean(options.links?.[path]) }),
    readlinkSync: (path: string) => options.links?.[path] ?? '',
    readdir: (path: string) => path === join(options.localAppData ?? '/home/tester/AppData/Local', 'Microsoft', 'WinGet', 'Packages')
      ? options.wingetPackages ?? [] : [],
    localAppData: () => options.localAppData,
  });

  _internals.exec = (async (command: string) => {
    if (command === 'which -a claude' && whichOutput !== null) {
      return { stdout: whichOutput, stderr: '' };
    }
    throw new Error(`not found: ${command}`);
  }) as typeof ORIGINALS.exec;

  _internals.execFile = (async (path: string, args: string[]) => {
    // Resolve the system locator by absolute path, never a planted cwd copy.
    if (path === 'where.exe' || path.endsWith('where.exe')) {
      const name = args[0] ?? '';
      if (options.whereOutputs && name in options.whereOutputs) {
        return { stdout: options.whereOutputs[name], stderr: '' };
      }
      throw new Error(`not found: where.exe ${name}`);
    }

    probeCalls.push({ path, args });
    const real = realPaths.get(path) ?? path;
    const cli = fakeClis.get(path) ?? fakeClis.get(real);
    const isCapabilityProbe = args.includes('--permission-mode');
    if (!cli) {
      const error = new Error(`spawn ${path} ENOENT`) as Error & { stderr: string; code: string };
      error.stderr = '';
      error.code = 'ENOENT';
      throw error;
    }
    if (cli.broken) {
      const error = new Error('Command failed') as Error & { stderr: string };
      error.stderr = 'cannot execute binary file';
      throw error;
    }
    if (cli.ranButFailed) {
      const error = new Error('Command failed') as Error & { stderr: string; code: number };
      error.stderr = 'boom: exiting 17';
      error.code = 17;
      throw error;
    }
    if (isCapabilityProbe && cli.capabilityTimeouts) {
      const seen = capabilityProbeCounts.get(path) ?? 0;
      if (seen < cli.capabilityTimeouts) {
        capabilityProbeCounts.set(path, seen + 1);
        const error = new Error(`spawnSync ${path} ETIMEDOUT`) as Error & { stderr: string; killed: boolean; signal: string };
        error.stderr = '';
        error.killed = true;
        error.signal = 'SIGTERM';
        throw error;
      }
    }
    if (isCapabilityProbe && !cli.supportsDontAsk) {
      const error = new Error('Command failed') as Error & { stderr: string; code: number };
      error.stderr = "error: option '--permission-mode <mode>' argument 'dontAsk' is invalid. Allowed choices are acceptEdits, bypassPermissions, default, plan.";
      error.code = 1;
      throw error;
    }
    return { stdout: `${cli.version} (Claude Code)`, stderr: '' };
  }) as typeof ORIGINALS.execFile;
}

beforeEach(() => {
  resetClaudeExecutableCache();
  fakeClis = new Map();
  probeCalls = [];
  capabilityProbeCounts = new Map();
  realPaths = new Map();
  whichOutput = null;
});

afterEach(() => {
  Object.assign(_internals, ORIGINALS);
  resetClaudeExecutableCache();
});

describe('findClaudeExecutable candidate selection', () => {
  it('prefers the newest capable CLI over a stale binary earlier in PATH', async () => {
    installFakes();
    whichOutput = '/opt/homebrew/bin/claude\n/home/tester/.local/bin/claude\n';
    fakeClis.set('/opt/homebrew/bin/claude', { version: '2.0.42', supportsDontAsk: false });
    fakeClis.set('/home/tester/.local/bin/claude', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/home/tester/.local/bin/claude');
  });

  it('prefers the higher version when several candidates are capable', async () => {
    installFakes();
    whichOutput = '/a/claude\n/b/claude\n';
    fakeClis.set('/a/claude', { version: '2.1.100', supportsDontAsk: true });
    fakeClis.set('/b/claude', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/b/claude');
  });

  it('breaks version ties by PATH order', async () => {
    installFakes();
    whichOutput = '/a/claude\n/b/claude\n';
    fakeClis.set('/a/claude', { version: '2.1.176', supportsDontAsk: true });
    fakeClis.set('/b/claude', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/a/claude');
  });

  it('throws an actionable error naming every too-old candidate when none are capable', async () => {
    installFakes();
    whichOutput = '/opt/homebrew/bin/claude\n';
    fakeClis.set('/opt/homebrew/bin/claude', { version: '2.0.42', supportsDontAsk: false });

    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/too old/);
    try {
      await findClaudeExecutable('SDK');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('/opt/homebrew/bin/claude');
      expect(message).toContain('2.0.42');
      expect(message).toContain('dontAsk');
      expect(message).toContain('CLAUDE_CODE_PATH');
    }
  });

  it('falls back to known install locations when PATH has no claude', async () => {
    installFakes();
    whichOutput = null;
    fakeClis.set('/home/tester/.local/bin/claude', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/home/tester/.local/bin/claude');
  });

  it('dedupes PATH repeats and symlink aliases to a single probe', async () => {
    installFakes();
    whichOutput = '/a/claude\n/a/claude\n/alias/claude\n';
    realPaths.set('/alias/claude', '/a/claude');
    fakeClis.set('/a/claude', { version: '2.1.176', supportsDontAsk: true });
    fakeClis.set('/alias/claude', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/a/claude');
    expect(probeCalls.filter((call) => call.args.includes('--permission-mode')).length).toBe(1);
  });

  it('keeps the not-found error when nothing is installed', async () => {
    installFakes();
    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/Claude executable not found/);
  });
});

describe('findClaudeExecutable cold-start race', () => {
  it('selects a current CLI whose first capability probe times out on a cold start', async () => {
    installFakes();
    whichOutput = '/home/tester/.local/bin/claude\n';
    fakeClis.set('/home/tester/.local/bin/claude', {
      version: '2.1.176',
      supportsDontAsk: true,
      capabilityTimeouts: 1,
    });

    expect(await findClaudeExecutable('SDK')).toBe('/home/tester/.local/bin/claude');
  });

  it('does not throw "too old" when a timing-out capability probe leaves no flag-rejection proof', async () => {
    installFakes();
    whichOutput = '/home/tester/.local/bin/claude\n';
    fakeClis.set('/home/tester/.local/bin/claude', {
      version: '2.1.176',
      supportsDontAsk: true,
      capabilityTimeouts: 5,
    });

    expect(await findClaudeExecutable('SDK')).toBe('/home/tester/.local/bin/claude');
  });

  it('still rejects a genuinely old CLI that writes a flag-rejection error to stderr', async () => {
    installFakes();
    whichOutput = '/opt/homebrew/bin/claude\n';
    fakeClis.set('/opt/homebrew/bin/claude', { version: '2.0.42', supportsDontAsk: false });

    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/too old/);
  });
});

describe('findClaudeExecutable broken candidates', () => {
  const ORIGINAL_WARN = logger.warn;
  let warnings: string[];

  beforeEach(() => {
    warnings = [];
    logger.warn = ((_component: unknown, message: string) => {
      warnings.push(message);
    }) as typeof logger.warn;
  });

  afterEach(() => {
    logger.warn = ORIGINAL_WARN;
  });

  it('skips a broken candidate with a --version-check warning and picks the capable CLI', async () => {
    installFakes();
    whichOutput = '/broken/claude\n/good/claude\n';
    fakeClis.set('/broken/claude', { version: '0.0.0', supportsDontAsk: false, broken: true });
    fakeClis.set('/good/claude', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/good/claude');
    expect(warnings.some((m) => m.includes('/broken/claude') && m.includes('failed --version check'))).toBe(true);
  });

  it('warns with desktop-app guidance when the broken candidate is a desktop-app path', async () => {
    installFakes({
      platform: 'win32',
      whereOutputs: {
        claude: 'C:\\Users\\tester\\AppData\\Local\\AnthropicClaude\\claude.exe\r\nC:\\good\\claude.exe\r\n',
      },
    });
    fakeClis.set('C:\\Users\\tester\\AppData\\Local\\AnthropicClaude\\claude.exe', { version: '0.0.0', supportsDontAsk: false, broken: true });
    fakeClis.set('C:\\good\\claude.exe', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('C:\\good\\claude.exe');
    expect(warnings.some((m) => m.includes('desktop app') && m.includes('AnthropicClaude'))).toBe(true);
  });

  it('falls through to not-found when the only candidate is broken and not present on disk', async () => {
    installFakes();
    whichOutput = '/broken/claude\n';

    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/Claude executable not found/);
  });

  it('reports a configured CLAUDE_CODE_PATH that exists but cannot be launched', async () => {
    installFakes({ settingsPath: '/custom/claude' });
    fakeClis.set('/custom/claude', { version: '0.0.0', supportsDontAsk: false, broken: true });

    let caught: unknown;
    try {
      await findClaudeExecutable('SDK');
    } catch (error) {
      caught = error;
    }
    expect(isClaudeExecutableUnspawnable(caught)).toBe(true);
    expect((caught as Error).message).toMatch(/exists but could not be executed/);
    expect((caught as Error).message).toMatch(/shebang|native-installer/);
  });

  it('reports a configured CLAUDE_CODE_PATH that ran but failed its version probe without claiming it could not launch', async () => {
    installFakes({ settingsPath: '/custom/claude' });
    fakeClis.set('/custom/claude', { version: '0.0.0', supportsDontAsk: false, ranButFailed: true });

    let caught: unknown;
    try {
      await findClaudeExecutable('SDK');
    } catch (error) {
      caught = error;
    }
    expect(isClaudeExecutableUnspawnable(caught)).toBe(false);
    expect((caught as Error).message).toMatch(/ran but failed its version probe/);
    expect((caught as Error).message).not.toMatch(/could not be executed|shebang|native-installer/);
  });

  it('reports a desktop-app CLAUDE_CODE_PATH with CLI install guidance', async () => {
    const desktopPath = 'C:\\Users\\tester\\AppData\\Local\\AnthropicClaude\\claude.exe';
    installFakes({ settingsPath: desktopPath });
    fakeClis.set(desktopPath, { version: '0.0.0', supportsDontAsk: false, broken: true });

    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/desktop app/);
  });
});

describe('findClaudeExecutable explicit CLAUDE_CODE_PATH', () => {
  it('returns a capable configured path without scanning PATH', async () => {
    installFakes({ settingsPath: '/custom/claude' });
    fakeClis.set('/custom/claude', { version: '2.1.150', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/custom/claude');
    expect(probeCalls.every((call) => call.path === '/custom/claude')).toBe(true);
  });

  it('fails loud when the configured path is too old instead of dying at spawn', async () => {
    installFakes({ settingsPath: '/custom/claude' });
    fakeClis.set('/custom/claude', { version: '2.0.42', supportsDontAsk: false });

    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/too old/);
    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/2\.0\.42/);
  });

  it('still reports a missing configured path', async () => {
    installFakes({ settingsPath: '/missing/claude' });
    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/does not exist/);
  });

  it('expands a leading ~ so a tilde path resolves instead of dying with ENOENT', async () => {
    installFakes({ settingsPath: '~/.local/bin/claude' });
    fakeClis.set('/home/tester/.local/bin/claude', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/home/tester/.local/bin/claude');
    expect(probeCalls.every((call) => call.path === '/home/tester/.local/bin/claude')).toBe(true);
  });

  it('labels a verbatim absolute path as un-expanded so a redacted ~ is not mistaken for a tilde setting', async () => {
    installFakes({ settingsPath: '/home/tester/.local/bin/claude' });
    fakeClis.set('/home/tester/.local/bin/claude', { version: '0.0.0', supportsDontAsk: false, broken: true });

    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/used verbatim, no tilde expansion/);
  });

  it('labels a tilde path as expanded in the error so the two forms are visible', async () => {
    installFakes({ settingsPath: '~/.local/bin/claude' });
    fakeClis.set('/home/tester/.local/bin/claude', { version: '0.0.0', supportsDontAsk: false, broken: true });

    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/tilde-expanded to "\/home\/tester\/\.local\/bin\/claude"/);
  });
});

describe('findClaudeExecutable caching', () => {
  it('invalidates cached discovery when a configured path is added, changed or cleared', async () => {
    installFakes();
    whichOutput = '/auto/claude\n';
    for (const path of ['/auto/claude', '/custom/first', '/custom/second']) {
      fakeClis.set(path, { version: '2.1.176', supportsDontAsk: true });
    }
    expect(await findClaudeExecutable()).toBe('/auto/claude');
    for (const [setting, expected] of [['/custom/first', '/custom/first'], ['/custom/second', '/custom/second'], ['', '/auto/claude']]) {
      _internals.loadSettings = () => ({ CLAUDE_CODE_PATH: setting }) as ReturnType<typeof ORIGINALS.loadSettings>;
      expect(await findClaudeExecutable()).toBe(expected);
    }
  });

  it('caches a successful resolution and skips re-probing', async () => {
    installFakes();
    whichOutput = '/a/claude\n';
    fakeClis.set('/a/claude', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/a/claude');
    const probesAfterFirst = probeCalls.length;
    expect(await findClaudeExecutable('SDK')).toBe('/a/claude');
    expect(probeCalls.length).toBe(probesAfterFirst);

    resetClaudeExecutableCache();
    await findClaudeExecutable('SDK');
    expect(probeCalls.length).toBeGreaterThan(probesAfterFirst);
  });

  it('never caches failure — a fixed CLI is picked up on the next call', async () => {
    installFakes();
    whichOutput = '/a/claude\n';
    fakeClis.set('/a/claude', { version: '2.0.42', supportsDontAsk: false });
    await expect(findClaudeExecutable('SDK')).rejects.toThrow(/too old/);

    fakeClis.set('/a/claude', { version: '2.1.176', supportsDontAsk: true });
    expect(await findClaudeExecutable('SDK')).toBe('/a/claude');
  });

  it('re-resolves when the cached binary disappears', async () => {
    installFakes();
    whichOutput = '/a/claude\n/b/claude\n';
    fakeClis.set('/a/claude', { version: '2.1.176', supportsDontAsk: true });
    fakeClis.set('/b/claude', { version: '2.1.100', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('/a/claude');
    fakeClis.delete('/a/claude');
    whichOutput = '/b/claude\n';
    expect(await findClaudeExecutable('SDK')).toBe('/b/claude');
  });
});

describe('findClaudeExecutable on Windows', () => {
  it('probes where-discovered candidates and applies the same version preference', async () => {
    installFakes({
      platform: 'win32',
      whereOutputs: {
        'claude.cmd': 'C:\\old\\claude.cmd\r\n',
        claude: 'C:\\new\\claude.exe\r\n',
      },
    });
    fakeClis.set('C:\\old\\claude.cmd', { version: '2.0.42', supportsDontAsk: false });
    fakeClis.set('C:\\new\\claude.exe', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('C:\\new\\claude.exe');
  });

  it('prefers the native .exe over a same-version .cmd shim (avoids the SDK EINVAL)', async () => {
    installFakes({
      platform: 'win32',
      whereOutputs: {
        claude: 'C:\\install\\claude.cmd\r\nC:\\install\\claude.exe\r\n',
        'claude.cmd': 'C:\\install\\claude.cmd\r\n',
      },
    });
    fakeClis.set('C:\\install\\claude.cmd', { version: '2.1.176', supportsDontAsk: true });
    fakeClis.set('C:\\install\\claude.exe', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('C:\\install\\claude.exe');
  });

  it('never probes a where hit in the current directory, even at a higher version', async () => {
    // where.exe lists the current directory first, and hooks run in the
    // user's project: a planted claude.exe there must not be a candidate.
    const plantedClaude = join(process.cwd(), 'claude.exe');
    installFakes({
      platform: 'win32',
      whereOutputs: {
        claude: `${plantedClaude}\r\nC:\\install\\claude.exe\r\n`,
      },
    });
    fakeClis.set(plantedClaude, { version: '9.9.9', supportsDontAsk: true });
    fakeClis.set('C:\\install\\claude.exe', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('C:\\install\\claude.exe');
    expect(probeCalls.some((call) => call.path === plantedClaude)).toBe(false);
  });
});

describe('findClaudeExecutable WinGet installs', () => {
  const link = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe';
  const target = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_source\\claude.exe';

  it.each([
    ['absolute', target],
    ['relative', '..\\Packages\\Anthropic.ClaudeCode_source\\claude.exe'],
    ['extended-length', `\\\\?\\${target}`],
    ['network', '\\\\?\\UNC\\server\\share\\claude.exe'],
  ])('launches the target of a where-discovered %s link when realpath fails', async (kind, linkTarget) => {
    const expected = kind === 'network' ? '\\\\server\\share\\claude.exe' : target;
    installFakes({ platform: 'win32', whereOutputs: { claude: `${link}\r\n` }, links: { [link]: linkTarget } });
    fakeClis.set(link, { version: '2.1.317', supportsDontAsk: true, broken: true });
    fakeClis.set(expected, { version: '2.1.317', supportsDontAsk: true });

    expect(await findClaudeExecutable()).toBe(expected);
    expect(probeCalls).toEqual([{ path: expected, args: [...CAPABILITY_PROBE_ARGS] }]);
  });

  it('resolves an explicit link without replacing the configured override with a newer CLI', async () => {
    installFakes({ platform: 'win32', settingsPath: link, links: { [link]: target }, whereOutputs: { claude: 'C:/newer/claude.exe' } });
    fakeClis.set('C:/newer/claude.exe', { version: '9.0.0', supportsDontAsk: true });
    fakeClis.set(link, { version: '2.1.317', supportsDontAsk: true, broken: true });
    fakeClis.set(target, { version: '2.1.317', supportsDontAsk: true });
    expect(await findClaudeExecutable()).toBe(target);
    expect(await findClaudeExecutable()).toBe(target);
    expect(probeCalls).toEqual([{ path: target, args: [...CAPABILITY_PROBE_ARGS] }]);
  });

  it('resolves a known home-directory link', async () => {
    const homeLink = join('/home/tester', '.local', 'bin', 'claude.exe');
    installFakes({ platform: 'win32', links: { [homeLink]: target } });
    fakeClis.set(homeLink, { version: '2.1.317', supportsDontAsk: true, broken: true });
    fakeClis.set(target, { version: '2.1.317', supportsDontAsk: true });
    expect(await findClaudeExecutable()).toBe(target);
    expect(probeCalls.some(call => call.path === homeLink)).toBe(false);
  });

  it('probes a link and its directly discovered target only once', async () => {
    installFakes({ platform: 'win32', whereOutputs: { claude: `${link}\r\n${target}\r\n` }, links: { [link]: target } });
    fakeClis.set(link, { version: '2.1.317', supportsDontAsk: true, broken: true });
    fakeClis.set(target, { version: '2.1.317', supportsDontAsk: true });
    expect(await findClaudeExecutable()).toBe(target);
    expect(probeCalls).toEqual([{ path: target, args: [...CAPABILITY_PROBE_ARGS] }]);
  });

  it('keeps probing other candidates if reading a link fails', async () => {
    installFakes({ platform: 'win32', whereOutputs: { claude: `${link}\r\n${target}\r\n` }, links: { [link]: target } });
    Object.assign(_internals, { readlinkSync: () => { throw new Error('UNKNOWN'); } });
    fakeClis.set(link, { version: '2.1.317', supportsDontAsk: true, broken: true });
    fakeClis.set(target, { version: '2.1.317', supportsDontAsk: true });
    expect(await findClaudeExecutable()).toBe(target);
  });

  it.each([undefined, '/redirected/local'])('finds the newest compatible package without a shortcut (local app data: %s)', async (localAppData) => {
    const root = join(localAppData ?? '/home/tester/AppData/Local', 'Microsoft', 'WinGet', 'Packages');
    const packages = ['Anthropic.ClaudeCode_old', 'Anthropic.ClaudeCode_new', 'Anthropic.ClaudeCode_incompatible', 'Other.Product_source'];
    installFakes({ platform: 'win32', wingetPackages: packages, localAppData, whereOutputs: { claude: 'C:\\old\\claude.exe\r\n' } });
    fakeClis.set('C:\\old\\claude.exe', { version: '1.0.108', supportsDontAsk: false });
    fakeClis.set(join(root, packages[0], 'claude.exe'), { version: '2.1.9', supportsDontAsk: true });
    const newest = join(root, packages[1], 'claude.exe');
    fakeClis.set(newest, { version: '2.1.317', supportsDontAsk: true });
    fakeClis.set(join(root, packages[2], 'claude.exe'), { version: '3.0.0', supportsDontAsk: false });
    const unrelated = join(root, packages[3], 'claude.exe');
    fakeClis.set(unrelated, { version: '9.0.0', supportsDontAsk: true });

    expect(await findClaudeExecutable()).toBe(newest);
    expect(probeCalls.some(call => call.path === unrelated)).toBe(false);
  });

  it('continues with PATH candidates when the package directory cannot be read', async () => {
    installFakes({ platform: 'win32', whereOutputs: { claude: `${target}\r\n` } });
    Object.assign(_internals, { readdir: () => { throw new Error('EACCES'); } });
    fakeClis.set(target, { version: '2.1.317', supportsDontAsk: true });
    expect(await findClaudeExecutable()).toBe(target);
  });
});

describe('findClaudeExecutable code-page-garbled where output (#4694)', () => {
  const GARBLED_CLAUDE = 'C:\\Users\\\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\\.local\\bin\\claude.exe';

  it('drops where hits that do not exist instead of probing them', async () => {
    installFakes({
      platform: 'win32',
      whereOutputs: {
        claude: `${GARBLED_CLAUDE}\r\nC:\\real\\claude.exe\r\n`,
      },
    });
    fakeClis.set('C:\\real\\claude.exe', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('C:\\real\\claude.exe');
    expect(probeCalls.some((call) => call.path === GARBLED_CLAUDE)).toBe(false);
  });

  it('finds the native-installer CLI at ~/.local/bin/claude.exe when every where hit is garbled', async () => {
    installFakes({
      platform: 'win32',
      whereOutputs: {
        claude: `${GARBLED_CLAUDE}\r\n`,
      },
    });
    const homeCli = join(_internals.homedir(), '.local', 'bin', 'claude.exe');
    fakeClis.set(homeCli, { version: '2.1.283', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe(homeCli);
  });

  it('still returns a where hit that exists on disk (#2222 discovery contract)', async () => {
    installFakes({
      platform: 'win32',
      whereOutputs: {
        claude: `${GARBLED_CLAUDE}\r\nC:\\good\\claude.exe\r\n`,
      },
    });
    fakeClis.set('C:\\good\\claude.exe', { version: '2.1.176', supportsDontAsk: true });

    expect(await findClaudeExecutable('SDK')).toBe('C:\\good\\claude.exe');
  });
});

describe('findClaudeExecutable present-but-unspawnable detection', () => {
  const ORIGINAL_WARN = logger.warn;
  let warnings: string[];

  beforeEach(() => {
    warnings = [];
    logger.warn = ((_component: unknown, message: string) => {
      warnings.push(message);
    }) as typeof logger.warn;
  });

  afterEach(() => {
    logger.warn = ORIGINAL_WARN;
  });

  it('throws ClaudeExecutableUnspawnableError when a broken candidate exists on disk', async () => {
    installFakes();
    whichOutput = '/stale/claude\n';
    fakeClis.set('/stale/claude', { version: '0.0.0', supportsDontAsk: false, broken: true });

    let caught: unknown;
    try {
      await findClaudeExecutable('SDK');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(isClaudeExecutableUnspawnable(caught)).toBe(true);
    if (isClaudeExecutableUnspawnable(caught)) {
      expect(caught.candidates).toEqual([
        { path: '/stale/claude', detail: expect.any(String) },
      ]);
      expect(caught.message).toContain('ENOENT');
      expect(caught.message).toContain('/stale/claude');
    }
    expect(warnings.some((m) => m.includes('/stale/claude') && m.includes('failed --version check'))).toBe(true);
  });

  it('throws ClaudeExecutableUnspawnableError when the configured CLAUDE_CODE_PATH exists but cannot be spawned', async () => {
    installFakes({ settingsPath: '/pinned/claude' });
    fakeClis.set('/pinned/claude', { version: '0.0.0', supportsDontAsk: false, broken: true });

    let caught: unknown;
    try {
      await findClaudeExecutable('SDK');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(isClaudeExecutableUnspawnable(caught)).toBe(true);
    if (isClaudeExecutableUnspawnable(caught)) {
      expect(caught.candidates).toEqual([
        { path: '/pinned/claude', detail: expect.any(String) },
      ]);
      expect(caught.message).toContain('/pinned/claude');
    }
  });

  it('throws the generic not-found Error (NOT ClaudeExecutableUnspawnableError) when nothing exists on disk', async () => {
    installFakes();
    whichOutput = '/missing/claude\n';

    let caught: unknown;
    try {
      await findClaudeExecutable('SDK');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(isClaudeExecutableUnspawnable(caught)).toBe(false);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('Claude executable not found');
  });

  it('throws the generic not-found Error (NOT ClaudeExecutableUnspawnableError) when the only candidate ran but failed its version probe', async () => {
    installFakes();
    whichOutput = '/wrong/claude\n';
    fakeClis.set('/wrong/claude', { version: '0.0.0', supportsDontAsk: false, ranButFailed: true });

    let caught: unknown;
    try {
      await findClaudeExecutable('SDK');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(isClaudeExecutableUnspawnable(caught)).toBe(false);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('Claude executable not found');
  });
});

describe('capability probe contract', () => {
  it('passes the exact flags hardened options force on every spawn', async () => {
    expect([...CAPABILITY_PROBE_ARGS]).toEqual(['--permission-mode', 'dontAsk', '--version']);
  });
});
