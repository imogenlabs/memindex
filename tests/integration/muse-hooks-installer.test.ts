import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { parse } from 'shell-quote';
import { museHookCommand, readWindowsMuseHookCommand } from '../../src/shared/muse-command.js';
import { migrateInstalledHookCommands } from '../../src/npx-cli/install/migrate-hook-commands.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { museConfigDir, museSettingsPath } from '../../src/shared/muse-paths.js';
import { buildMuseHooks, checkMuseHooksStatus, handleMuseCommand, installMuseHooks, uninstallMuseHooks } from '../../src/services/integrations/MuseHooksInstaller.js';

const original = { CLAUDE_PLUGIN_ROOT: process.env.CLAUDE_PLUGIN_ROOT, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, MEMINDEX_DATA_DIR: process.env.MEMINDEX_DATA_DIR };
let scratch: string | undefined;
function setup(config: unknown = { schema_version: 1 }) {
  scratch = mkdtempSync(path.join(tmpdir(), 'muse-install-test-'));
  process.env.XDG_CONFIG_HOME = path.join(scratch, 'config');
  process.env.MEMINDEX_DATA_DIR = path.join(scratch, 'memory');
  // The current folder is never a plugin source; name this checkout's plugin as the installed one.
  process.env.CLAUDE_PLUGIN_ROOT = path.join(import.meta.dir, '../../plugin');
  mkdirSync(museConfigDir(), { recursive: true });
  writeFileSync(museSettingsPath(), JSON.stringify(config));
  return scratch;
}
function read() { return JSON.parse(readFileSync(museSettingsPath(), 'utf8')); }
afterEach(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  if (scratch) removeTree(scratch, tmpdir());
  scratch = undefined;
});

describe('Muse Code installation', () => {
  test('muse install uses XDG_CONFIG_HOME at call time and installs MCP + all lifecycle hooks idempotently', () => {
    setup({ schema_version: 1, model: 'keep-me', hooks: { Notification: [{ hooks: [{ type: 'command', command: 'other' }] }] }, mcp_servers: { other: { transport: 'streamable_http', url: 'https://example.test/mcp' } } });
    expect(museConfigDir()).toBe(path.join(process.env.XDG_CONFIG_HOME!, 'muse'));
    expect(installMuseHooks()).toBe(0);
    const first = read();
    expect(first.model).toBe('keep-me');
    expect(first.hooks.Notification[0].hooks[0].command).toBe('other');
    for (const [event, command] of Object.entries({ SessionStart: 'context', UserPromptSubmit: 'session-init', PostToolBatch: 'observation', Stop: 'summarize', SessionEnd: 'session-end' })) {
      const installed = first.hooks[event][0].hooks[0].command as string;
      if (process.platform === 'win32') expect(readWindowsMuseHookCommand(installed)).toMatchObject({ event: command, dataDir: process.env.MEMINDEX_DATA_DIR });
      else expect(installed).toContain(`hook muse ${command}`);
    }
    expect(first.mcp_servers.other.url).toBe('https://example.test/mcp');
    expect(first.mcp_servers['mcp-search']).toMatchObject({ transport: 'stdio', args: [expect.stringContaining('mcp-server.cjs')], env: { MEMINDEX_DATA_DIR: process.env.MEMINDEX_DATA_DIR } });
    expect(checkMuseHooksStatus()).toBe(0);
    expect(installMuseHooks()).toBe(0);
    expect(read()).toEqual(first);
  });
  test('buildMuseHooks quotes paths and MEMINDEX_DATA_DIR literally without shell expansion', () => {
    setup();
    process.env.MEMINDEX_DATA_DIR = path.join(scratch!, "memory ' $HOME `echo nope`");
    const bun = "/tmp/bun ' $HOME `echo x`";
    const worker = "/tmp/worker ' $HOME `echo x`/worker-service.cjs";
    const hooks = buildMuseHooks(bun, worker, 'linux');
    expect(parse(hooks.SessionStart[0].hooks[0].command)).toEqual(['env', `MEMINDEX_DATA_DIR=${process.env.MEMINDEX_DATA_DIR}`, bun, worker, 'hook', 'muse', 'context']);
  });
  test('Windows commands hold no quotes, because Muse escapes them and cmd.exe then finds no program', () => {
    const plain = { bun: 'C:\\Users\\jo\\.bun\\bin\\bun.exe', script: 'C:\\Users\\jo\\.claude\\plugin\\scripts\\hook-runner.cjs', event: 'context' };
    expect(museHookCommand(plain, 'win32')).toBe(`${plain.bun} ${plain.script} hook muse context`);
    for (const command of [
      plain,
      { ...plain, bun: "C:\\Users\\Jo O'Neil\\.bun\\bin\\bun.exe" },
      { ...plain, bun: 'C:\\Users\\Jo O\u2019Neil\\.bun\\bin\\bun.exe' },
      { ...plain, script: 'C:\\R&D %TEMP%\\hook-runner.cjs' },
      { ...plain, dataDir: 'D:\\my memory' },
    ]) {
      const text = museHookCommand(command, 'win32');
      expect(text).not.toMatch(/["'&%^]/);
      expect(readWindowsMuseHookCommand(text)).toEqual(command);
    }
    expect(readWindowsMuseHookCommand('echo hook muse context')).toBeNull();
    expect(readWindowsMuseHookCommand("'C:\\tools\\other.exe' 'x' run")).toBeNull();
  });
  test('update rewrites the quoted Windows commands older versions wrote, and leaves other hooks alone', () => {
    setup();
    delete process.env.MEMINDEX_DATA_DIR;
    const target = path.join(process.env.CLAUDE_PLUGIN_ROOT!, 'scripts', 'hook-runner.cjs');
    const old = { type: 'command', command: `'C:\\Users\\jo\\.bun\\bin\\bun.exe' 'C:\\old\\scripts\\hook-runner.cjs' hook muse context`, timeout: 120 };
    const foreign = { type: 'command', command: "'C:\\mine.exe' go" };
    writeFileSync(museSettingsPath(), JSON.stringify({ schema_version: 1, hooks: { SessionStart: [{ hooks: [old, foreign] }] } }));
    writeFileSync(path.join(museConfigDir(), '.memindex-install.json'), JSON.stringify({ schema_version: 1, hooks: { SessionStart: [old] }, mcp: [] }));
    const run = () => migrateInstalledHookCommands({ hookScriptPath: target, home: scratch!, env: process.env, cwd: scratch!, enterpriseDir: null, platform: 'win32' });
    expect(run()).toContain(museSettingsPath());
    const hooks = read().hooks.SessionStart[0].hooks;
    expect(hooks[0].command).not.toMatch(/["']/);
    expect(readWindowsMuseHookCommand(hooks[0].command)).toMatchObject({ script: path.resolve(target), event: 'context' });
    expect(hooks[1]).toEqual(foreign);
    expect(run()).toEqual([]);
  });
  test('muse status requires MCP as well as every hook; muse uninstall preserves unrelated config', async () => {
    setup({ schema_version: 1, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'foreign memindex command' }] }] } });
    expect(await handleMuseCommand('install', [])).toBe(0);
    expect(await handleMuseCommand('status', [])).toBe(0);
    const config = read(); delete config.mcp_servers['mcp-search']; writeFileSync(museSettingsPath(), JSON.stringify(config));
    expect(checkMuseHooksStatus()).toBe(1);
    expect(installMuseHooks()).toBe(0);
    expect(await handleMuseCommand('uninstall', [])).toBe(0);
    expect(read().hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'foreign memindex command' }] }]);
    expect(checkMuseHooksStatus()).toBe(1);
    expect(await handleMuseCommand('unsupported', [])).toBe(1);
  });
  test('uninstall retains foreign replacements at mcp-search and hook commands containing our name', () => {
    setup({ schema_version: 1, hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hook muse context' }] }] }, mcp_servers: { 'mcp-search': { transport: 'stdio', command: 'other', args: ['/tmp/memindex/mcp-server.cjs'] } } });
    const before = read();
    expect(uninstallMuseHooks()).toBe(0);
    expect(read()).toEqual(before);
  });
  test.each([
    [], null, { schema_version: 2 }, { schema_version: 1, hooks: [] }, { schema_version: 1, hooks: { Stop: {} } },
    { schema_version: 1, hooks: { Stop: [{ hooks: 'bad' }] } }, { schema_version: 1, mcp_servers: [] },
    { schema_version: 1, mcp_servers: { 'mcp-search': { command: 'foreign' } } },
  ].map(config => [config]))('install refuses malformed shape or foreign mcp-search before changing bytes: %j', (config) => {
    setup(config); const before = readFileSync(museSettingsPath(), 'utf8');
    expect(installMuseHooks()).toBe(1); expect(readFileSync(museSettingsPath(), 'utf8')).toBe(before);
  });
  test('muse install ownership receipt updates old runtime and MEMINDEX_DATA_DIR; uninstall works after overrides change', () => {
    setup();
    for (const version of ['old-plugin', 'new-plugin']) {
      const scripts = path.join(scratch!, version, 'scripts'); mkdirSync(scripts, { recursive: true });
      for (const file of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) writeFileSync(path.join(scripts, file), '');
    }
    process.env.CLAUDE_PLUGIN_ROOT = path.join(scratch!, 'old-plugin');
    expect(installMuseHooks()).toBe(0);
    const first = read();
    process.env.CLAUDE_PLUGIN_ROOT = path.join(scratch!, 'new-plugin');
    process.env.MEMINDEX_DATA_DIR = path.join(scratch!, 'different-memory');
    expect(installMuseHooks()).toBe(0);
    const second = read();
    expect(second.hooks.SessionStart).toHaveLength(1);
    expect(second.mcp_servers['mcp-search'].args[0]).toContain('new-plugin');
    expect(second.hooks.SessionStart[0].hooks[0].command).not.toBe(first.hooks.SessionStart[0].hooks[0].command);
    expect(second.mcp_servers['mcp-search'].env.MEMINDEX_DATA_DIR).toBe(process.env.MEMINDEX_DATA_DIR);
    process.env.MEMINDEX_DATA_DIR = path.join(scratch!, 'another-memory');
    expect(uninstallMuseHooks()).toBe(0);
    expect(read()).toEqual({ schema_version: 1 });
  });
  test('muse status and install require unconditional hook groups and uninstall preserves conditional lookalikes', () => {
    setup(); expect(installMuseHooks()).toBe(0);
    const config = read();
    config.hooks.SessionStart[0].matcher = 'foreign-only';
    writeFileSync(museSettingsPath(), JSON.stringify(config));
    unlinkSync(path.join(museConfigDir(), '.memindex-install.json'));
    expect(checkMuseHooksStatus()).toBe(1);
    expect(installMuseHooks()).toBe(0);
    expect(read().hooks.SessionStart).toHaveLength(2);
    expect(read().hooks.SessionStart[1].matcher).toBeUndefined();
    expect(uninstallMuseHooks()).toBe(0);
    expect(read().hooks.SessionStart).toEqual(config.hooks.SessionStart);
  });
  test('malformed Muse ownership receipt refuses install and uninstall before changing settings', () => {
    setup();
    expect(installMuseHooks()).toBe(0);
    const before = readFileSync(museSettingsPath(), 'utf8');
    writeFileSync(path.join(museConfigDir(), '.memindex-install.json'), '{bad');
    expect(installMuseHooks()).toBe(1); expect(uninstallMuseHooks()).toBe(1);
    expect(readFileSync(museSettingsPath(), 'utf8')).toBe(before);
  });
  test('corrupt JSON is preserved by install and uninstall', () => {
    setup(); writeFileSync(museSettingsPath(), '{bad');
    expect(installMuseHooks()).toBe(1); expect(uninstallMuseHooks()).toBe(1);
    expect(readFileSync(museSettingsPath(), 'utf8')).toBe('{bad');
  });
  test('new settings have required schema_version and missing uninstall is a no-op', () => {
    setup(); const configHome = path.join(scratch!, 'fresh'); process.env.XDG_CONFIG_HOME = configHome;
    expect(uninstallMuseHooks()).toBe(0); expect(existsSync(museSettingsPath())).toBe(false);
    expect(installMuseHooks()).toBe(0); expect(read().schema_version).toBe(1);
  });
});
