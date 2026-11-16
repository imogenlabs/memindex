import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let root: string;
const keys = ['GROK_HOME', 'MEMINDEX_DATA_DIR', 'CLAUDE_PLUGIN_ROOT'];
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'grok-install-'));
  process.env.GROK_HOME = join(root, 'grok');
  process.env.MEMINDEX_DATA_DIR = join(root, 'data');
  process.env.CLAUDE_PLUGIN_ROOT = join(root, 'plugin');
  mkdirSync(join(root, 'plugin', 'scripts'), { recursive: true });
  for (const name of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) {
    writeFileSync(join(root, 'plugin', 'scripts', name), 'throw new Error("Do not execute fixture assets");');
  }
  mkdirSync(process.env.GROK_HOME, { recursive: true });
});
afterEach(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

const installer = () => import('../../src/services/integrations/GrokHooksInstaller.js');
const configPath = () => join(process.env.GROK_HOME!, 'config.toml');
const hooksPath = () => join(process.env.GROK_HOME!, 'hooks', 'memindex.json');

describe('GrokHooksInstaller', () => {
  test('install, status and uninstall preserve other config byte-for-byte in GROK_HOME', async () => {
    const { installGrokHooks, checkGrokHooksStatus, uninstallGrokHooks } = await installer();
    const user = '# keep this comment\n[models]\ndefault = "custom"\n\n[mcp_servers.other]\ncommand = "other"\n';
    writeFileSync(configPath(), user);
    mkdirSync(join(process.env.GROK_HOME!, 'hooks'));
    const foreign = join(process.env.GROK_HOME!, 'hooks', 'other.json');
    writeFileSync(foreign, '{"hooks":{}}\n');
    expect(checkGrokHooksStatus()).toBe(1);
    expect(installGrokHooks()).toBe(0);
    expect(checkGrokHooksStatus()).toBe(0);
    const once = readFileSync(configPath(), 'utf8');
    const parsed = Bun.TOML.parse(once) as any;
    expect(parsed.models.default).toBe('custom');
    expect(parsed.mcp_servers.other.command).toBe('other');
    expect(parsed.mcp_servers['mcp-search']).toMatchObject({ enabled: true,
      args: [join(root, 'plugin', 'scripts', 'mcp-server.cjs'), '--grok'] });
    expect(installGrokHooks()).toBe(0);
    expect(readFileSync(configPath(), 'utf8')).toBe(once);
    expect(uninstallGrokHooks()).toBe(0);
    expect(uninstallGrokHooks()).toBe(0);
    expect(checkGrokHooksStatus()).toBe(1);
    expect(readFileSync(configPath(), 'utf8')).toBe(user);
    expect(existsSync(hooksPath())).toBe(false);
    expect(readFileSync(foreign, 'utf8')).toBe('{"hooks":{}}\n');
  });

  test('uses native Claude-shaped groups, no lifecycle matchers, one recording hook per result', async () => {
    const { buildGrokHooksConfig } = await installer();
    const { hooks } = buildGrokHooksConfig('/runtime with spaces/bun', '/plugin/worker-service.cjs');
    expect(Object.keys(hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'PreCompact', 'SessionEnd']);
    expect(hooks.PreToolUse).toBeUndefined();
    for (const [event, groups] of Object.entries(hooks)) {
      expect(groups).toHaveLength(1);
      expect(groups[0].matcher).toBeUndefined();
      expect(groups[0].hooks).toHaveLength(1);
      expect(groups[0].hooks[0].timeout).toBe(120);
      expect(groups[0].hooks[0].command).toContain('hook grok ');
      if (event === 'PostToolUse') expect(groups[0].hooks[0].command).toContain(' observation');
    }
  });

  test('refuses unowned mcp-search entries and unowned hook files before changing either file', async () => {
    const { installGrokHooks, uninstallGrokHooks } = await installer();
    for (const user of [
      '[mcp_servers.mcp-search]\ncommand="foreign"\n',
      '[ "mcp_servers" . "mcp-search" ] # owned by someone else\ncommand="foreign"\n',
      '[mcp_servers]\n"mcp-search" = {command="foreign"}\n',
      'mcp_servers = { "mcp-search" = {command="foreign"} }\n',
    ]) {
      writeFileSync(configPath(), user);
      expect(installGrokHooks()).toBe(1);
      expect(readFileSync(configPath(), 'utf8')).toBe(user);
      expect(existsSync(hooksPath())).toBe(false);
      expect(uninstallGrokHooks()).toBe(0);
      expect(readFileSync(configPath(), 'utf8')).toBe(user);
    }
    writeFileSync(configPath(), '# untouched\n');
    mkdirSync(join(process.env.GROK_HOME!, 'hooks'), { recursive: true });
    writeFileSync(hooksPath(), '{"hooks":{"Stop":[]}}\n');
    expect(installGrokHooks()).toBe(1);
    expect(uninstallGrokHooks()).toBe(0);
    expect(readFileSync(hooksPath(), 'utf8')).toBe('{"hooks":{"Stop":[]}}\n');
    expect(readFileSync(configPath(), 'utf8')).toBe('# untouched\n');
  });

  test('does not reinterpret marker-looking text inside a TOML multiline string', async () => {
    const { installGrokHooks, uninstallGrokHooks, GROK_MCP_BEGIN, GROK_MCP_END } = await installer();
    const user = `notes = '''\n${GROK_MCP_BEGIN}\n[mcp_servers.mcp-search]\n${GROK_MCP_END}\n'''\n`;
    writeFileSync(configPath(), user);
    expect(installGrokHooks()).toBe(0);
    expect((Bun.TOML.parse(readFileSync(configPath(), 'utf8')) as any).notes).toContain('[mcp_servers.mcp-search]');
    expect(uninstallGrokHooks()).toBe(0);
    expect(readFileSync(configPath(), 'utf8')).toBe(user);
  });

  test('refuses damaged managed blocks and preserves later user tables on uninstall', async () => {
    const { installGrokHooks, uninstallGrokHooks, GROK_MCP_BEGIN } = await installer();
    writeFileSync(configPath(), `${GROK_MCP_BEGIN}\n[mcp_servers.mcp-search]\ncommand="x"\n`);
    const before = readFileSync(configPath(), 'utf8');
    expect(installGrokHooks()).toBe(1);
    expect(uninstallGrokHooks()).toBe(1);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
  });

  test.each([
      '"mcp_servers" = {other = {command="foreign"}} # keep\n',
      "'mcp_servers' = {other = {command='foreign'}} # keep\n",
      '[mcp_servers."mcp-\\u0073earch"] # keep\ncommand="foreign"\n',
      '["mcp_\\u0073ervers".other]\ncommand="foreign"\n\n[mcp_servers."mcp-\\U00000073earch"]\ncommand="second"\n',
    ])('refuses quoted or escaped MCP key without altering user bytes: %s', async (user) => {
      const { installGrokHooks } = await installer();
      writeFileSync(configPath(), user);
      expect(installGrokHooks()).toBe(1);
      expect(readFileSync(configPath(), 'utf8')).toBe(user);
      expect(existsSync(hooksPath())).toBe(false);
  });

  test.each(['[mcp_servers.other]\ncommand="foreign"\n', 'user_setting = "keep this"\n'])(
    'refuses foreign content inside managed markers during install and uninstall: %s', async (extra) => {
    const { installGrokHooks, uninstallGrokHooks, GROK_MCP_BEGIN, GROK_MCP_END } = await installer();
      const user = `${GROK_MCP_BEGIN}\n[mcp_servers.mcp-search]\ncommand="owned"\n${extra}${GROK_MCP_END}\n`;
      writeFileSync(configPath(), user);
      expect(installGrokHooks()).toBe(1);
      expect(uninstallGrokHooks()).toBe(1);
      expect(readFileSync(configPath(), 'utf8')).toBe(user);
  });

  test('leaves original config untouched when staging the hooks write fails', async () => {
    const { installGrokHooks } = await installer();
    const user = '# original config\nmodel="keep"\n';
    writeFileSync(configPath(), user);
    const actualWrite = fs.writeFileSync;
    const write = spyOn(fs, 'writeFileSync').mockImplementation(((file: any, ...args: any[]) => {
      if (String(file).startsWith(hooksPath())) throw new Error('injected hooks write failure');
      return (actualWrite as any)(file, ...args);
    }) as typeof fs.writeFileSync);
    try {
      expect(installGrokHooks()).toBe(1);
      expect(readFileSync(configPath(), 'utf8')).toBe(user);
      expect(existsSync(hooksPath())).toBe(false);
    } finally { write.mockRestore(); }
  });

  test.each([false, true])('restores original file state when committing hooks fails (preexisting=%s)', async (preexisting) => {
    const { installGrokHooks } = await installer();
    if (preexisting) expect(installGrokHooks()).toBe(0);
    const configBefore = preexisting ? readFileSync(configPath()) : undefined;
    const hooksBefore = preexisting ? readFileSync(hooksPath()) : undefined;
    const replacementPlugin = join(root, 'replacement-plugin');
    mkdirSync(join(replacementPlugin, 'scripts'), { recursive: true });
    for (const name of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) writeFileSync(join(replacementPlugin, 'scripts', name), 'throw new Error("Do not execute fixture assets");');
    process.env.CLAUDE_PLUGIN_ROOT = replacementPlugin;
    const actualRename = fs.renameSync;
    const rename = spyOn(fs, 'renameSync').mockImplementation(((from: any, to: any) => {
      if (String(to) === hooksPath()) throw new Error('injected hooks commit failure');
      return actualRename(from, to);
    }) as typeof fs.renameSync);
    try {
      expect(installGrokHooks()).toBe(1);
      expect(existsSync(configPath())).toBe(preexisting);
      expect(existsSync(hooksPath())).toBe(preexisting);
      if (preexisting) {
        expect(readFileSync(configPath())).toEqual(configBefore);
        expect(readFileSync(hooksPath())).toEqual(hooksBefore);
      }
    } finally { rename.mockRestore(); }
  });

  test.each(['# no final newline', '# CRLF\r\nmodel="keep"\r\n', ''])(
    'preserves prefix bytes and later user tables through reinstall and uninstall: %s', async (prefix) => {
      const { installGrokHooks, uninstallGrokHooks } = await installer();
      writeFileSync(configPath(), prefix);
      expect(installGrokHooks()).toBe(0);
      const suffix = '# later user configuration\r\n[mcp_servers.other]\r\ncommand="keep"\r\n';
      writeFileSync(configPath(), readFileSync(configPath(), 'utf8') + suffix);
      expect(installGrokHooks()).toBe(0);
      expect(readFileSync(configPath(), 'utf8').endsWith(suffix)).toBe(true);
      expect(uninstallGrokHooks()).toBe(0);
      expect(readFileSync(configPath(), 'utf8')).toBe(prefix + (prefix && !prefix.endsWith('\n') ? '\n' : '') + suffix);
    });

  test('preserves config and owned hook symlinks through install, reinstall and uninstall', async () => {
    const { installGrokHooks, uninstallGrokHooks, buildGrokHooksConfig } = await installer();
    const configTarget = join(root, 'dotfile-config.toml');
    const hooksTarget = join(root, 'dotfile-hooks.json');
    const originalConfig = '# managed dotfiles\nmodel="keep"\n';
    writeFileSync(configTarget, originalConfig);
    writeFileSync(hooksTarget, JSON.stringify(buildGrokHooksConfig('/old/bun', '/old/worker')));
    mkdirSync(join(process.env.GROK_HOME!, 'hooks'));
    fs.symlinkSync(configTarget, configPath());
    fs.symlinkSync(hooksTarget, hooksPath());
    expect(installGrokHooks()).toBe(0);
    expect(fs.lstatSync(configPath()).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(hooksPath()).isSymbolicLink()).toBe(true);
    expect(readFileSync(configTarget, 'utf8')).toContain('[mcp_servers.mcp-search]');
    expect(readFileSync(hooksTarget, 'utf8')).toContain('hook grok');
    expect(installGrokHooks()).toBe(0);
    expect(fs.readlinkSync(configPath())).toBe(configTarget);
    expect(fs.readlinkSync(hooksPath())).toBe(hooksTarget);
    expect(uninstallGrokHooks()).toBe(0);
    expect(fs.readlinkSync(configPath())).toBe(configTarget);
    expect(readFileSync(configTarget, 'utf8')).toBe(originalConfig);
    expect(existsSync(hooksPath())).toBe(false);
    expect(existsSync(hooksTarget)).toBe(true);
  });

  test('rolls back target bytes without replacing config or hook symlinks on failed install', async () => {
    const { installGrokHooks, buildGrokHooksConfig } = await installer();
    const configTarget = join(root, 'dotfile-config.toml');
    const hooksTarget = join(root, 'dotfile-hooks.json');
    const configBefore = '# preserve linked target\n';
    const hooksBefore = JSON.stringify(buildGrokHooksConfig('/old/bun', '/old/worker'));
    writeFileSync(configTarget, configBefore);
    writeFileSync(hooksTarget, hooksBefore);
    mkdirSync(join(process.env.GROK_HOME!, 'hooks'));
    fs.symlinkSync(configTarget, configPath());
    fs.symlinkSync(hooksTarget, hooksPath());
    const actualRename = fs.renameSync;
    const rename = spyOn(fs, 'renameSync').mockImplementation(((from: any, to: any) => {
      if ([fs.realpathSync(hooksTarget), hooksPath()].includes(String(to))) throw new Error('injected linked hooks commit failure');
      return actualRename(from, to);
    }) as typeof fs.renameSync);
    try {
      expect(installGrokHooks()).toBe(1);
      expect(fs.lstatSync(configPath()).isSymbolicLink()).toBe(true);
      expect(fs.lstatSync(hooksPath()).isSymbolicLink()).toBe(true);
      expect(readFileSync(configTarget, 'utf8')).toBe(configBefore);
      expect(readFileSync(hooksTarget, 'utf8')).toBe(hooksBefore);
    } finally { rename.mockRestore(); }
  });
});
