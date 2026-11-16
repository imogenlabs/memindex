import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const repoRoot = join(import.meta.dir, '..', '..');
const fixtures: string[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) removeTree(fixture, tmpdir());
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memindex-muse-cli-'));
  fixtures.push(root);
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const pluginRoot = join(root, 'plugin');
  for (const dir of [home, bin, join(pluginRoot, 'scripts')]) mkdirSync(dir, { recursive: true });
  // Installers need packaged paths, but these files must never be executed.
  for (const script of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) {
    writeFileSync(join(pluginRoot, 'scripts', script), 'throw new Error("installer fixture must not execute runtime");\n');
  }
  const config = join(root, 'xdg', 'muse');
  const env = sanitizeEnv({
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
    MEMINDEX_DATA_DIR: join(root, 'memory'),
    MEMINDEX_ENV_FILE: join(root, 'memory', '.env'),
    MEMINDEX_WORKER_AUTOSTART: 'false',
    MEMINDEX_TELEMETRY_ENABLED: 'false',
    CLAUDE_PLUGIN_ROOT: pluginRoot,
    PLUGIN_ROOT: pluginRoot,
    PATH: bin + (process.platform === 'win32' ? ';' + process.env.PATH : ':/usr/bin:/bin'),
  });
  function run(args: string[]) {
    const result = Bun.spawnSync({
      cmd: [process.execPath, ...args],
      cwd: root,
      env: sanitizeEnv(env),
      stdout: 'pipe', stderr: 'pipe', timeout: 30_000,
    });
    return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  }
  return { root, home, bin, config, run };
}

describe('Muse Code public installer wiring', () => {
  it('install --ide muse selects a hooks and MCP task that installs into XDG_CONFIG_HOME', () => {
    const f = fixture();
    const result = f.run(['--eval', `
      const { makeIDETask } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/install.ts'))});
      const { createInstallSummary } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/install/error-reporter.ts'))});
      const task = makeIDETask('muse', createInstallSummary());
      if (!task) { console.error('No installer task for --ide muse'); process.exit(1); }
      console.log(await task.task(() => {}));
    `]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Muse Code');
    expect(result.stdout).not.toContain('FAIL');
    expect(existsSync(join(f.config, 'settings.json'))).toBe(true);
    const settings = JSON.parse(readFileSync(join(f.config, 'settings.json'), 'utf8'));
    expect(settings.mcp_servers['mcp-search'].transport).toBe('stdio');
  });

  it('muse install, status and uninstall preserve unrelated settings and remove managed MCP', () => {
    const f = fixture();
    mkdirSync(f.config, { recursive: true });
    const settingsPath = join(f.config, 'settings.json');
    const peer = { transport: 'stdio', command: 'peer-command', args: [], env: {} };
    writeFileSync(settingsPath, JSON.stringify({ schema_version: 1, theme: 'peer-theme', mcp_servers: { peer } }));
    const cli = join(repoRoot, 'src/npx-cli/index.ts');
    const installed = f.run([cli, 'muse', 'install']);
    expect(installed.status).toBe(0);
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(settings.theme).toBe('peer-theme');
    expect(settings.mcp_servers.peer).toEqual(peer);
    expect(settings.mcp_servers['mcp-search'].transport).toBe('stdio');
    expect(f.run([cli, 'muse', 'status']).status).toBe(0);
    expect(f.run([cli, 'muse', 'uninstall']).status).toBe(0);
    const removed = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(removed.theme).toBe('peer-theme');
    expect(removed.mcp_servers.peer).toEqual(peer);
    expect(removed.mcp_servers['mcp-search']).toBeUndefined();
    expect(f.run([cli, 'muse', 'status']).status).toBe(1);
    expect(existsSync(join(f.home, '.muse'))).toBe(false);
  });

  it('detects Muse Code from settings in XDG_CONFIG_HOME', () => {
    const f = fixture();
    mkdirSync(f.config, { recursive: true });
    writeFileSync(join(f.config, 'settings.json'), '{"schema_version":1}');
    const result = f.run(['--eval', `
      const { detectInstalledIDEs } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/ide-detection.ts'))});
      console.log(JSON.stringify(detectInstalledIDEs().find(ide => ide.id === 'muse') ?? null));
    `]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ id: 'muse', label: 'Muse Code', detected: true });
  });

  it.skipIf(process.platform === 'win32')('detects the muse executable without launching it', () => {
    const f = fixture();
    writeFileSync(join(f.bin, 'muse'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    const result = f.run(['--eval', `
      const { detectInstalledIDEs } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/ide-detection.ts'))});
      console.log(JSON.stringify(detectInstalledIDEs().find(ide => ide.id === 'muse') ?? null));
    `]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ id: 'muse', detected: true });
  });
});
