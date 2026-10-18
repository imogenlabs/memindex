import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createCliFixture } from './data-cli-fixture.js';

// Execute src/npx-cli/index.ts in its distributed package layout.

let fixture: ReturnType<typeof createCliFixture>;

beforeEach(() => { fixture = createCliFixture(); });
afterEach(() => { fixture.dispose(); });

function write(file: string, content: string | object): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

function read(file: string): string { return readFileSync(file, 'utf8'); }
function json(file: string): any { return JSON.parse(read(file)); }

// The installer only records these paths; it must never launch a worker.
function pluginFixture(): Record<string, string> {
  const root = join(fixture.root, 'installed-plugin');
  write(join(root, 'scripts', 'worker-service.cjs'), 'throw new Error("installer launched worker");');
  write(join(root, 'scripts', 'mcp-server.cjs'), 'throw new Error("installer launched MCP server");');
  return { CLAUDE_PLUGIN_ROOT: root, PLUGIN_ROOT: root };
}

describe('CLI kimi user configuration', () => {
  it('installs idempotently, reports status without writes, and removes only its hooks and MCP server', async () => {
    const home = join(fixture.home, '.kimi-code');
    const config = join(home, 'config.toml');
    const mcp = join(home, 'mcp.json');
    const original = 'model = "custom-model"\n\n[[hooks]]\nevent = "Stop"\ncommand = "my-hook"\n';
    const customServer = { command: 'custom-mcp', args: ['user-argument'] };
    write(config, original);
    write(mcp, { customSetting: 42, mcpServers: { custom: customServer } });
    const env = { ...pluginFixture(), KIMI_CODE_HOME: home };

    expect((await fixture.run(['kimi', 'install'], env)).code).toBe(0);
    const installed = read(config);
    const installedMcp = read(mcp);
    expect(installed).toContain(original);
    expect(installed).toContain('hook kimi observation');
    expect(json(mcp).mcpServers.custom).toEqual(customServer);
    expect(json(mcp).customSetting).toBe(42);
    expect(json(mcp).mcpServers['mcp-search'].args[0]).toBe(join(env.PLUGIN_ROOT, 'scripts', 'mcp-server.cjs'));
    const backups = readdirSync(home).filter(name => name.startsWith('config.toml.bak-'));
    expect(backups).toHaveLength(1);
    expect(read(join(home, backups[0]))).toBe(original);

    expect((await fixture.run(['kimi', 'install'], env)).code).toBe(0);
    expect(read(config)).toBe(installed);
    expect(read(mcp)).toBe(installedMcp);
    const status = await fixture.run(['kimi', 'status'], env);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain('installed');
    expect(read(config)).toBe(installed);
    expect(read(mcp)).toBe(installedMcp);

    expect((await fixture.run(['kimi', 'uninstall'], env)).code).toBe(0);
    expect(read(config)).toBe(original);
    expect(json(mcp)).toEqual({ customSetting: 42, mcpServers: { custom: customServer } });
    const removed = read(mcp);
    expect((await fixture.run(['kimi', 'uninstall'], env)).code).toBe(0);
    expect(read(config)).toBe(original);
    expect(read(mcp)).toBe(removed);
    expect(read(join(home, backups[0]))).toBe(original);
  });

  it('does nothing with absent configs and preserves a user-owned mcp-search entry', async () => {
    const home = join(fixture.home, '.kimi-code');
    const env = { KIMI_CODE_HOME: home };
    expect((await fixture.run(['kimi', 'uninstall'], env)).code).toBe(0);
    expect((await fixture.run(['kimi', 'status'], env)).code).toBe(1);
    expect(existsSync(home)).toBe(false);
    const mcp = join(home, 'mcp.json');
    const original = '{"mcpServers":{"mcp-search":{"command":"my-search","args":["custom.js"]}}}\n';
    write(mcp, original);
    expect((await fixture.run(['kimi', 'uninstall'], env)).code).toBe(0);
    expect(read(mcp)).toBe(original);
  });

  it('refuses corrupt MCP JSON without deleting it or the existing hook file', async () => {
    const home = join(fixture.home, '.kimi-code');
    const mcp = join(home, 'mcp.json');
    const config = join(home, 'config.toml');
    write(mcp, '{ broken MCP');
    write(config, 'model = "keep-me"\n');
    const result = await fixture.run(['kimi', 'uninstall'], { KIMI_CODE_HOME: home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Failed to remove');
    expect(read(mcp)).toBe('{ broken MCP');
    expect(read(config)).toBe('model = "keep-me"\n');
  });

  it('fails install when plugin assets are absent without changing existing data', async () => {
    const home = join(fixture.home, '.kimi-code');
    const config = join(home, 'config.toml');
    write(config, 'model = "keep-me"\n');
    const result = await fixture.run(['kimi', 'install'], { KIMI_CODE_HOME: home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Could not find');
    expect(read(config)).toBe('model = "keep-me"\n');
    expect(existsSync(join(home, 'mcp.json'))).toBe(false);
  });
});

describe('CLI antigravity-cli user configuration', () => {
  it('installs, reads status, and uninstalls while preserving unrelated hooks, MCP servers and prose', async () => {
    const home = join(fixture.home, '.gemini');
    const hooks = join(home, 'config', 'hooks.json');
    const mcpFiles = ['config', 'antigravity'].map(dir => join(home, dir, 'mcp_config.json'));
    const geminiMd = join(home, 'GEMINI.md');
    const rules = join(fixture.home, '.agents', 'rules', 'memindex-context.md');
    const settings = join(home, 'settings.json');
    const customHook = { Stop: [{ type: 'command', command: 'my-own-hook' }] };
    write(hooks, { custom: customHook });
    write(settings, '{"theme":"my-theme"}\n');
    write(geminiMd, 'My instructions.\n');
    write(rules, 'My shared rules.\n');
    for (const mcp of mcpFiles) write(mcp, { theme: 'retained', mcpServers: { custom: { command: 'my-mcp' } } });
    const env = pluginFixture();

    expect((await fixture.run(['antigravity-cli', 'install'], env)).code).toBe(0);
    expect(json(hooks).custom).toEqual(customHook);
    expect(json(hooks).memindex).toBeDefined();
    expect(read(geminiMd)).toContain('My instructions.');
    expect(read(rules)).toContain('My shared rules.');
    for (const mcp of mcpFiles) {
      expect(json(mcp).mcpServers.custom).toEqual({ command: 'my-mcp' });
      expect(json(mcp).mcpServers.memindex.args[0]).toBe(join(env.PLUGIN_ROOT, 'scripts', 'mcp-server.cjs'));
    }
    const beforeStatus = [hooks, ...mcpFiles, geminiMd, rules, settings].map(read);
    expect((await fixture.run(['antigravity-cli', 'status'], env)).code).toBe(0);
    expect([hooks, ...mcpFiles, geminiMd, rules, settings].map(read)).toEqual(beforeStatus);
    expect((await fixture.run(['antigravity-cli', 'install'], env)).code).toBe(0);
    expect([hooks, ...mcpFiles, geminiMd, rules, settings].map(read)).toEqual(beforeStatus);

    expect((await fixture.run(['antigravity-cli', 'uninstall'], env)).code).toBe(0);
    expect(json(hooks)).toEqual({ custom: customHook });
    for (const mcp of mcpFiles) expect(json(mcp)).toEqual({ theme: 'retained', mcpServers: { custom: { command: 'my-mcp' } } });
    expect(read(settings)).toBe('{"theme":"my-theme"}\n');
    expect(read(geminiMd).trim()).toBe('My instructions.');
    expect(read(rules).trim()).toBe('My shared rules.');
  });

  it('status and uninstall do not create absent user configs', async () => {
    expect((await fixture.run(['antigravity-cli', 'status'])).code).toBe(0);
    expect((await fixture.run(['antigravity-cli', 'uninstall'])).code).toBe(0);
    expect(existsSync(join(fixture.home, '.gemini'))).toBe(false);
    expect(existsSync(join(fixture.home, '.agents'))).toBe(false);
  });

  it('refuses to overwrite corrupt hooks on install and corrupt settings on uninstall', async () => {
    const hooks = join(fixture.home, '.gemini', 'config', 'hooks.json');
    const settings = join(fixture.home, '.gemini', 'settings.json');
    write(hooks, '{ invalid hooks');
    const install = await fixture.run(['antigravity-cli', 'install'], pluginFixture());
    expect(install.code).toBe(1);
    expect(install.stderr).toContain('refusing to overwrite user hooks');
    expect(read(hooks)).toBe('{ invalid hooks');
    write(settings, '{ invalid settings');
    const uninstall = await fixture.run(['antigravity-cli', 'uninstall']);
    expect(uninstall.code).toBe(1);
    expect(uninstall.stderr).toContain('refusing to overwrite user settings');
    expect(read(hooks)).toBe('{ invalid hooks');
    expect(read(settings)).toBe('{ invalid settings');
  });
});

describe('CLI t3 provider user data', () => {
  it('disables both provider plugins while preserving provider source settings and unrelated data', async () => {
    const settings = join(fixture.root, 't3', 'settings.json');
    const codex = join(fixture.root, 'provider-codex', 'config.toml');
    const claude = join(fixture.root, 'provider-claude', 'settings.json');
    write(settings, { providerInstances: {
      codex: { driver: 'codex', config: { homePath: dirname(codex) } },
      claude: { driver: 'claudeAgent', config: { homePath: dirname(claude) } },
    }, theme: 'keep' });
    write(codex, 'model = "keep-model"\n[features]\nhooks = true\n[plugins."memindex@memindex-local"]\nenabled = true\n[plugins."my-plugin"]\nenabled = true\n');
    write(claude, { enabledPlugins: { 'memindex@memindex': true, 'my-plugin': true }, theme: 'keep' });
    const source = read(settings);
    expect((await fixture.run(['t3', 'uninstall', '--settings', settings])).code).toBe(0);
    expect(read(settings)).toBe(source);
    expect(read(codex)).toContain('[plugins."memindex@memindex-local"]\nenabled = false');
    expect(read(codex)).toContain('[plugins."my-plugin"]\nenabled = true');
    expect(read(codex)).toContain('model = "keep-model"');
    expect(read(codex)).toContain('[features]\nhooks = true');
    expect(json(claude)).toEqual({ enabledPlugins: { 'memindex@memindex': false, 'my-plugin': true }, theme: 'keep' });
    const removed = [read(codex), read(claude)];
    expect((await fixture.run(['t3-code', 'uninstall', '--settings', settings])).code).toBe(0);
    expect([read(codex), read(claude)]).toEqual(removed);
    const status = await fixture.run(['t3code', 'status', '--settings', settings]);
    expect(status.code).toBe(1);
    expect(status.stdout).toContain('not installed or missing assets');
    expect([read(codex), read(claude)]).toEqual(removed);
    expect(read(settings)).toBe(source);
  });

  it('uninstall is a no-op when settings are missing, while status reports the missing file', async () => {
    const settings = join(fixture.root, 'absent', 'settings.json');
    expect((await fixture.run(['t3', 'uninstall', '--settings', settings])).code).toBe(0);
    expect((await fixture.run(['t3', 'status', '--settings', settings])).code).toBe(1);
    expect(existsSync(dirname(settings))).toBe(false);
  });

  it('rejects corrupt settings without changing the source or provider files', async () => {
    const settings = join(fixture.root, 't3', 'settings.json');
    const provider = join(fixture.home, '.claude', 'settings.json');
    write(settings, '{ malformed t3 settings');
    write(provider, '{"enabledPlugins":{"memindex@memindex":true}}\n');
    for (const action of ['status', 'uninstall']) {
      const result = await fixture.run(['t3', action, '--settings', settings]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('failed');
      expect(read(settings)).toBe('{ malformed t3 settings');
      expect(read(provider)).toBe('{"enabledPlugins":{"memindex@memindex":true}}\n');
    }
  });
});

describe('CLI telemetry consent data', () => {
  it('status does not create consent, and disable preserves its install ID and unrelated memory bytes', async () => {
    const config = join(fixture.data, 'telemetry.json');
    const memory = join(fixture.data, 'memindex.db');
    write(memory, 'user memory sentinel');
    const status = await fixture.run(['telemetry', 'status']);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain('DISABLED');
    expect(existsSync(config)).toBe(false);
    write(config, { enabled: true, installId: 'existing-install-id', decidedAt: '2026-01-01T00:00:00.000Z' });
    expect((await fixture.run(['telemetry', 'disable'])).code).toBe(0);
    expect(json(config).enabled).toBe(false);
    expect(json(config).installId).toBe('existing-install-id');
    expect(Number.isNaN(Date.parse(json(config).decidedAt))).toBe(false);
    expect((await fixture.run(['telemetry', 'disable'])).code).toBe(0);
    expect(json(config).enabled).toBe(false);
    expect(json(config).installId).toBe('existing-install-id');
    expect(read(memory)).toBe('user memory sentinel');
  });

  it('refuses noninteractive enable and unknown actions without writing consent', async () => {
    const config = join(fixture.data, 'telemetry.json');
    const original = '{"enabled":false,"installId":"keep-id","decidedAt":""}\n';
    write(config, original);
    const enable = await fixture.run(['telemetry', 'enable']);
    expect(enable.code).toBe(1);
    expect(enable.stderr).toContain('requires an interactive terminal');
    expect(read(config)).toBe(original);
    expect((await fixture.run(['telemetry', 'unknown'])).code).toBe(1);
    expect(read(config)).toBe(original);
  });

  it('reads corrupt consent as disabled without replacing the corrupt source', async () => {
    const config = join(fixture.data, 'telemetry.json');
    write(config, '{ malformed telemetry');
    const status = await fixture.run(['telemetry']);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain('DISABLED');
    expect(read(config)).toBe('{ malformed telemetry');
  });
});
