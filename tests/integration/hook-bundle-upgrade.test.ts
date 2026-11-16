import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { getBunAbsolutePath } from '../../src/services/integrations/install-paths.js';
import { buildKimiHooksBlock, installKimiHooks, upsertManagedBlock } from '../../src/services/integrations/KimiHooksInstaller.js';
import { buildCopilotHooks, installCopilotCliHooks } from '../../src/services/integrations/CopilotCliHooksInstaller.js';
import { buildGrokHooksConfig, installGrokHooks } from '../../src/services/integrations/GrokHooksInstaller.js';
import { buildMuseHooks, installMuseHooks } from '../../src/services/integrations/MuseHooksInstaller.js';
import { buildAntigravityHooksConfig, mergeHooksIntoConfig } from '../../src/services/integrations/AntigravityCliHooksInstaller.js';
import { mergeWindsurfHooks } from '../../src/services/integrations/WindsurfHooksInstaller.js';

const keys = ['CLAUDE_PLUGIN_ROOT', 'MEMINDEX_DATA_DIR', 'KIMI_CODE_HOME', 'COPILOT_HOME', 'GROK_HOME', 'XDG_CONFIG_HOME'];
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
let root: string;
let worker: string;
let hook: string;
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hook-bundle-upgrade-'));
  process.env.CLAUDE_PLUGIN_ROOT = join(root, 'plugin');
  process.env.MEMINDEX_DATA_DIR = join(root, 'data');
  process.env.KIMI_CODE_HOME = join(root, 'kimi');
  process.env.COPILOT_HOME = join(root, 'copilot');
  process.env.GROK_HOME = join(root, 'grok');
  process.env.XDG_CONFIG_HOME = join(root, 'config');
  const scripts = join(root, 'plugin', 'scripts');
  mkdirSync(scripts, { recursive: true });
  for (const file of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) {
    writeFileSync(join(scripts, file), 'throw new Error("Fixture commands must never execute");');
  }
  worker = join(scripts, 'worker-service.cjs');
  hook = join(scripts, 'hook-runner.cjs');
});
afterEach(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key];
  }
  removeTree(root, tmpdir());
});

describe('full-worker hook command upgrades', () => {
  test('Kimi replaces the old block once and retains the worker start command', () => {
    const file = join(process.env.KIMI_CODE_HOME!, 'config.toml');
    mkdirSync(process.env.KIMI_CODE_HOME!, { recursive: true });
    writeFileSync(file, upsertManagedBlock('default_model = "keep"\n', buildKimiHooksBlock(getBunAbsolutePath(), worker)));
    expect(installKimiHooks()).toBe(0);
    const once = readFileSync(file, 'utf8');
    const config = Bun.TOML.parse(once) as { hooks: Array<{ command: string }> };
    expect(config.hooks).toHaveLength(7);
    expect(config.hooks[0].command).toContain(`"${worker}" start`);
    for (const entry of config.hooks.slice(1)) {
      expect(entry.command).toContain(`"${hook}" hook kimi `);
      expect(entry.command).not.toContain(worker);
    }
    expect(installKimiHooks()).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(once);
  });

  test('Copilot replaces the owned file without retaining old entries', () => {
    const file = join(process.env.COPILOT_HOME!, 'hooks', 'memindex.json');
    mkdirSync(join(process.env.COPILOT_HOME!, 'hooks'), { recursive: true });
    writeFileSync(file, JSON.stringify(buildCopilotHooks(getBunAbsolutePath(), worker)));
    expect(installCopilotCliHooks()).toBe(0);
    const once = read(file);
    expect(JSON.stringify(once)).not.toContain('worker-service.cjs');
    expect(JSON.stringify(once)).toContain('hook-runner.cjs');
    for (const entries of Object.values(once.hooks)) expect(entries).toHaveLength(1);
    expect(installCopilotCliHooks()).toBe(0);
    expect(read(file)).toEqual(once);
  });

  test('Grok replaces its owned hooks file without retaining old entries', () => {
    const file = join(process.env.GROK_HOME!, 'hooks', 'memindex.json');
    mkdirSync(join(process.env.GROK_HOME!, 'hooks'), { recursive: true });
    writeFileSync(file, JSON.stringify(buildGrokHooksConfig(getBunAbsolutePath(), worker)));
    expect(installGrokHooks()).toBe(0);
    const once = read(file);
    expect(JSON.stringify(once)).not.toContain('worker-service.cjs');
    expect(JSON.stringify(once)).toContain('hook-runner.cjs');
    for (const groups of Object.values(once.hooks)) expect(groups).toHaveLength(1);
    expect(installGrokHooks()).toBe(0);
    expect(read(file)).toEqual(once);
  });

  test('Muse uses its receipt to replace exact old commands while preserving foreign hooks', () => {
    const dir = join(process.env.XDG_CONFIG_HOME!, 'muse');
    const file = join(dir, 'settings.json');
    const oldHooks = buildMuseHooks(getBunAbsolutePath(), worker);
    const foreign = { hooks: [{ type: 'command', command: 'echo keep', timeout: 120 }] };
    const mcp = { transport: 'stdio', command: process.execPath, args: [join(root, 'plugin', 'scripts', 'mcp-server.cjs')], env: { MEMINDEX_DATA_DIR: process.env.MEMINDEX_DATA_DIR } };
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ schema_version: 1, hooks: { ...oldHooks, Stop: [...oldHooks.Stop, foreign] }, mcp_servers: { 'mcp-search': mcp } }));
    writeFileSync(join(dir, '.memindex-install.json'), JSON.stringify({ schema_version: 1, hooks: Object.fromEntries(Object.entries(oldHooks).map(([event, groups]) => [event, groups[0].hooks])), mcp: [mcp] }));
    expect(installMuseHooks()).toBe(0);
    const once = read(file);
    expect(JSON.stringify(once.hooks)).not.toContain('worker-service.cjs');
    expect(once.hooks.Stop).toHaveLength(2);
    expect(once.hooks.Stop[0]).toEqual(foreign);
    expect(installMuseHooks()).toBe(0);
    expect(read(file)).toEqual(once);
  });

  test('Windsurf upgrades captured 1.5.0 installer output and remains idempotent', () => {
    const released = JSON.parse(readFileSync(new URL('../fixtures/hooks/windsurf-1.5.0.json', import.meta.url), 'utf8'));
    expect(released.release).toBe('1.5.0');
    const config = released.config as { hooks: Record<string, Array<{ command: string; show_output: boolean }>> };
    const foreign = { command: 'echo keep', show_output: true };
    config.hooks.pre_user_prompt.unshift(foreign);
    mergeWindsurfHooks(config, 'bun', hook);
    const once = JSON.stringify(config);
    expect(once).not.toContain('worker-service.cjs');
    expect(config.hooks.pre_user_prompt).toHaveLength(2);
    expect(config.hooks.pre_user_prompt[0]).toEqual(foreign);
    for (const [event, entries] of Object.entries(config.hooks)) {
      expect(entries).toHaveLength(event === 'pre_user_prompt' ? 2 : 1);
      expect(entries.at(-1)!.command).toContain(hook);
    }
    mergeWindsurfHooks(config, 'bun', hook);
    expect(JSON.stringify(config)).toBe(once);
  });

  test('Antigravity replaces each named event instead of appending old handlers', () => {
    const old = buildAntigravityHooksConfig('bun', worker, '1.0.0');
    const incoming = buildAntigravityHooksConfig('bun', hook, '1.0.0');
    const once = mergeHooksIntoConfig(old, incoming);
    expect(JSON.stringify(once)).not.toContain('worker-service.cjs');
    expect(JSON.stringify(once)).toContain('hook-runner.cjs');
    expect(mergeHooksIntoConfig(once, incoming)).toEqual(once);
  });
});
