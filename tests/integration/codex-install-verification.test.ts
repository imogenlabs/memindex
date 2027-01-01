import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import type { SpawnSyncReturns } from 'child_process';

import { codexHooksTurnedOff, refreshCodexPluginCopy, verifyCodexPluginLoaded } from '../../src/services/integrations/CodexCliInstaller.js';

// performCodexInstall gates its exit code on this result, so a plugin Codex
// never loaded no longer reports a successful install. The spawn is injected
// rather than faked on PATH: bun's spawnSync ignores a mutated process.env.PATH
// and would run the real codex, and driving the full installer would write to
// the developer's real ~/.codex/config.toml.
function spawnResult(overrides: Partial<SpawnSyncReturns<string>>): SpawnSyncReturns<string> {
  return {
    pid: 1,
    output: [],
    stdout: '',
    stderr: '',
    status: 0,
    signal: null,
    ...overrides,
  } as SpawnSyncReturns<string>;
}

describe('verifyCodexPluginLoaded', () => {
  it('reports failure when Codex lists plugins but not memindex', () => {
    const listing = '{"installed":[{"pluginId":"sites@openai-bundled","installed":true}]}';

    expect(verifyCodexPluginLoaded(() => spawnResult({ stdout: listing }))).toBe(false);
  });

  it('reports failure when Codex lists memindex without its hooks plugin, so nothing would be recorded', () => {
    const listing = '{"installed":[{"pluginId":"memindex@memindex-local","installed":true}]}';

    expect(verifyCodexPluginLoaded(() => spawnResult({ stdout: listing }))).toBe(false);
  });

  it('reports success when Codex lists memindex and its hooks plugin', () => {
    const listing = '{"installed":[{"pluginId":"memindex-hooks@memindex-local","installed":true},{"pluginId":"memindex@memindex-local","installed":true}]}';

    expect(verifyCodexPluginLoaded(() => spawnResult({ stdout: listing }))).toBe(true);
  });

  it('does not fail the install when the listing exits non-zero', () => {
    // Unknown state, not a broken one: the install steps themselves succeeded,
    // so an unrelated CLI hiccup must not fail an otherwise-good install.
    const failed = spawnResult({ status: 1, stderr: 'failed to load configured marketplace snapshot(s)' });

    expect(verifyCodexPluginLoaded(() => failed)).toBe(true);
  });

  it('does not fail the install when the listing cannot be spawned', () => {
    const errored = spawnResult({ status: null, error: new Error('spawn codex ENOENT') });

    expect(verifyCodexPluginLoaded(() => errored)).toBe(true);
  });

  it('continues when the bounded listing times out', () => {
    const timedOut = spawnResult({ status: null, error: new Error('spawnSync codex ETIMEDOUT') });
    expect(verifyCodexPluginLoaded(() => timedOut)).toBe(true);
  });

  it('continues when Codex returns an unrecognized response', () => {
    expect(verifyCodexPluginLoaded(() => spawnResult({ stdout: 'unrecognized output' }))).toBe(true);
  });

  it('passes the plugin list subcommand to codex', () => {
    const calls: string[][] = [];
    verifyCodexPluginLoaded((args) => {
      calls.push(args);
      return spawnResult({ stdout: '{"installed":[{"pluginId":"memindex-hooks@memindex-local","installed":true},{"pluginId":"memindex@memindex-local","installed":true}]}' });
    });

    expect(calls).toEqual([['plugin', 'list', '--marketplace', 'memindex-local', '--json']]);
  });
});

describe('codexHooksTurnedOff', () => {
  const id = '"memindex-hooks@memindex-local"';
  it.each([
    [`[plugins]\n${id} = { enabled = false }\n`, true],
    [`plugins.${id} = { note = "a, enabled = true }", nested = { enabled = true }, list = [1, 2], "enabled" = false } # off\n`, true],
    [`[plugins]\n${id} = { enabled = true }\n`, false],
    [`[plugins]\n${id} = { note = "enabled = false" }\n`, false],
    [`[plugins]\n${id} = { nested = { enabled = false } }\n`, false],
    [`[plugins]\n"someone-else@market" = { enabled = false }\n`, false],
    [`[plugins.${id}]\nenabled = false\n`, true],
  ])('reads the switch as Codex does: %j', (config, off) => {
    const directory = mkdtempSync(join(tmpdir(), 'codex-hooks-switch-'));
    try {
      writeFileSync(join(directory, 'config.toml'), config);
      expect(codexHooksTurnedOff(directory)).toBe(off);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

describe('refreshCodexPluginCopy', () => {
  it.each([
    ['my', ['memindex@memindex-local']],
    ['other', ['memindex-hooks@memindex-local', 'memindex@memindex-local']],
  ])('reads the switched-off hooks plugin from the Codex home in use (%s home)', (active, added) => {
    const directory = mkdtempSync(join(tmpdir(), 'codex-home-in-use-'));
    const before = process.env.CODEX_HOME;
    try {
      for (const name of ['my', 'other']) mkdirSync(join(directory, name));
      writeFileSync(join(directory, 'my', 'config.toml'), '[plugins."memindex-hooks@memindex-local"]\nenabled = false\n');
      process.env.CODEX_HOME = join(directory, active);
      const calls: string[] = [];
      expect(refreshCodexPluginCopy((args) => { calls.push(args[2]); return spawnResult({}); })).toBeNull();
      expect(calls).toEqual(added);
    } finally {
      if (before === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = before;
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
