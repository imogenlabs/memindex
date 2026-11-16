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
  const root = mkdtempSync(join(tmpdir(), 'memindex-copilot-cli-'));
  fixtures.push(root);
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const pluginRoot = join(root, 'plugin');
  for (const dir of [home, bin, join(pluginRoot, 'scripts')]) mkdirSync(dir, { recursive: true });
  // Installers need packaged paths, but these files must never be executed.
  for (const script of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) {
    writeFileSync(join(pluginRoot, 'scripts', script), 'throw new Error("installer fixture must not execute runtime");\n');
  }
  const config = join(root, 'copilot');
  const env = sanitizeEnv({
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
    COPILOT_HOME: join(root, 'copilot'),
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

describe('Copilot CLI public installer wiring', () => {
  it('install --ide copilot-cli installs the hooks file and the MCP server', () => {
    const f = fixture();
    const result = f.run(['--eval', `
      const { makeIDETask } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/install.ts'))});
      const { createInstallSummary } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/install/error-reporter.ts'))});
      const task = makeIDETask('copilot-cli', createInstallSummary());
      if (!task) { console.error('No installer task for --ide copilot-cli'); process.exit(1); }
      console.log(await task.task(() => {}));
    `]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Copilot CLI: hooks + MCP installed');
    expect(result.stdout).not.toContain('FAIL');
    const hooks = JSON.parse(readFileSync(join(f.config, 'hooks', 'memindex.json'), 'utf8'));
    expect(Object.keys(hooks.hooks).sort()).toEqual(['agentStop', 'postToolUse', 'postToolUseFailure', 'sessionEnd', 'sessionStart', 'userPromptSubmitted']);
    const mcp = JSON.parse(readFileSync(join(f.config, 'mcp-config.json'), 'utf8'));
    expect(mcp.mcpServers.memindex.args).toEqual([join(f.root, 'plugin', 'scripts', 'mcp-server.cjs')]);
    expect(existsSync(join(f.home, '.github', 'copilot', 'mcp.json'))).toBe(false);
  });

  it('copilot-cli install, status and uninstall manage only the MemIndex hooks file', () => {
    const f = fixture();
    const cli = join(repoRoot, 'src/npx-cli/index.ts');
    expect(f.run([cli, 'copilot-cli', 'status']).status).toBe(1);
    expect(f.run([cli, 'copilot-cli', 'install']).status).toBe(0);
    expect(f.run([cli, 'copilot-cli', 'status']).status).toBe(0);
    expect(f.run([cli, 'copilot-cli', 'uninstall']).status).toBe(0);
    expect(existsSync(join(f.config, 'hooks', 'memindex.json'))).toBe(false);
    expect(f.run([cli, 'copilot-cli', 'status']).status).toBe(1);
  });

  it('merges into the existing mcp-config.json and cleans up the old file it once wrote', () => {
    const f = fixture();
    const playwright = { type: 'local', command: 'npx', args: ['@playwright/mcp@latest'], tools: ['*'] };
    mkdirSync(f.config, { recursive: true });
    writeFileSync(join(f.config, 'mcp-config.json'), JSON.stringify({ mcpServers: { playwright } }));
    const legacyDir = join(f.home, '.github', 'copilot');
    mkdirSync(legacyDir, { recursive: true });
    const other = { command: 'other', args: [] };
    writeFileSync(join(legacyDir, 'mcp.json'), JSON.stringify({ servers: { memindex: { command: 'old', args: [] }, other } }));
    const installTask = `
      const { makeIDETask } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/install.ts'))});
      const { createInstallSummary } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/install/error-reporter.ts'))});
      console.log(await makeIDETask('copilot-cli', createInstallSummary()).task(() => {}));
    `;
    expect(f.run(['--eval', installTask]).status).toBe(0);
    const merged = JSON.parse(readFileSync(join(f.config, 'mcp-config.json'), 'utf8'));
    expect(merged.mcpServers.playwright).toEqual(playwright);
    expect(merged.mcpServers.memindex).toMatchObject({ type: 'local', tools: ['*'] });
    expect(JSON.parse(readFileSync(join(legacyDir, 'mcp.json'), 'utf8'))).toEqual({ servers: { other } });

    expect(f.run(['--eval', installTask]).status).toBe(0);
    expect(JSON.parse(readFileSync(join(f.config, 'mcp-config.json'), 'utf8'))).toEqual(merged);

    const uninstall = f.run(['--eval', `
      const { uninstallCopilotCliMcpIntegration } = await import(${JSON.stringify(join(repoRoot, 'src/services/integrations/McpIntegrations.ts'))});
      process.exit(uninstallCopilotCliMcpIntegration());
    `]);
    expect(uninstall.status).toBe(0);
    expect(JSON.parse(readFileSync(join(f.config, 'mcp-config.json'), 'utf8'))).toEqual({ mcpServers: { playwright } });
    expect(JSON.parse(readFileSync(join(legacyDir, 'mcp.json'), 'utf8'))).toEqual({ servers: { other } });
  });

  it('removes the old file when MemIndex was the only thing in it', () => {
    const f = fixture();
    const legacyDir = join(f.home, '.github', 'copilot');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, 'mcp.json'), JSON.stringify({ servers: { memindex: { command: 'old', args: [] } } }));
    const uninstall = f.run(['--eval', `
      const { uninstallCopilotCliMcpIntegration } = await import(${JSON.stringify(join(repoRoot, 'src/services/integrations/McpIntegrations.ts'))});
      process.exit(uninstallCopilotCliMcpIntegration());
    `]);
    expect(uninstall.status).toBe(0);
    expect(existsSync(join(legacyDir, 'mcp.json'))).toBe(false);
  });

  it('is described as hooks + MCP and detected from the copilot executable', () => {
    const f = fixture();
    writeFileSync(join(f.bin, 'copilot'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    const result = f.run(['--eval', `
      const { detectInstalledIDEs } = await import(${JSON.stringify(join(repoRoot, 'src/npx-cli/commands/ide-detection.ts'))});
      console.log(JSON.stringify(detectInstalledIDEs().find(ide => ide.id === 'copilot-cli') ?? null));
    `]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ id: 'copilot-cli', detected: true, hint: 'hooks + MCP integration' });
  });
});
