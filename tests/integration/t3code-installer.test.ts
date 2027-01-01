import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  assertT3CodePluginLoading,
  discoverT3CodeProviders,
  installT3Code,
  t3CodeSettingsPath,
  t3CodeStatus,
  uninstallT3Code,
  type T3CodeProvider,
} from '../../src/services/integrations/T3CodeInstaller.js';
import { migrateInstalledHookCommands } from '../../src/npx-cli/install/migrate-hook-commands.js';
import { toolForHookFile } from '../../src/npx-cli/install/set-up-integrations.js';
import { canonicalIntegrationId } from '../../src/shared/integration-id.js';

const temporary: string[] = [];
const repository = resolve(import.meta.dir, '../..');
afterEach(() => { for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function fixture(settings: unknown) {
  const directory = mkdtempSync(join(tmpdir(), 'memindex-t3code-'));
  temporary.push(directory);
  const settingsPath = join(directory, 'userdata', 'settings.json');
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  return { directory, settingsPath };
}

function nativeCli(directory: string) {
  const command = join(directory, 'native cli');
  const log = join(directory, 'native-calls.jsonl');
  writeFileSync(command, `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
const home = process.env.T3_TEST_DRIVER === 'claude' ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args, home, secret: process.env.T3_TEST_SECRET}) + '\\n');
if (args[0] === '--version') { console.log('codex-cli 0.156.1'); process.exit(0); }
if (process.env.FAIL_NATIVE_INSTALL === '1') { console.error('fixture plugin install failed'); process.exit(2); }
if (args[0] !== 'plugin') process.exit(3);
if (args[1] === 'marketplace' && args[2] === 'add') {
  const root = args[3];
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin/marketplace.json')));
  fs.mkdirSync(path.join(home, 'plugins'), {recursive: true});
  fs.writeFileSync(path.join(home, 'plugins', 'known_marketplaces.json'), JSON.stringify({[manifest.name]: {installLocation: root}}));
}
if (args[1] === 'add' || args[1] === 'install') {
  const known = JSON.parse(fs.readFileSync(path.join(home, 'plugins', 'known_marketplaces.json')));
  const root = known['memindex'].installLocation;
  const version = JSON.parse(fs.readFileSync(path.join(root, 'plugin', '.claude-plugin', 'plugin.json'))).version;
  const marketplace = args[1] === 'add' ? 'memindex-local' : 'memindex';
  const cache = path.join(home, 'plugins', 'cache', marketplace, 'memindex', version);
  if (args[2].startsWith('memindex-hooks@')) fs.cpSync(path.join(root, 'integrations/codex-hooks'), path.join(home, 'plugins', 'cache', marketplace, 'memindex-hooks', '1.0.0'), {recursive: true});
  else for (const file of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.mcp.json', 'scripts/worker-service.cjs', 'scripts/hook-runner.cjs', 'scripts/mcp-server.cjs', 'hooks/hooks.json', 'hooks/codex-hooks.json']) {
    const target = path.join(cache, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.copyFileSync(path.join(root, 'plugin', file), target);
  }
  if (args[1] === 'add') {
    const file = path.join(home, 'plugins', 'fixture-codex.json');
    const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)).installed.filter(plugin => plugin.pluginId !== args[2]) : [];
    fs.writeFileSync(file, JSON.stringify({installed: [...before, {pluginId: args[2], installed: true, version: args[2].startsWith('memindex-hooks@') ? '1.0.0' : version, marketplaceSource: {source: root}}]}));
  }
  else fs.writeFileSync(path.join(home, 'plugins', 'installed_plugins.json'), JSON.stringify({version: 2, plugins: {[args[2]]: [{scope: 'user', installPath: cache, version}]}}));
}
if (args[1] === 'list') {
  if (process.env.T3_TEST_DRIVER === 'claude') {
    const installed = JSON.parse(fs.readFileSync(path.join(home, 'plugins', 'installed_plugins.json'))).plugins;
    console.log(JSON.stringify(Object.entries(installed).flatMap(([id, entries]) => entries.map(entry => ({id, ...entry})))));
  } else console.log(fs.readFileSync(path.join(home, 'plugins', 'fixture-codex.json'), 'utf-8'));
}
if (args[1] === 'install' || args[1] === 'enable') {
  const file = path.join(home, 'settings.json');
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
  if (args[1] === 'enable' && settings.enabledPlugins?.[args[2]] === true) { console.error('plugin is already enabled'); process.exit(1); }
  settings.enabledPlugins = {...settings.enabledPlugins, [args[2]]: true};
  fs.writeFileSync(file, JSON.stringify(settings));
}
`);
  chmodSync(command, 0o755);
  return { command, log };
}

describe('T3 Code provider discovery', () => {
  it('honors explicit instances, disabled flags, legacy homes, and nonsecret environment', () => {
    const { directory, settingsPath } = fixture({
      providers: { codex: { homePath: '/legacy-not-used' }, claudeAgent: { homePath: '/legacy-claude', binaryPath: '/tools/claude' } },
      providerInstances: {
        codex: { driver: 'codex', enabled: false, config: { homePath: '/disabled' } },
        work: { driver: 'codex', config: { homePath: '/codex-work', shadowHomePath: '/codex-shadow', binaryPath: '/tools/codex' }, environment: [
          { name: 'T3_TEST_SECRET', sensitive: true, value: 'never-forward' },
          { name: 'PATH', value: '/provider/bin', sensitive: false },
        ] },
        off: { driver: 'claudeAgent', config: { enabled: false } },
        future: { driver: 'custom-provider', config: { ownSetting: 'preserved' } },
      },
    });
    const before = readFileSync(settingsPath, 'utf-8');
    const providers = discoverT3CodeProviders(settingsPath, { PATH: '/base/bin' });
    expect(providers.map(provider => provider.id)).toEqual(['work', 'claudeAgent']);
    expect(providers[0].homePath).toBe(resolve('/codex-work'));
    expect(providers[0].environment.CODEX_HOME).toBe(resolve('/codex-work'));
    expect(providers[0].environment.PATH).toBe('/provider/bin');
    expect(providers[0].environment.T3_TEST_SECRET).toBeUndefined();
    expect(providers[1].command).toBe('/tools/claude');
    expect(readFileSync(settingsPath, 'utf-8')).toBe(before);
    expect(existsSync(join(directory, 'statev2.sqlite'))).toBe(false);
  });

  it('resolves T3-managed Codex and installs into its shared source home', () => {
    const { directory, settingsPath } = fixture({ providerInstances: { personal: { driver: 'codex', config: { setupMode: 'managed', homePath: '/shared', shadowHomePath: '/shadow', binaryPath: '/ignored' } } } });
    const root = join(directory, 'tools', 'codex');
    const command = join(root, '0.156.1', 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
    mkdirSync(dirname(command), { recursive: true });
    writeFileSync(command, 'fixture');
    writeFileSync(join(root, 'active.json'), '{"version":"0.156.1"}');
    const [provider] = discoverT3CodeProviders(settingsPath, { CODEX_HOME: '/ambient-not-used' });
    expect(provider.command).toBe(command);
    expect(provider.homePath).toBe(resolve('/shared'));
  });

  it('uses a default Codex provider for an initialized empty document and accepts BOMs', () => {
    const { settingsPath } = fixture({});
    writeFileSync(settingsPath, '\uFEFF{}');
    expect(discoverT3CodeProviders(settingsPath)[0].id).toBe('codex');
  });

  it('resolves custom settings and CLI aliases', () => {
    expect(t3CodeSettingsPath({ environment: { T3CODE_HOME: '/custom-t3' } })).toBe(resolve('/custom-t3/userdata/settings.json'));
    expect(t3CodeSettingsPath({ settingsPath: '/chosen.json', environment: { MEMINDEX_T3CODE_SETTINGS_PATH: '/other.json' } })).toBe(resolve('/chosen.json'));
    expect(canonicalIntegrationId('t3')).toBe('t3code');
    expect(canonicalIntegrationId('t3-code')).toBe('t3code');
  });

  it('rejects malformed provider configuration instead of silently ignoring it', () => {
    const { settingsPath } = fixture({ providerInstances: { codex: { driver: 'codex', config: [] } } });
    expect(() => discoverT3CodeProviders(settingsPath)).toThrow('Invalid config');
  });
});

describe('T3 Code launch compatibility', () => {
  const provider = (driver: T3CodeProvider['driver'], launchArgs: string): T3CodeProvider => ({ id: 'test', driver, launchArgs, homePath: '/home', command: 'fixture', environment: {} });
  it('preserves current SDK defaults and explicitly enabled settings', () => {
    expect(() => assertT3CodePluginLoading(provider('claudeAgent', ''))).not.toThrow();
    expect(() => assertT3CodePluginLoading(provider('claudeAgent', '--chrome --setting-sources "user,project,local"'))).not.toThrow();
    expect(() => assertT3CodePluginLoading(provider('codex', '-c features.hooks=true'))).not.toThrow();
  });
  it.each(['--setting-sources ""', '--setting-sources=project,local', '--disable-all-hooks', '--strict-mcp-config=true'])('refuses Claude overrides that block memory: %s', launchArgs => {
    expect(() => assertT3CodePluginLoading(provider('claudeAgent', launchArgs))).toThrow();
  });
  it.each(['-c features.hooks=false', '--config=features.hooks=false', '--disable hooks', '--disable=hooks', '-c \'plugins."memindex@memindex-local".enabled=false\'', '-c \'plugins."memindex-hooks@memindex-local".enabled=false\''])('refuses Codex overrides that block memory: %s', launchArgs => {
    expect(() => assertT3CodePluginLoading(provider('codex', launchArgs))).toThrow();
  });
});

describe('T3 Code native plugin installation', () => {
  it.skipIf(process.platform === 'win32')('installs both providers using their real subprocess environments; repeats safely and removes only MemIndex', async () => {
    const { directory, settingsPath } = fixture({});
    const { command, log } = nativeCli(directory);
    const codexHome = join(directory, 'codex home');
    const claudeHome = join(directory, 'claude home');
    mkdirSync(codexHome);
    mkdirSync(claudeHome);
    writeFileSync(join(codexHome, 'config.toml'), 'model = "keep-model"\n\n[mcp_servers.other]\ncommand = "keep-command"\n\n[unrelated]\nhooks = false\n');
    writeFileSync(join(claudeHome, 'settings.json'), '{"enabledPlugins":{"other@marketplace":true},"permissions":{"allow":["Read"]}}');
    writeFileSync(settingsPath, JSON.stringify({ providerInstances: {
      codex: { driver: 'codex', environment: [{ name: 'T3_TEST_DRIVER', value: 'codex' }], config: { binaryPath: command, homePath: codexHome, shadowHomePath: join(directory, 'never-write-shadow'), launchArgs: '--config model="keep-model"' } },
      claude: { driver: 'claudeAgent', environment: [{ name: 'T3_TEST_DRIVER', value: 'claude' }], config: { binaryPath: command, homePath: claudeHome } },
    }, futureSetting: { keep: true } }));
    const before = readFileSync(settingsPath, 'utf-8');
    const ambientHome = process.env.CODEX_HOME;
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await installT3Code(repository, { settingsPath })).toBe(0);
      expect(await installT3Code(repository, { settingsPath })).toBe(0);
      expect(t3CodeStatus({ settingsPath })).toBe(0);
      const hooksCopy = join(codexHome, 'plugins', 'cache', 'memindex-local', 'memindex-hooks');
      renameSync(hooksCopy, `${hooksCopy}-away`);
      expect(t3CodeStatus({ settingsPath })).toBe(1);
      renameSync(`${hooksCopy}-away`, hooksCopy);
      expect(t3CodeStatus({ settingsPath })).toBe(0);
      rmSync(join(codexHome, 'plugins', 'cache'), { recursive: true });
      expect(t3CodeStatus({ settingsPath })).toBe(1);
      expect(readFileSync(settingsPath, 'utf-8')).toBe(before);
      expect(process.env.CODEX_HOME).toBe(ambientHome);
      expect(existsSync(join(directory, 'never-write-shadow'))).toBe(false);
      const codexConfig = readFileSync(join(codexHome, 'config.toml'), 'utf-8');
      expect(codexConfig).toContain('[features]\nhooks = true');
      expect(codexConfig).toContain('[plugins."memindex@memindex-local"]\nenabled = true');
      expect(codexConfig).toContain('[plugins."memindex-hooks@memindex-local"]\nenabled = true');
      expect(codexConfig).toContain('[mcp_servers.other]\ncommand = "keep-command"');
      const claudeSettings = JSON.parse(readFileSync(join(claudeHome, 'settings.json'), 'utf-8'));
      expect(claudeSettings.enabledPlugins['memindex@memindex']).toBe(true);
      expect(claudeSettings.enabledPlugins['other@marketplace']).toBe(true);
      const calls = readFileSync(log, 'utf-8').trim().split('\n').map(line => JSON.parse(line));
      expect(calls.filter(call => call.args[1] === 'install').every(call => call.home === claudeHome)).toBe(true);
      expect(calls.filter(call => call.args[1] === 'add').every(call => call.home === codexHome)).toBe(true);
      expect(uninstallT3Code({ settingsPath })).toBe(0);
      expect(t3CodeStatus({ settingsPath })).toBe(1);
      expect(readFileSync(join(codexHome, 'config.toml'), 'utf-8')).toContain('[plugins."memindex@memindex-local"]\nenabled = false');
      expect(readFileSync(join(codexHome, 'config.toml'), 'utf-8')).toContain('[plugins."memindex-hooks@memindex-local"]\nenabled = false');
      const removed = JSON.parse(readFileSync(join(claudeHome, 'settings.json'), 'utf-8'));
      expect(removed.enabledPlugins['memindex@memindex']).toBe(false);
      expect(removed.enabledPlugins['other@marketplace']).toBe(true);
      expect(removed.permissions).toEqual({ allow: ['Read'] });
      expect(readFileSync(settingsPath, 'utf-8')).toBe(before);
    } finally { logSpy.mockRestore(); }
  });

  it('fails incompatible launch arguments before installing either provider', async () => {
    const { settingsPath } = fixture({ providers: { codex: {}, claudeAgent: { launchArgs: '--setting-sources project' } } });
    const spawn = () => { throw new Error('must not spawn'); };
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    try { expect(await installT3Code(repository, { settingsPath, spawn })).toBe(1); }
    finally { errorSpy.mockRestore(); }
  });

  it('reports a failed provider while completing other enabled providers', async () => {
    const { directory, settingsPath } = fixture({ providers: { codex: { homePath: '/unavailable' }, claudeAgent: { homePath: '/other' } } });
    const calls: string[] = [];
    const spawn = (provider: T3CodeProvider, args: string[]) => {
      calls.push(provider.id);
      return { status: provider.driver === 'codex' && args[0] !== '--version' ? 2 : 0, stdout: args[0] === '--version' ? 'codex-cli 0.156.1' : '', stderr: 'fixture error', pid: 0, output: [], signal: null };
    };
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await installT3Code(repository, { settingsPath, spawn })).toBe(1);
      expect(calls).toContain('codex');
      expect(calls).toContain('claudeAgent');
      expect(existsSync(join(directory, 'statev2.sqlite'))).toBe(false);
    } finally { errorSpy.mockRestore(); logSpy.mockRestore(); }
  });

  it.each(['missing version', 'invalid version', 'missing executable'])('still installs Claude when managed Codex has a %s', async problem => {
    const { directory, settingsPath } = fixture({});
    writeFileSync(settingsPath, JSON.stringify({ providers: {
      codex: { homePath: join(directory, 'codex'), setupMode: 'managed' },
      claudeAgent: { homePath: join(directory, 'claude') },
    } }));
    if (problem !== 'missing version') {
      const managed = join(directory, 'tools', 'codex');
      mkdirSync(managed, { recursive: true });
      writeFileSync(join(managed, 'active.json'), JSON.stringify({ version: problem === 'invalid version' ? '../invalid' : '0.156.1' }));
    }
    const calls: string[] = [];
    const spawn = (provider: T3CodeProvider) => {
      calls.push(provider.id);
      return { status: 0, stdout: '', stderr: '', pid: 0, output: [], signal: null };
    };
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await installT3Code(repository, { settingsPath, spawn })).toBe(1);
      expect(calls).toEqual(['claudeAgent', 'claudeAgent', 'claudeAgent']);
      expect(errorSpy.mock.calls.some(([message]) => message.startsWith('T3 Code codex:'))).toBe(true);
    } finally { errorSpy.mockRestore(); logSpy.mockRestore(); }
  });

  for (const repo of ['imogenlabs/memindex']) it.skipIf(process.platform === 'win32')(`refreshes a stale official marketplace from ${repo} without disturbing other registrations`, async () => {
    const { directory, settingsPath } = fixture({});
    const { command } = nativeCli(directory);
    const homePath = join(directory, 'claude');
    const plugins = join(homePath, 'plugins');
    mkdirSync(plugins, { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ providers: { claudeAgent: { binaryPath: command, homePath } } }));
    writeFileSync(join(plugins, 'known_marketplaces.json'), JSON.stringify({
      'memindex': { source: { source: 'github', repo }, installLocation: join(directory, 'old-bundle') },
      other: { installLocation: '/keep-other-marketplace' },
    }));
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await installT3Code(repository, { settingsPath, environment: { ...process.env, T3_TEST_DRIVER: 'claude' } })).toBe(0);
      const known = JSON.parse(readFileSync(join(plugins, 'known_marketplaces.json'), 'utf-8'));
      expect(known['memindex'].installLocation).toBe(repository);
      expect(known['memindex'].source).toEqual({ source: 'directory', path: repository });
      expect(known.other).toEqual({ installLocation: '/keep-other-marketplace' });
      const environment = { ...process.env, T3_TEST_DRIVER: 'claude' };
      expect(t3CodeStatus({ settingsPath, environment })).toBe(0);
      rmSync(join(plugins, 'known_marketplaces.json'));
      expect(t3CodeStatus({ settingsPath, environment })).toBe(1);
    } finally { logSpy.mockRestore(); }
  });

  it('checks the effective live Claude folder when a historical cache path no longer exists', () => {
    const { directory, settingsPath } = fixture({});
    const homePath = join(directory, 'claude');
    mkdirSync(join(homePath, 'plugins'), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ providers: { claudeAgent: { homePath } } }));
    writeFileSync(join(homePath, 'settings.json'), '{"enabledPlugins":{"memindex@memindex":true}}');
    writeFileSync(join(homePath, 'plugins', 'known_marketplaces.json'), JSON.stringify({ 'memindex': { installLocation: repository } }));
    const spawn = () => ({ status: 0, stdout: JSON.stringify([{ id: 'memindex@memindex', scope: 'user', installPath: join(directory, 'deleted-cache'), readFromFolder: join(repository, 'plugin') }]), stderr: '', pid: 0, output: [], signal: null });
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try { expect(t3CodeStatus({ settingsPath, spawn })).toBe(0); }
    finally { logSpy.mockRestore(); }
  });

  it('removes disabled providers even after a managed executable was deleted', () => {
    const { directory, settingsPath } = fixture({});
    const homePath = join(directory, 'shared');
    mkdirSync(homePath);
    writeFileSync(join(homePath, 'config.toml'), '[plugins."memindex@memindex-local"]\nenabled = true\n\n[features]\nhooks = false\n');
    writeFileSync(settingsPath, JSON.stringify({ providerInstances: { codex: { driver: 'codex', enabled: false, config: { homePath, setupMode: 'managed' } } } }));
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(uninstallT3Code({ settingsPath })).toBe(0);
      expect(readFileSync(join(homePath, 'config.toml'), 'utf-8')).toContain('enabled = false');
    } finally { logSpy.mockRestore(); }
  });
});

describe('T3 Code Antigravity provider', () => {
  function antigravity(instances: Record<string, unknown> = { antigravity: { driver: 'antigravity', enabled: true } }) {
    const { directory, settingsPath } = fixture({ providerInstances: instances });
    const profile = join(directory, 'userdata', 'providers', 'antigravity', createHash('sha256').update('antigravity').digest('hex'));
    return { directory, settingsPath, hooks: join(profile, 'config', 'hooks.json'), mcp: join(directory, 'gemini', 'mcp_config.json') };
  }
  const install = (f: ReturnType<typeof antigravity>) => installT3Code(repository, { settingsPath: f.settingsPath, antigravityMcpConfigPath: f.mcp });
  const quiet = async <T>(run: () => T | Promise<T>): Promise<{ result: T; output: string }> => {
    const lines: string[] = [];
    const spies = (['log', 'error'] as const).map(name => spyOn(console, name).mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')); }));
    try { return { result: await run(), output: lines.join('\n') }; } finally { for (const spy of spies) spy.mockRestore(); }
  };

  it('adds hooks to the profile T3 Code runs Antigravity from, before its first use, and keeps other hooks', async () => {
    const f = antigravity();
    expect((await quiet(() => t3CodeStatus({ settingsPath: f.settingsPath, antigravityMcpConfigPath: f.mcp }))).result).toBe(1);
    expect((await quiet(() => install(f))).result).toBe(0);
    const first = readFileSync(f.hooks, 'utf-8');
    expect(Object.keys(JSON.parse(first).memindex).sort()).toEqual(['PostInvocation', 'PostToolUse', 'PreInvocation', 'SessionStart', 'Stop']);
    expect(first).toContain(join(repository, 'plugin', 'scripts', 'hook-runner.cjs').replace(/\\/g, '/'));
    expect(JSON.parse(readFileSync(f.mcp, 'utf-8')).mcpServers.memindex.args).toEqual([join(repository, 'plugin', 'scripts', 'mcp-server.cjs')]);
    writeFileSync(f.hooks, JSON.stringify({ mine: { Stop: [{ type: 'command', command: 'keep-me' }] }, ...JSON.parse(first) }));
    expect((await quiet(() => install(f))).result).toBe(0);
    expect(JSON.parse(readFileSync(f.hooks, 'utf-8')).mine.Stop[0].command).toBe('keep-me');
    expect((await quiet(() => t3CodeStatus({ settingsPath: f.settingsPath, antigravityMcpConfigPath: f.mcp }))).result).toBe(0);
    const mcp = readFileSync(f.mcp, 'utf-8');
    writeFileSync(f.mcp, '{"mcpServers":{}}');
    expect((await quiet(() => t3CodeStatus({ settingsPath: f.settingsPath, antigravityMcpConfigPath: f.mcp }))).result).toBe(1);
    writeFileSync(f.mcp, mcp);
    const removal = await quiet(() => uninstallT3Code({ settingsPath: f.settingsPath }));
    expect(removal.result).toBe(0);
    expect(removal.output).toContain('npx memindex antigravity-cli uninstall');
    expect(Object.keys(JSON.parse(readFileSync(f.hooks, 'utf-8')))).toEqual(['mine']);
  });

  it.skipIf(process.platform === 'win32')('keeps a hooks file someone linked, and never removes hooks through the link', async () => {
    const f = antigravity();
    const main = join(f.directory, 'main-hooks.json');
    writeFileSync(main, '{}');
    mkdirSync(dirname(f.hooks), { recursive: true });
    symlinkSync(main, f.hooks);
    expect((await quiet(() => install(f))).result).toBe(0);
    expect(lstatSync(f.hooks).isSymbolicLink()).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(main, 'utf-8')))).toEqual(['memindex']);
    const removal = await quiet(() => uninstallT3Code({ settingsPath: f.settingsPath }));
    expect(removal.output).toContain('it is a link to another hooks file');
    expect(Object.keys(JSON.parse(readFileSync(main, 'utf-8')))).toEqual(['memindex']);
  });

  it('skips a provider whose program is missing, and fails when every one is', async () => {
    const missing = { driver: 'claudeAgent', config: { binaryPath: 'memindex-no-such-claude' } };
    const f = antigravity({ antigravity: { driver: 'antigravity' }, claudeAgent: missing });
    const both = await quiet(() => install(f));
    expect(both.result).toBe(0);
    expect(both.output).toContain('T3 Code claudeAgent: skipped, the claude command was not found');
    expect((await quiet(() => t3CodeStatus({ settingsPath: f.settingsPath, antigravityMcpConfigPath: f.mcp }))).result).toBe(0);
    const none = antigravity({ claudeAgent: missing });
    expect((await quiet(() => install(none))).result).toBe(1);
    expect((await quiet(() => t3CodeStatus({ settingsPath: none.settingsPath }))).result).toBe(1);
  });

  it('is repaired by update when its hooks run an old MemIndex copy', async () => {
    const f = antigravity();
    await quiet(() => install(f));
    const current = readFileSync(f.hooks, 'utf-8');
    const old = join(f.directory, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.0.0', 'scripts', 'hook-runner.cjs').replace(/\\/g, '/');
    const target = join(repository, 'plugin', 'scripts', 'hook-runner.cjs');
    writeFileSync(f.hooks, current.replaceAll(target.replace(/\\/g, '/'), old));
    const stale = readFileSync(f.hooks, 'utf-8');
    const repair = (env: NodeJS.ProcessEnv) => migrateInstalledHookCommands({ hookScriptPath: target, home: f.directory, cwd: f.directory, enterpriseDir: null, env });
    expect(repair({ T3CODE_HOME: f.directory })).toEqual([f.hooks]);
    writeFileSync(f.hooks, stale);
    expect(repair({ MEMINDEX_T3CODE_SETTINGS_PATH: f.settingsPath })).toEqual([f.hooks]);
    expect(toolForHookFile(f.hooks)).toBe('t3code');
    expect(JSON.parse(readFileSync(f.hooks, 'utf-8'))).toEqual(JSON.parse(current));
  });

  it('does not stop update when the profiles cannot be listed', async () => {
    const f = antigravity();
    mkdirSync(join(f.directory, 'userdata', 'providers'), { recursive: true });
    writeFileSync(join(f.directory, 'userdata', 'providers', 'antigravity'), 'not a folder');
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(migrateInstalledHookCommands({ hookScriptPath: join(repository, 'plugin', 'scripts', 'hook-runner.cjs'), home: f.directory, cwd: f.directory, enterpriseDir: null, env: { T3CODE_HOME: f.directory } })).toEqual([]);
      expect(String(warn.mock.calls[0]?.[0])).toContain('Antigravity in T3 Code were not checked');
    } finally { warn.mockRestore(); }
  });

  it('uninstall also switches off a Codex hooks plugin left on by itself', () => {
    const { directory, settingsPath } = fixture({});
    const codexHome = join(directory, 'codex-home');
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, 'config.toml'), '[plugins."memindex@memindex-local"]\nenabled = false\n\n[plugins."memindex-hooks@memindex-local"]\nenabled = true\n');
    writeFileSync(settingsPath, JSON.stringify({ providerInstances: { codex: { driver: 'codex', config: { homePath: codexHome } } } }));
    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(uninstallT3Code({ settingsPath })).toBe(0);
      expect(readFileSync(join(codexHome, 'config.toml'), 'utf-8')).toContain('[plugins."memindex-hooks@memindex-local"]\nenabled = false');
    } finally { logSpy.mockRestore(); }
  });

  it('says there is nothing to remove when t3code uninstall runs a second time', () => {
    const { directory, settingsPath } = fixture({});
    const claudeHome = join(directory, 'claude-home');
    mkdirSync(claudeHome, { recursive: true });
    writeFileSync(join(claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: { 'memindex@memindex': true } }));
    writeFileSync(settingsPath, JSON.stringify({ providerInstances: { claude: { driver: 'claudeAgent', config: { homePath: claudeHome } } } }));
    const lines: string[] = [];
    const logSpy = spyOn(console, 'log').mockImplementation((...args) => { lines.push(args.join(' ')); });
    try {
      expect(uninstallT3Code({ settingsPath })).toBe(0);
      expect(lines.join('\n')).toContain('MemIndex disabled in T3 Code provider homes.');
      lines.length = 0;
      expect(uninstallT3Code({ settingsPath })).toBe(0);
      expect(lines.join('\n')).toContain('nothing to remove');
      expect(lines.join('\n')).not.toContain('MemIndex disabled in T3 Code provider homes.');
    } finally {
      logSpy.mockRestore();
    }
  });
});
