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

export function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memindex-devin-cli-'));
  fixtures.push(root);
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const pluginRoot = join(root, 'plugin');
  for (const dir of [home, bin, join(pluginRoot, 'scripts')]) mkdirSync(dir, { recursive: true });
  // Installers need packaged paths, but these files must never be executed.
  for (const script of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) {
    writeFileSync(join(pluginRoot, 'scripts', script), 'throw new Error("installer fixture must not execute runtime");\n');
  }
  const appData = join(root, 'appdata');
  const config = process.platform === 'win32' ? join(appData, 'devin') : join(home, '.config', 'devin');
  const env = sanitizeEnv({
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: appData,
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

describe('Devin public installer wiring', () => {
  it('install --ide devin selects a hooks and MCP task that installs into the Devin config folder', () => {
    const f = fixture();
    const result = f.run(['--eval', `
      const { makeIDETask } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/install.ts'))});
      const { createInstallSummary } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/install/error-reporter.ts'))});
      const task = makeIDETask('devin', createInstallSummary());
      if (!task) { console.error('No installer task for --ide devin'); process.exit(1); }
      console.log(await task.task(() => {}));
    `]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Devin');
    expect(result.stdout).not.toContain('FAIL');
    expect(existsSync(join(f.config, 'config.json'))).toBe(true);
    const settings = JSON.parse(readFileSync(join(f.config, 'config.json'), 'utf8'));
    expect(JSON.parse(readFileSync(join(f.config, 'mcp_config.json'), 'utf8')).mcpServers.memindex.command).toBe(process.execPath);
  });

  it('devin install, status and uninstall preserve unrelated settings and remove managed MCP', () => {
    const f = fixture();
    mkdirSync(f.config, { recursive: true });
    const settingsPath = join(f.config, 'config.json');
    const peer = { command: 'peer-command', args: [] };
    writeFileSync(settingsPath, JSON.stringify({ theme: 'peer-theme', hooks: { PostToolUse: [{ matcher: 'exec', hooks: [{ type: 'command', command: 'audit' }] }] } }));
    writeFileSync(join(f.config, 'mcp_config.json'), JSON.stringify({ mcpServers: { peer } }));
    const cli = join(repoRoot, 'src/npx-cli/index.ts');
    const installed = f.run([cli, 'devin', 'install']);
    expect(installed.status).toBe(0);
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(settings.theme).toBe('peer-theme');
    expect(JSON.parse(readFileSync(join(f.config, 'mcp_config.json'), 'utf8')).mcpServers.peer).toEqual(peer);
    expect(f.run([cli, 'devin', 'install']).status).toBe(0);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual(settings);
    expect(JSON.parse(readFileSync(join(f.config, 'mcp_config.json'), 'utf8')).mcpServers.memindex.command).toBe(process.execPath);
    expect(f.run([cli, 'devin', 'status']).status).toBe(0);
    expect(f.run([cli, 'devin', 'uninstall']).status).toBe(0);
    const removed = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(removed.theme).toBe('peer-theme');
    expect(removed.hooks).toEqual({ PostToolUse: [{ matcher: 'exec', hooks: [{ type: 'command', command: 'audit' }] }] });
    expect(JSON.parse(readFileSync(join(f.config, 'mcp_config.json'), 'utf8')).mcpServers).toEqual({ peer });
    expect(f.run([cli, 'devin', 'status']).status).toBe(1);
    expect(existsSync(join(f.home, '.devin'))).toBe(false);
  });

  it('detects Devin from its user config', () => {
    const f = fixture();
    mkdirSync(f.config, { recursive: true });
    writeFileSync(join(f.config, 'config.json'), '{"schema_version":1}');
    const result = f.run(['--eval', `
      const { detectInstalledIDEs } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/ide-detection.ts'))});
      console.log(JSON.stringify(detectInstalledIDEs().find(ide => ide.id === 'devin') ?? null));
    `]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ id: 'devin', label: 'Devin', detected: true });
  });

  it.skipIf(process.platform === 'win32')('detects the devin executable without launching it', () => {
    const f = fixture();
    writeFileSync(join(f.bin, 'devin'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    const result = f.run(['--eval', `
      const { detectInstalledIDEs } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/ide-detection.ts'))});
      console.log(JSON.stringify(detectInstalledIDEs().find(ide => ide.id === 'devin') ?? null));
    `]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ id: 'devin', detected: true });
  });
});
