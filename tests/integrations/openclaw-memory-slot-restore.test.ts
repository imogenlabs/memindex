import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import * as os from 'os';
import { tmpdir } from 'os';
import path from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import {
  getOpenClawConfigDirectory,
  getOpenClawConfigFilePath,
  installOpenClawPlugin,
  uninstallOpenClawPlugin,
} from '../../src/services/integrations/OpenClawInstaller.js';

const ENV_KEYS = ['OPENCLAW_HOME', 'OPENCLAW_PROFILE', 'OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_PATH', 'CLAUDE_CONFIG_DIR'] as const;

const OPENCLAW_DIR = path.join(import.meta.dir, '..', '..', 'integrations', 'openclaw');
const CONFIG_SCHEMA = JSON.parse(readFileSync(path.join(OPENCLAW_DIR, 'openclaw.plugin.json'), 'utf-8')).configSchema;

function jsonTypeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * OpenClaw validates plugins.entries['memindex'].config against the manifest's
 * configSchema, which sets additionalProperties: false. Lists every top-level key
 * the schema does not declare or whose value has an undeclared JSON type.
 */
function configSchemaViolations(entryConfig: Record<string, unknown>): string[] {
  expect(CONFIG_SCHEMA.additionalProperties).toBe(false);
  const violations: string[] = [];
  for (const [key, value] of Object.entries(entryConfig)) {
    const declared = CONFIG_SCHEMA.properties[key];
    if (!declared) {
      violations.push(`${key}: not declared in configSchema`);
      continue;
    }
    const allowedTypes = [declared.type].flat();
    if (!allowedTypes.includes(jsonTypeOf(value))) {
      violations.push(`${key}: ${jsonTypeOf(value)} is not ${allowedTypes.join('|')}`);
    }
  }
  return violations;
}

// The memory slot in openclaw.json belongs to the user, not to whichever plugin
// was installed last. Install has to remember the value it displaces, and
// uninstall has to put it back.
describe('OpenClaw install and uninstall preserve the memory slot owner', () => {
  let tmp: string;
  let configPath: string;
  let spies: Array<ReturnType<typeof spyOn>>;
  let previous: Array<[string, string | undefined]>;

  beforeEach(() => {
    previous = ENV_KEYS.map(key => [key, process.env[key]]);
    for (const key of ENV_KEYS) delete process.env[key];
    tmp = mkdtempSync(path.join(tmpdir(), 'openclaw-slot-'));
    configPath = path.join(tmp, '.openclaw', 'openclaw.json');
    const fakeDist = path.join(tmp, '.claude', 'plugins', 'marketplaces', 'memindex', 'integrations', 'openclaw', 'dist');
    mkdirSync(fakeDist, { recursive: true });
    writeFileSync(path.join(fakeDist, 'index.js'), '// stub\n');
    spies = [
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
      spyOn(os, 'homedir').mockReturnValue(tmp),
    ];
    if (getOpenClawConfigDirectory() !== path.join(tmp, '.openclaw') ||
        getOpenClawConfigFilePath() !== configPath) {
      throw new Error('OpenClaw paths are not isolated; refusing to modify real settings');
    }
  });

  afterEach(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    for (const spy of spies) spy.mockRestore();
    removeTree(tmp, tmpdir());
  });

  it('writes schema-valid settings with no backup key when nothing was displaced', () => {
    expect(installOpenClawPlugin()).toBe(0);

    const entryConfig = JSON.parse(readFileSync(configPath, 'utf-8')).plugins.entries['memindex'].config;
    expect(configSchemaViolations(entryConfig)).toEqual([]);
    expect('previousMemorySlot' in entryConfig).toBe(false);
  });

  it('writes schema-valid settings when it displaces another memory plugin', () => {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({
      plugins: { slots: { memory: 'other-memory-plugin' }, entries: {} },
    }, null, 2) + '\n');

    expect(installOpenClawPlugin()).toBe(0);

    const entryConfig = JSON.parse(readFileSync(configPath, 'utf-8')).plugins.entries['memindex'].config;
    expect(configSchemaViolations(entryConfig)).toEqual([]);
    expect(entryConfig.previousMemorySlot).toBe('other-memory-plugin');
  });

  it('restores the previous memory-slot owner on uninstall', () => {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({
      plugins: {
        slots: { memory: 'other-memory-plugin' },
        entries: {},
      },
    }, null, 2) + '\n');

    expect(installOpenClawPlugin()).toBe(0);

    const installed = JSON.parse(readFileSync(configPath, 'utf-8'));
    expect(installed.plugins.slots.memory).toBe('memindex');
    expect(installed.plugins.entries['memindex'].config.previousMemorySlot).toBe('other-memory-plugin');

    expect(uninstallOpenClawPlugin()).toBe(0);

    const removed = JSON.parse(readFileSync(configPath, 'utf-8'));
    expect(removed.plugins.entries['memindex']).toBeUndefined();
    expect(removed.plugins.slots.memory).toBe('other-memory-plugin');
  });

  it('keeps the remembered owner across a reinstall', () => {
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({
      plugins: { slots: { memory: 'other-memory-plugin' }, entries: {} },
    }, null, 2) + '\n');

    expect(installOpenClawPlugin()).toBe(0);
    expect(installOpenClawPlugin()).toBe(0);

    const reinstalled = JSON.parse(readFileSync(configPath, 'utf-8'));
    expect(reinstalled.plugins.entries['memindex'].config.previousMemorySlot).toBe('other-memory-plugin');

    expect(uninstallOpenClawPlugin()).toBe(0);
    expect(JSON.parse(readFileSync(configPath, 'utf-8')).plugins.slots.memory).toBe('other-memory-plugin');
  });
});

/** Runs install.sh's configure_memory_slot function alone, against a throwaway HOME. */
function runConfigureMemorySlot(home: string): void {
  const script = readFileSync(path.join(OPENCLAW_DIR, 'install.sh'), 'utf-8');
  const match = script.match(/^configure_memory_slot\(\) \{\n[\s\S]*?\n\}\n/m);
  if (!match) throw new Error('configure_memory_slot() not found in integrations/openclaw/install.sh');
  const result = spawnSync('bash', ['-c', `set -euo pipefail\nWORKER_PORT=37777\nsuccess() { :; }\ninfo() { :; }\n${match[0]}\nconfigure_memory_slot`], {
    env: { ...process.env, HOME: home },
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`configure_memory_slot failed: ${result.stderr}`);
}

describe('openclaw install.sh configure_memory_slot preserves the memory slot owner', () => {
  const temps: string[] = [];
  afterEach(() => { for (const dir of temps.splice(0)) removeTree(dir, tmpdir()); });

  function homeWithOpenClawConfig(config: unknown): { home: string; configPath: string } {
    const home = mkdtempSync(path.join(tmpdir(), 'openclaw-slot-sh-'));
    temps.push(home);
    const configPath = path.join(home, '.openclaw', 'openclaw.json');
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    return { home, configPath };
  }

  it('records a displaced owner in schema-valid settings', () => {
    const { home, configPath } = homeWithOpenClawConfig({
      plugins: { slots: { memory: 'other-memory-plugin' }, entries: {} },
    });

    runConfigureMemorySlot(home);

    const config = JSON.parse(readFileSync(configPath, 'utf-8'));
    const entryConfig = config.plugins.entries['memindex'].config;
    expect(config.plugins.slots.memory).toBe('memindex');
    expect(entryConfig.previousMemorySlot).toBe('other-memory-plugin');
    expect(configSchemaViolations(entryConfig)).toEqual([]);
  });

  it('adds no backup key when the slot was empty', () => {
    const { home, configPath } = homeWithOpenClawConfig({ plugins: {} });

    runConfigureMemorySlot(home);

    const entryConfig = JSON.parse(readFileSync(configPath, 'utf-8')).plugins.entries['memindex'].config;
    expect('previousMemorySlot' in entryConfig).toBe(false);
    expect(configSchemaViolations(entryConfig)).toEqual([]);
  });

  it('keeps the original owner on reinstall and survives the entry-level key scrub', () => {
    const { home, configPath } = homeWithOpenClawConfig({
      plugins: {
        slots: { memory: 'memindex' },
        entries: {
          'memindex': {
            enabled: true,
            staleEntryKey: true,
            config: { workerPort: 37777, previousMemorySlot: 'other-memory-plugin' },
          },
        },
      },
    });

    runConfigureMemorySlot(home);

    const entry = JSON.parse(readFileSync(configPath, 'utf-8')).plugins.entries['memindex'];
    expect(entry.staleEntryKey).toBeUndefined();
    expect(entry.config.previousMemorySlot).toBe('other-memory-plugin');
  });

  it('captures and preserves the previous slot owner even if openclaw plugins install claims the slot first', () => {
    const { home, configPath } = homeWithOpenClawConfig({
      plugins: { slots: { memory: 'other-memory-plugin' }, entries: {} },
    });

    const script = readFileSync(path.join(OPENCLAW_DIR, 'install.sh'), 'utf-8');
    const captureMatch = script.match(/^capture_previous_memory_slot\(\) \{\n[\s\S]*?\n\}\n/m);
    const configMatch = script.match(/^configure_memory_slot\(\) \{\n[\s\S]*?\n\}\n/m);
    expect(captureMatch).not.toBeNull();
    expect(configMatch).not.toBeNull();

    const bashCmd = [
      'set -euo pipefail',
      'WORKER_PORT=37777',
      'PREVIOUS_MEMORY_SLOT=""',
      'success() { :; }',
      'info() { :; }',
      captureMatch![0],
      configMatch![0],
      'capture_previous_memory_slot',
      // Simulate `openclaw plugins install` / `enable` claiming the memory slot before configure_memory_slot runs.
      `node -e "const fs=require('fs'),p=process.env.HOME+'/.openclaw/openclaw.json',c=JSON.parse(fs.readFileSync(p,'utf8'));c.plugins.slots.memory='memindex';fs.writeFileSync(p,JSON.stringify(c,null,2));"`,
      'configure_memory_slot "$PREVIOUS_MEMORY_SLOT"',
    ].join('\n');

    const result = spawnSync('bash', ['-c', bashCmd], {
      env: { ...process.env, HOME: home },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);

    const config = JSON.parse(readFileSync(configPath, 'utf-8'));
    expect(config.plugins.slots.memory).toBe('memindex');
    expect(config.plugins.entries['memindex'].config.previousMemorySlot).toBe('other-memory-plugin');
    expect(configSchemaViolations(config.plugins.entries['memindex'].config)).toEqual([]);
  });

  it('records the current non-memindex slot owner instead of a stale pre-install capture', () => {
    const { home, configPath } = homeWithOpenClawConfig({
      plugins: { slots: { memory: 'stale-memory-plugin' }, entries: {} },
    });

    const script = readFileSync(path.join(OPENCLAW_DIR, 'install.sh'), 'utf-8');
    const captureMatch = script.match(/^capture_previous_memory_slot\(\) \{\n[\s\S]*?\n\}\n/m);
    const configMatch = script.match(/^configure_memory_slot\(\) \{\n[\s\S]*?\n\}\n/m);
    expect(captureMatch).not.toBeNull();
    expect(configMatch).not.toBeNull();

    const bashCmd = [
      'set -euo pipefail',
      'WORKER_PORT=37777',
      'PREVIOUS_MEMORY_SLOT=""',
      'success() { :; }',
      'info() { :; }',
      captureMatch![0],
      configMatch![0],
      'capture_previous_memory_slot',
      // Simulate another writer changing the slot owner to a newer plugin before configure_memory_slot runs.
      `node -e "const fs=require('fs'),p=process.env.HOME+'/.openclaw/openclaw.json',c=JSON.parse(fs.readFileSync(p,'utf8'));c.plugins.slots.memory='newer-memory-plugin';fs.writeFileSync(p,JSON.stringify(c,null,2));"`,
      'configure_memory_slot "$PREVIOUS_MEMORY_SLOT"',
    ].join('\n');

    const result = spawnSync('bash', ['-c', bashCmd], {
      env: { ...process.env, HOME: home },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);

    const config = JSON.parse(readFileSync(configPath, 'utf-8'));
    expect(config.plugins.slots.memory).toBe('memindex');
    expect(config.plugins.entries['memindex'].config.previousMemorySlot).toBe('newer-memory-plugin');
    expect(configSchemaViolations(config.plugins.entries['memindex'].config)).toEqual([]);
  });
});
