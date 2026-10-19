import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';
import {
  findHermesPluginSource,
  hermesHome,
  hermesPluginDirectory,
  installHermesIntegration,
  uninstallHermesIntegration,
} from '../src/services/integrations/HermesInstaller.js';
import {
  HermesConfigShapeError,
  putMcpServer,
  removeMcpServer,
  restoreMemoryProvider,
  selectMemoryProvider,
} from '../src/services/integrations/hermes-config-yaml.js';

const parseYaml = (text: string) => (Bun as unknown as { YAML: { parse(text: string): any } }).YAML.parse(text);

// A config shaped like the one Hermes writes, with the user's own comments.
const HERMES_CONFIG = `# Hermes configuration
model:
  default: some-model
memory:
  memory_enabled: true   # built-in memory stays on
  user_profile_enabled: true
  memory_char_limit: 2200
plugins:
  enabled:
  - herdr-agent-state
mcp_servers:
  other-tool:
    command: node
    args:
    - /opt/other/server.js
    enabled: true

platform_toolsets:
  cli:
  - hermes-cli
`;

let home: string;
let saved: Record<string, string | undefined>;
let logs: ReturnType<typeof spyOn>[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'memindex-hermes-home-'));
  saved = { HERMES_HOME: process.env.HERMES_HOME, LOCALAPPDATA: process.env.LOCALAPPDATA, MEMINDEX_DEV_HOOK_SOURCE: process.env.MEMINDEX_DEV_HOOK_SOURCE };
  process.env.HERMES_HOME = home;
  // The test runs from the repository root, where integrations/hermes/memindex/ is the source.
  process.env.MEMINDEX_DEV_HOOK_SOURCE = '1';
  logs = [spyOn(console, 'log').mockImplementation(() => {}), spyOn(console, 'error').mockImplementation(() => {})];
});

afterEach(() => {
  for (const spy of logs) spy.mockRestore();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(home, { recursive: true, force: true });
});

const configPath = () => join(home, 'config.yaml');
const config = () => readFileSync(configPath(), 'utf-8');

describe('Hermes installer', () => {
  it('installs the plugin and config in the native Windows Hermes home', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      delete process.env.HERMES_HOME;
      process.env.LOCALAPPDATA = join(home, 'LocalAppData');
      const nativeHome = join(home, 'LocalAppData', 'hermes');
      expect(hermesHome()).toBe(nativeHome);
      expect(installHermesIntegration()).toBe(0);
      expect(existsSync(join(nativeHome, 'plugins', 'memindex', '__init__.py'))).toBe(true);
      expect(parseYaml(readFileSync(join(nativeHome, 'config.yaml'), 'utf8')).memory.provider).toBe('memindex');
      expect(uninstallHermesIntegration()).toBe(0);
      delete process.env.LOCALAPPDATA;
      expect(hermesHome()).toBe(join(homedir(), 'AppData', 'Local', 'hermes'));
      process.env.HERMES_HOME = home;
      expect(hermesPluginDirectory()).toBe(join(home, 'plugins', 'memindex'));
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('finds the provider shipped in integrations/hermes/memindex', () => {
    expect(findHermesPluginSource()).toBe(join(process.cwd(), 'integrations', 'hermes', 'memindex'));
  });

  it('installs the plugin, selects it and adds the MCP server, then uninstall puts the config back byte for byte', () => {
    writeFileSync(configPath(), HERMES_CONFIG);
    expect(installHermesIntegration()).toBe(0);

    const plugin = hermesPluginDirectory();
    expect(plugin).toBe(join(home, 'plugins', 'memindex'));
    for (const name of ['__init__.py', 'client.py', 'plugin.yaml', 'README.md']) {
      expect(readFileSync(join(plugin, name))).toEqual(readFileSync(join(process.cwd(), 'integrations', 'hermes', 'memindex', name)));
    }

    const parsed = parseYaml(config());
    expect(parsed.memory).toEqual({ provider: 'memindex', memory_enabled: true, user_profile_enabled: true, memory_char_limit: 2200 });
    expect(parsed.mcp_servers['other-tool']).toEqual({ command: 'node', args: ['/opt/other/server.js'], enabled: true });
    expect(parsed.mcp_servers.memindex.command).toBe(process.execPath);
    expect(parsed.mcp_servers.memindex.args).toHaveLength(1);
    expect(parsed.mcp_servers.memindex.args[0]).toEndWith(join('plugin', 'scripts', 'mcp-server.cjs'));
    expect(existsSync(parsed.mcp_servers.memindex.args[0])).toBe(true);
    expect(parsed.mcp_servers.memindex.enabled).toBe(true);
    expect(parsed.plugins).toEqual({ enabled: ['herdr-agent-state'] });
    // Every line the installer does not own is untouched, comments included.
    for (const line of HERMES_CONFIG.split('\n')) expect(config()).toContain(line);

    expect(uninstallHermesIntegration()).toBe(0);
    expect(config()).toBe(HERMES_CONFIG);
    expect(existsSync(plugin)).toBe(false);
  });

  it('remembers the provider it replaced and puts it back', () => {
    const original = HERMES_CONFIG.replace('  memory_enabled: true', '  provider: "another-provider"  # mine\n  memory_enabled: true');
    writeFileSync(configPath(), original);
    expect(installHermesIntegration()).toBe(0);
    expect(parseYaml(config()).memory.provider).toBe('memindex');
    expect(uninstallHermesIntegration()).toBe(0);
    expect(config()).toBe(original);
  });

  it('installs twice without stacking changes, and the second receipt still restores the original', () => {
    const original = HERMES_CONFIG.replace('  memory_enabled: true', '  provider: another-provider\n  memory_enabled: true');
    writeFileSync(configPath(), original);
    expect(installHermesIntegration()).toBe(0);
    const once = config();
    expect(installHermesIntegration()).toBe(0);
    expect(config()).toBe(once);
    expect(uninstallHermesIntegration()).toBe(0);
    expect(config()).toBe(original);
  });

  it('leaves a provider the user picked after install, and an MCP entry it did not add', () => {
    const handWritten = HERMES_CONFIG.replace('mcp_servers:\n', 'mcp_servers:\n  memindex:\n    command: my-own-node\n    args: []\n');
    writeFileSync(configPath(), handWritten);
    expect(installHermesIntegration()).toBe(0);
    expect(parseYaml(config()).mcp_servers.memindex).toEqual({ command: 'my-own-node', args: [] });
    writeFileSync(configPath(), config().replace('provider: memindex', 'provider: another-provider'));
    const userChoice = config();
    expect(uninstallHermesIntegration()).toBe(0);
    expect(config()).toBe(userChoice);
  });

  it('creates config.yaml when Hermes has none and removes it again on uninstall', () => {
    expect(installHermesIntegration()).toBe(0);
    const parsed = parseYaml(config());
    expect(parsed.memory).toEqual({ provider: 'memindex' });
    expect(Object.keys(parsed.mcp_servers)).toEqual(['memindex']);
    expect(uninstallHermesIntegration()).toBe(0);
    expect(existsSync(configPath())).toBe(false);
    expect(existsSync(hermesPluginDirectory())).toBe(false);
  });

  it('turns empty flow mappings into blocks and back', () => {
    const original = 'memory: {}\nmcp_servers: {}\n';
    writeFileSync(configPath(), original);
    expect(installHermesIntegration()).toBe(0);
    expect(parseYaml(config()).memory).toEqual({ provider: 'memindex' });
    expect(uninstallHermesIntegration()).toBe(0);
    expect(config()).toBe(original);
  });

  it('keeps the permissions of config.yaml', () => {
    writeFileSync(configPath(), HERMES_CONFIG, { mode: 0o600 });
    chmodSync(configPath(), 0o600);
    expect(installHermesIntegration()).toBe(0);
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
    expect(uninstallHermesIntegration()).toBe(0);
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
  });

  for (const marker of ['...', '... # end of config']) {
    it(`inserts missing blocks before the document end marker ${marker}`, () => {
      const original = `model:\n  default: some-model\n${marker}\n# retained footer\n`;
      writeFileSync(configPath(), original);
      expect(installHermesIntegration()).toBe(0);
      const installed = config();
      expect(installed.indexOf('memory:')).toBeLessThan(installed.indexOf(marker));
      expect(installed.indexOf('mcp_servers:')).toBeLessThan(installed.indexOf(marker));
      const parsed = parseYaml(installed);
      expect(parsed.memory.provider).toBe('memindex');
      expect(parsed.mcp_servers.memindex.enabled).toBe(true);
      expect(uninstallHermesIntegration()).toBe(0);
      expect(config()).toBe(original);
    });
  }

  for (const value of ['', '{}', 'null', '~']) {
    it(`preserves commented headers when opening ${value || 'block'} mappings and uninstalling`, () => {
      const original = `memory: ${value} # shared settings\nmcp_servers: ${value} # shared tools\n`;
      writeFileSync(configPath(), original);
      expect(installHermesIntegration()).toBe(0);
      expect(config()).toContain('memory:  # shared settings\n');
      expect(config()).toContain('mcp_servers:  # shared tools\n');
      expect(parseYaml(config()).memory.provider).toBe('memindex');
      expect(installHermesIntegration()).toBe(0);
      expect(uninstallHermesIntegration()).toBe(0);
      expect(config()).toBe(original);
    });
  }

  it('keeps existing block headers with comments byte for byte', () => {
    const original = HERMES_CONFIG.replace('memory:\n', 'memory: # shared settings: null\n')
      .replace('mcp_servers:\n', 'mcp_servers: # shared tools\n');
    writeFileSync(configPath(), original);
    expect(installHermesIntegration()).toBe(0);
    expect(config()).toContain('memory: # shared settings: null\n');
    expect(config()).toContain('mcp_servers: # shared tools\n');
    expect(uninstallHermesIntegration()).toBe(0);
    expect(config()).toBe(original);
  });

  it('refuses a config shape it cannot edit and changes nothing', () => {
    const original = 'memory: {provider: another-provider}\n';
    writeFileSync(configPath(), original);
    expect(installHermesIntegration()).toBe(1);
    expect(config()).toBe(original);
    expect(existsSync(hermesPluginDirectory())).toBe(false);
  });

  it('uninstall keeps files in the plugin folder that it did not install', () => {
    expect(installHermesIntegration()).toBe(0);
    const plugin = hermesPluginDirectory();
    mkdirSync(join(plugin, '__pycache__'));
    writeFileSync(join(plugin, '__pycache__', 'client.cpython-312.pyc'), 'compiled');
    writeFileSync(join(plugin, 'notes.txt'), 'mine');
    expect(uninstallHermesIntegration()).toBe(0);
    expect(readdirSync(plugin)).toEqual(['notes.txt']);
  });

  it('uninstall with nothing installed is a no-op', () => {
    expect(uninstallHermesIntegration()).toBe(0);
    expect(existsSync(configPath())).toBe(false);
  });
});

describe('Hermes config edits', () => {
  it('keeps CRLF line endings and the indent the file already uses', () => {
    const original = 'memory:\r\n    memory_enabled: true\r\n';
    const { text, receipt } = selectMemoryProvider(original, 'memindex');
    expect(text).toBe('memory:\r\n    provider: memindex\r\n    memory_enabled: true\r\n');
    expect(restoreMemoryProvider(text, 'memindex', receipt)).toBe(original);
  });

  it('replaces only its own MCP entry, whichever position it holds', () => {
    const original = 'mcp_servers:\n  a:\n    command: x\n  memindex:\n    command: old\n    args:\n    - one\n  z:\n    command: y\n';
    const { text } = putMcpServer(original, 'memindex', { command: '/bin/node', args: ['/p/mcp-server.cjs'] });
    const parsed = parseYaml(text);
    expect(parsed.mcp_servers.a).toEqual({ command: 'x' });
    expect(parsed.mcp_servers.z).toEqual({ command: 'y' });
    expect(parsed.mcp_servers.memindex).toEqual({ command: '/bin/node', args: ['/p/mcp-server.cjs'], enabled: true });
    const removed = removeMcpServer(text, 'memindex', { mcpHeader: 'mcp_servers:' });
    expect(parseYaml(removed).mcp_servers).toEqual({ a: { command: 'x' }, z: { command: 'y' } });
  });

  it('quotes paths so any character survives', () => {
    const awkward = 'C:\\Users\\a b\\#1: "x"';
    const { text } = putMcpServer('', 'memindex', { command: awkward, args: [awkward], env: { MEMINDEX_DATA_DIR: awkward } });
    expect(parseYaml(text).mcp_servers.memindex).toEqual({ command: awkward, args: [awkward], env: { MEMINDEX_DATA_DIR: awkward }, enabled: true });
  });

  it('throws on inline values instead of guessing', () => {
    expect(() => selectMemoryProvider('memory: {provider: x}\n', 'memindex')).toThrow(HermesConfigShapeError);
    expect(() => putMcpServer('mcp_servers: [a]\n', 'memindex', { command: 'n', args: [] })).toThrow(HermesConfigShapeError);
    expect(() => putMcpServer('"mcp_servers":\n  a:\n    command: x\n', 'memindex', { command: 'n', args: [] })).toThrow(HermesConfigShapeError);
    expect(() => selectMemoryProvider("'memory':\n  memory_enabled: true\n", 'memindex')).toThrow(HermesConfigShapeError);
  });
});
