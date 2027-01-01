import { describe, it, expect } from 'bun:test';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync, chmodSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildCodexWindowsCommand, buildShellCommand } from '../../src/build/hook-shell-template.js';
import { HOOK_TIMEOUTS } from '../../src/shared/hook-constants.js';
import { FILE_CONTEXT_WORKER_BUDGET_MS } from '../../src/cli/handlers/file-context.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

function readJson(relativePath: string): any {
  return JSON.parse(readFileSync(path.join(projectRoot, relativePath), 'utf-8'));
}

function commandHooksFrom(relativePath: string): string[] {
  const parsed = readJson(relativePath);
  return Object.values(parsed.hooks ?? {}).flatMap((matchers: any) =>
    matchers.flatMap((matcher: any) =>
      (matcher.hooks ?? [])
        .filter((hook: any) => hook.type === 'command')
        .map((hook: any) => String(hook.command ?? ''))
    )
  );
}

function commandHookEntriesFrom(relativePath: string): any[] {
  const parsed = readJson(relativePath);
  return Object.values(parsed.hooks ?? {}).flatMap((matchers: any) =>
    matchers.flatMap((matcher: any) =>
      (matcher.hooks ?? []).filter((hook: any) => hook.type === 'command')
    )
  );
}

function mcpStartupCommandFrom(relativePath: string): string {
  const parsed = readJson(relativePath);
  return parsed.mcpServers['mcp-search'].args[1];
}


function posixPath(p: string): string {
  return p.replace(/\\/g, '/');
}

function normalizeShellPath(p: string): string {
  const posix = posixPath(p).replace(/\/+$/, '');
  const tempMapped = posix.match(
    /^(?:[A-Za-z]:)?\/(?:Users\/[^/]+\/)?AppData\/Local\/Temp\/(.+)$/i,
  );
  if (tempMapped) {
    return `/tmp/${tempMapped[1]}`;
  }
  return posix;
}

function expectResolvedPath(stdout: string, expectedRoot: string): void {
  const match = stdout.match(/RESOLVED=(.+)/);
  expect(match).not.toBeNull();
  expect(realpathSync(match![1].trim())).toBe(realpathSync(expectedRoot));
}

function bashExecutable(): string {
  if (process.platform === 'win32') {
    const gitBash = 'C:/Program Files/Git/bin/bash.exe';
    if (existsSync(gitBash)) {
      return gitBash;
    }
  }
  return 'bash';
}

function installFakeNvmNode(home: string, version: string): string {
  const nodeBin = path.join(home, '.nvm', 'versions', 'node', `v${version}`, 'bin');
  mkdirSync(nodeBin, { recursive: true });
  const nodePath = path.join(nodeBin, 'node');
  writeFileSync(nodePath, '#!/bin/sh\nprintf "NODE=%s\\nPATH=%s\\n" "$0" "$PATH"\n');
  chmodSync(nodePath, 0o755);
  return nodeBin;
}

function shellEval(command: string, env: Record<string, string>): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(bashExecutable(), ['-c', command], {
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf-8',
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('Plugin Distribution - Skills', () => {
  const skillPath = path.join(projectRoot, 'plugin/skills/mem-search/SKILL.md');
  const modeCreatorPath = path.join(projectRoot, 'plugin/skills/mode-creator/SKILL.md');

  it('should include plugin/skills/mem-search/SKILL.md', () => {
    expect(existsSync(skillPath)).toBe(true);
  });

  it('should have valid YAML frontmatter with name and description', () => {
    const content = readFileSync(skillPath, 'utf-8');

    expect(content.startsWith('---\n')).toBe(true);

    const frontmatterEnd = content.indexOf('\n---\n', 4);
    expect(frontmatterEnd).toBeGreaterThan(0);

    const frontmatter = content.slice(4, frontmatterEnd);
    expect(frontmatter).toContain('name:');
    expect(frontmatter).toContain('description:');
  });

  it('should reference the 3-layer search workflow', () => {
    const content = readFileSync(skillPath, 'utf-8');
    expect(content).toContain('search');
    expect(content).toContain('timeline');
    expect(content).toContain('get_observations');
  });

  it('should include the mode creator workflow and installers', () => {
    expect(existsSync(modeCreatorPath)).toBe(true);
    expect(existsSync(path.join(projectRoot, 'plugin/skills/mode-creator/scripts/install-mode.mjs'))).toBe(true);
  });
});

describe('Plugin Distribution - Required Files', () => {
  const requiredFiles = [
    'plugin/plugin.json',
    'plugin/hooks.json',
    'plugin/mcp_config.json',
    'plugin/hooks/hooks.json',
    'plugin/hooks/codex-hooks.json',
    'integrations/codex-hooks/hooks/codex-hooks.json',
    'integrations/codex-hooks/.codex-plugin/plugin.json',
    'plugin/hooks/qoder-hooks.json',
    'plugin/hooks/qoder-repo-hooks.json',
    'plugin/.claude-plugin/plugin.json',
    'plugin/.codex-plugin/plugin.json',
    'plugin/.qoder-plugin/plugin.json',
    'plugin/qoder.mcp.json',
    'plugin/scripts/qoder-hook-launcher.cjs',
    'plugin/.mcp.json',
    'plugin/sqlite/SessionStore.js',
    'plugin/sqlite/observations/files.js',
    'plugin/skills/mem-search/SKILL.md',
    'plugin/skills/mode-creator/SKILL.md',
    '.agents/plugins/marketplace.json',
    '.cursor-plugin/marketplace.json',
    'integrations/cursor/.cursor-plugin/plugin.json',
    'integrations/cursor/mcp.json',
    'integrations/cursor/hooks/hooks.json',
    'integrations/grok-bot/.cursor-plugin/plugin.json',
    'integrations/grok-bot/mcp.json',
    'integrations/grok-bot/skills/host-observer/SKILL.md',
  ];

  for (const filePath of requiredFiles) {
    it(`should include ${filePath}`, () => {
      const fullPath = path.join(projectRoot, filePath);
      expect(existsSync(fullPath)).toBe(true);
    });
  }
});

describe('Plugin Distribution - Antigravity CLI', () => {
  it('exposes the native manifest and fixed discovery filenames', () => {
    const manifest = readJson('plugin/plugin.json');
    expect(manifest.name).toBe('memindex');
    expect(manifest.description.length).toBeGreaterThan(0);
    expect(Object.keys(manifest).sort()).toEqual(['description', 'name']);
    expect(existsSync(path.join(projectRoot, 'plugin/skills/mem-search/SKILL.md'))).toBe(true);
  });

  it('routes native lifecycle hooks through the Antigravity adapter without SessionStart', () => {
    const hooks = readJson('plugin/hooks.json');
    expect(Object.keys(hooks)).toEqual(['memindex']);
    expect(Object.keys(hooks.memindex).sort()).toEqual([
      'PostInvocation', 'PostToolUse', 'PreInvocation', 'Stop',
    ]);
    const routes: Record<string, string> = {
      PreInvocation: 'session-init-context',
      PostToolUse: 'observation',
      PostInvocation: 'observation',
      Stop: 'summarize',
    };
    expect(hooks.memindex.PreToolUse).toBeUndefined();
    for (const [event, action] of Object.entries(routes)) {
      const entries = hooks.memindex[event];
      expect(entries).toHaveLength(1);
      const entry = event.endsWith('ToolUse') ? entries[0].hooks[0] : entries[0];
      if (event.endsWith('ToolUse')) expect(entries[0].matcher).toBe('*');
      expect(entry.type).toBe('command');
      expect(entry.timeout).toBe(event === 'PreInvocation' ? 180 : 30);
      expect(entry.command).toContain('node -e');
      // agy 1.2.7 splits hook commands on whitespace instead of using a shell.
      const argv = entry.command.split(/\s+/);
      expect(argv).toHaveLength(3);
      expect(argv.slice(0, 2)).toEqual(['node', '-e']);
      expect(() => new Function(argv[2])).not.toThrow();
      expect(entry.command).toContain('homedir');
      expect(entry.command).toContain('.gemini');
      // Without this the hook cannot restart a stopped worker on an Antigravity-only install.
      expect(entry.command).toContain('MEMINDEX_WORKER_SCRIPT_PATH');
      expect(entry.command).toContain('plugins');
      expect(entry.command).toContain('memindex');
      expect(entry.command).toContain('bun-runner.js');
      expect(entry.command).toContain('worker-service.cjs');
      expect(entry.command).toContain('hook-runner.cjs');
      expect(entry.command).toContain('antigravity-cli');
      expect(entry.command).toContain(action);
      expect(entry.command).not.toContain(projectRoot);
      expect(entry.command).not.toContain('${extensionPath}');
    }
  });

  it('discovers the MCP server at the portable native installation path', () => {
    const mcp = readJson('plugin/mcp_config.json');
    expect(Object.keys(mcp.mcpServers)).toEqual(['mcp-search']);
    const server = mcp.mcpServers['mcp-search'];
    expect(server.command).toBe('node');
    expect(server.args[0]).toBe('-e');
    expect(server.args[1]).toContain('homedir');
    expect(server.args[1]).toContain('.gemini');
    expect(server.args[1]).toContain('plugins');
    expect(server.args[1]).toContain('memindex');
    expect(server.args[1]).toContain('mcp-server.cjs');
    expect(server.args[1]).not.toContain(projectRoot);
    expect(server.args[1]).not.toContain('${extensionPath}');
  });

  it('launches the installed MCP entry even when HOME contains spaces', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'memindex agy mcp '));
    const scripts = path.join(home, '.gemini', 'config', 'plugins', 'memindex', 'scripts');
    mkdirSync(scripts, { recursive: true });
    writeFileSync(path.join(scripts, 'mcp-server.cjs'), 'console.log("AGY_MCP_ENTRY=" + __dirname);\n');
    const server = readJson('plugin/mcp_config.json').mcpServers['mcp-search'];
    const result = spawnSync(server.command, server.args, {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf-8',
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.trim()).toBe(`AGY_MCP_ENTRY=${realpathSync(scripts)}`);
  });
});

describe('Plugin Distribution - Qoder', () => {
  it('ships root and bundled manifests with the correct relative paths', () => {
    const root = readJson('.qoder-plugin/plugin.json');
    const bundled = readJson('plugin/.qoder-plugin/plugin.json');
    expect(root.hooks).toBe('./plugin/hooks/qoder-repo-hooks.json');
    expect(root.mcpServers).toBe('./plugin/qoder.mcp.json');
    expect(bundled.hooks).toBe('./hooks/qoder-hooks.json');
    expect(bundled.mcpServers).toBe('./qoder.mcp.json');
  });

  it('runs every Qoder hook through the structured hook launcher', () => {
    for (const file of ['plugin/hooks/qoder-hooks.json', 'plugin/hooks/qoder-repo-hooks.json']) {
      const entries = commandHookEntriesFrom(file);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(entry.command).toBe('node');
        expect(entry.args.join(' ')).toContain('qoder-hook-launcher.cjs');
        expect(entry.env.MEMINDEX_CODEX_HOOK).toBe('1');
      }
    }
  });

  it('routes Qoder through the compatible Codex hook adapter', () => {
    const launcher = readFileSync(
      path.join(projectRoot, 'plugin/scripts/qoder-hook-launcher.cjs'),
      'utf-8',
    );
    expect(launcher).toMatch(/["']hook["'],\s*["']codex["']/);
    expect(launcher.indexOf("version-check.js")).toBeLessThan(
      launcher.indexOf("bun-runner.js"),
    );
    expect(launcher).toMatch(/event === ["']context["']/);
  });

  it('gives first-session dependency setup enough time to complete', () => {
    for (const file of ['plugin/hooks/qoder-hooks.json', 'plugin/hooks/qoder-repo-hooks.json']) {
      const hooks = readJson(file);
      expect(hooks.hooks.SessionStart[0].hooks[0].timeout).toBe(180);
    }
  });
});

describe('Plugin Distribution - Codex Marketplace', () => {
  it('injects memory for every Codex context source, including forked threads', () => {
    const entries = readJson('integrations/codex-hooks/hooks/codex-hooks.json').hooks.SessionStart;
    expect(entries).toHaveLength(1);
    for (const source of ['startup', 'resume', 'clear', 'compact', 'fork']) {
      expect(entries[0].matcher.split('|')).toContain(source);
    }
  });

  it('points Codex at the bundled plugin root', () => {
    const marketplacePath = path.join(projectRoot, '.agents/plugins/marketplace.json');
    const marketplace = JSON.parse(readFileSync(marketplacePath, 'utf-8'));

    expect(marketplace.plugins[0].source.path).toBe('./plugin');
  });

  it('ships Codex hooks with only Codex-supported root keys', () => {
    const codexHooks = readJson('integrations/codex-hooks/hooks/codex-hooks.json');
    expect(Object.keys(codexHooks).sort()).toEqual(['hooks']);
  });

  it('re-injects Codex memory on every SessionStart source that starts a fresh context', () => {
    const codexHooks = readJson('integrations/codex-hooks/hooks/codex-hooks.json');
    const matchers = codexHooks.hooks.SessionStart.map((entry: any) => entry.matcher);

    expect(matchers).toHaveLength(1);
    for (const source of ['startup', 'resume', 'clear', 'compact']) {
      expect(matchers[0].split('|')).toContain(source);
    }
  });

  it('bounds the synchronous Codex observation hook to a short fail-open wait', () => {
    const codexHooks = readJson('integrations/codex-hooks/hooks/codex-hooks.json');
    const observation = codexHooks.hooks.PostToolUse[0].hooks[0];

    expect(observation.command).toContain('hook codex observation');
    expect(observation.timeout).toBe(5);
    expect(observation).not.toHaveProperty('async');

    for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Stop', 'PostCompact']) {
      expect(codexHooks.hooks[event][0].hooks[0]).not.toHaveProperty('async');
    }
  });

  it('sets the Codex hook marker on every Codex command', () => {
    for (const command of commandHooksFrom('integrations/codex-hooks/hooks/codex-hooks.json')) {
      expect(command).toContain('MEMINDEX_CODEX_HOOK=1');
    }
  });

  it('sets Windows Codex hook overrides without POSIX-only shell syntax', () => {
    const entries = commandHookEntriesFrom('integrations/codex-hooks/hooks/codex-hooks.json');
    const posixOnlyTokens = ['$(', '${', '[ -', 'printenv', 'export PATH', 'command -v', '2>/dev/null', 'while IFS'];

    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(typeof entry.commandWindows).toBe('string');
      expect(entry.commandWindows).toContain('node -e');
      expect(entry.commandWindows).toContain('MEMINDEX_CODEX_HOOK');
      expect(entry.commandWindows).toContain('bun-runner.js');
      expect(entry.commandWindows).toContain('hook-runner.cjs');
      expect(entry.commandWindows).toContain('plugins');
      expect(entry.commandWindows).toContain('cache');
      expect(entry.commandWindows).toContain('marketplaces');
      for (const token of posixOnlyTokens) {
        expect(entry.commandWindows).not.toContain(token);
      }
    }
  });

  it('ships a single Codex SessionStart command', () => {
    const codexHooks = readJson('integrations/codex-hooks/hooks/codex-hooks.json');
    expect(codexHooks.hooks.SessionStart[0].hooks).toHaveLength(1);
    expect(codexHooks.hooks.SessionStart[0].hooks[0].command).not.toContain('version-check.js');
    expect(codexHooks.hooks.SessionStart[0].hooks[0].commandWindows).not.toContain('version-check.js');
  });

  it('MCP launcher can recover without plugin root environment variables', () => {
    const mcpPath = path.join(projectRoot, 'plugin/.mcp.json');
    const mcp = JSON.parse(readFileSync(mcpPath, 'utf-8'));
    const command = mcp.mcpServers['mcp-search'].args.join(' ');

    expect(command).toContain('.codex/plugins/cache/memindex-local/memindex');
    expect(command).toContain('plugins/cache/memindex/memindex');
    expect(command).toContain('memindex: mcp server not found');
  });
});


describe('Plugin Distribution - Cursor Marketplace', () => {
  it('ships independent Cursor, Grok Bot and Cowork marketplace entries', () => {
    const marketplace = readJson('.cursor-plugin/marketplace.json');
    expect(marketplace.owner.name).toBe('Imogen Labs');
    expect(marketplace.plugins.map((plugin: any) => plugin.name)).toEqual([
      'memindex-cursor',
      'memindex-grok-bot',
      'memindex-cowork',
    ]);
  });

  it('wires Cursor hooks through the npx hook entrypoint', () => {
    const hooks = readJson('integrations/cursor/hooks/hooks.json');
    expect(hooks.hooks.beforeSubmitPrompt[0].command).toContain('npx -y memindex hook cursor session-init');
    expect(hooks.hooks.stop[0].command).toContain('npx -y memindex hook cursor summarize');
  });

  it('ships the shared local and remote MCP definitions for both plugins', () => {
    for (const relativePath of ['integrations/cursor/mcp.json', 'integrations/grok-bot/mcp.json']) {
      const mcp = readJson(relativePath);
      expect(mcp.mcpServers['memindex-local'].args).toEqual(['-y', 'memindex', 'mcp']);
      const expected = 'Bearer ' + '${' + 'MEMINDEX_MCP_TOKEN' + '}';
      expect(mcp.mcpServers['memindex-remote'].headers.Authorization).toBe(expected);
    }
  });
});

describe('Plugin Distribution - hooks.json Integrity', () => {
  it('should have valid JSON in hooks.json', () => {
    const hooksPath = path.join(projectRoot, 'plugin/hooks/hooks.json');
    const content = readFileSync(hooksPath, 'utf-8');
    const parsed = JSON.parse(content);
    expect(parsed.hooks).toBeDefined();
  });

  it('should reference CLAUDE_PLUGIN_ROOT in all hook commands', () => {
    for (const command of commandHooksFrom('plugin/hooks/hooks.json')) {
      expect(command).toContain('CLAUDE_PLUGIN_ROOT');
    }
  });

  it('should include CLAUDE_PLUGIN_ROOT fallback in all hook commands (#1215)', () => {
    const expectedFallbackPath = '$_C/plugins/marketplaces/memindex/plugin';

    for (const command of commandHooksFrom('plugin/hooks/hooks.json')) {
      expect(command).toContain(expectedFallbackPath);
    }
  });

  it('should try cache path before marketplaces fallback in all hook commands (#1533)', () => {
    const cachePath = '$_C/plugins/cache/memindex/memindex';
    const marketplacesPath = '$_C/plugins/marketplaces/memindex/plugin';

    for (const command of commandHooksFrom('plugin/hooks/hooks.json')) {
      expect(command).toContain(cachePath);
      expect(command.indexOf(cachePath)).toBeLessThan(command.indexOf(marketplacesPath));
    }
  });

  it('should not spawn a login shell to rebuild PATH on every Claude hook (#3190)', () => {
    for (const command of commandHooksFrom('plugin/hooks/hooks.json')) {
      expect(command).not.toContain('SHELL -lc');
    }
  });

  it('should quote NVM ls path inside export PATH (#3190)', () => {
    for (const command of commandHooksFrom('plugin/hooks/hooks.json')) {
      expect(command).toMatch(/ls "\$HOME\/\.nvm\/versions\/node"/);
      expect(command).not.toMatch(/ls \\"\$HOME\/\.nvm\/versions\/node\\"/);
    }
  });
});

describe('Plugin Distribution - Startup Root Resolution', () => {
  it('MCP startup command resolves the plugin root cross-platform (#2792)', () => {
    const command = mcpStartupCommandFrom('plugin/.mcp.json');

    expect(command).toContain('CLAUDE_CONFIG_DIR');
    expect(command).toContain('.claude');
    expect(command).toContain('CLAUDE_PLUGIN_ROOT');
    expect(command).toContain('PLUGIN_ROOT');
    expect(command).toContain('plugins/marketplaces/memindex/plugin');
    expect(command).toContain('plugins/cache/memindex/memindex');
    expect(command).toContain('mcp-server.cjs');
    expect(command).toMatch(/require\(p\.resolve\(R,'scripts',["']mcp-server\.cjs["']\)\)/);
    expect(command).not.toContain('child_process');
    expect(command).not.toContain('.spawn(');
    expect(command).not.toContain('"/scripts/mcp-server.cjs"');
    expect(command.indexOf('plugins/cache/memindex/memindex')).toBeLessThan(
      command.indexOf('plugins/marketplaces/memindex/plugin')
    );
  });

  it('Codex hook commands should have config-dir based non-empty fallbacks', () => {
    for (const command of commandHooksFrom('integrations/codex-hooks/hooks/codex-hooks.json')) {
      expect(command).toContain('${CLAUDE_CONFIG_DIR:-$HOME/.claude}');
      expect(command).toContain('export PATH=');
      expect(command).toContain('while IFS= read -r _R');
      expect(command).toContain('$_C/plugins/marketplaces/memindex/plugin');
      expect(command).toContain('$_C/plugins/cache/memindex/memindex');
      expect(command).toContain('[ -f "$_Q/scripts/');
      expect(command).toContain('command -v cygpath');
      expect(command.indexOf('$_C/plugins/cache/memindex/memindex')).toBeLessThan(
        command.indexOf('$_C/plugins/marketplaces/memindex/plugin')
      );
    }
  });

  it('Claude hook commands should have config-dir based non-empty fallbacks', () => {
    for (const command of commandHooksFrom('plugin/hooks/hooks.json')) {
      expect(command).toContain('${CLAUDE_CONFIG_DIR:-$HOME/.claude}');
      expect(command).toContain('while IFS= read -r _R');
      expect(command).toContain('$_C/plugins/marketplaces/memindex/plugin');
      expect(command).toContain('$_C/plugins/cache/memindex/memindex');
      expect(command).toContain('[ -f "$_Q/scripts/');
      expect(command).not.toContain('$HOME/.claude/plugins/');
    }
  });

  it('Claude runtime hooks fail open when plugin scripts cannot be resolved (#3412)', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cm-home-'));
    try {
      const parsed = readJson('plugin/hooks/hooks.json');
      for (const [eventName, matchers] of Object.entries(parsed.hooks ?? {})) {
        if (eventName === 'Setup') continue;
        for (const matcher of matchers as any[]) {
          for (const hook of matcher.hooks ?? []) {
            if (hook.type !== 'command') continue;
            const result = shellEval(hook.command, { HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') });
            expect(result.status).toBe(0);
            expect(result.stderr).toContain('memindex: plugin scripts not found');
          }
        }
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('Plugin Distribution - MCP launcher process (#4269)', () => {
  const { command, args } = readJson('plugin/.mcp.json').mcpServers['mcp-search'];

  function launchMcpServer(pluginRootFor: ((sandbox: string) => string) | null) {
    const sandbox = mkdtempSync(path.join(tmpdir(), 'memindex-mcp-launch-'));
    try {
      mkdirSync(path.join(sandbox, 'fixture', 'scripts'), { recursive: true });
      writeFileSync(path.join(sandbox, 'fixture', 'scripts', 'mcp-server.cjs'), 'process.stdout.write(String(process.pid));\n');
      const home = path.join(sandbox, 'home');
      const configDir = path.join(sandbox, 'claude-config');
      mkdirSync(home);
      mkdirSync(configDir);
      const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: configDir };
      delete env.CLAUDE_PLUGIN_ROOT;
      delete env.PLUGIN_ROOT;
      if (pluginRootFor) env.CLAUDE_PLUGIN_ROOT = pluginRootFor(sandbox);
      return spawnSync(command, args, { cwd: sandbox, env, encoding: 'utf-8', timeout: 20000 });
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  }

  it('runs the server inside the launcher process for an absolute plugin root', () => {
    const result = launchMcpServer(sandbox => path.join(sandbox, 'fixture'));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(String(result.pid));
  });

  it('resolves a relative plugin root against the working directory', () => {
    const result = launchMcpServer(() => './fixture');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(String(result.pid));
  });

  it('exits 1 with the not-found message when no candidate has the server', () => {
    const result = launchMcpServer(null);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('memindex: mcp server not found');
  });
});

describe('Plugin Distribution - package.json Files Field', () => {
  it('runs bug-report from the bundled distribution entry', () => {
    const packageJson = readJson('package.json');

    expect(packageJson.scripts['bug-report']).toBe('node dist/bug-report/index.js');
    expect(packageJson.files).toContain('dist');
  });

  it('should include bundled plugin entries in root package.json files field', () => {
    const packageJsonPath = path.join(projectRoot, 'package.json');
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8'));
    expect(packageJson.files).toBeDefined();
    expect(packageJson.files).toContain('plugin/.codex-plugin');
    expect(packageJson.files).toContain('plugin/.mcp.json');
    expect(packageJson.files).toContain('plugin/hooks');
    expect(packageJson.files).toContain('plugin/skills');
    expect(packageJson.files).toContain('plugin/scripts/*.cjs');
    expect(packageJson.files).toContain('plugin/sqlite');
  });

  it('npm tarball includes generated runtime entries and the Claude marketplace root manifests (#3424)', () => {
    const result = spawnSync('npm', ['pack', '--dry-run', '--json'], {
      cwd: projectRoot,
      encoding: 'utf-8',
    });

    expect(result.status).toBe(0);
    const packed = JSON.parse(result.stdout);
    const filePaths = new Set(packed[0].files.map((file: { path: string }) => file.path));

    expect(filePaths.has('dist/bug-report/index.js')).toBe(true);
    expect(filePaths.has('plugin/sqlite/SessionStore.js')).toBe(true);
    expect(filePaths.has('plugin/sqlite/observations/files.js')).toBe(true);
    expect(filePaths.has('.claude-plugin/marketplace.json')).toBe(true);
    expect(filePaths.has('.claude-plugin/plugin.json')).toBe(true);
    expect(filePaths.has('plugin/plugin.json')).toBe(true);
    expect(filePaths.has('plugin/hooks.json')).toBe(true);
    expect(filePaths.has('plugin/mcp_config.json')).toBe(true);
  });
});

describe('Plugin Distribution - Build Script Verification', () => {
  it('should verify distribution files in build-hooks.js', () => {
    const buildScriptPath = path.join(projectRoot, 'scripts/build-hooks.js');
    const content = readFileSync(buildScriptPath, 'utf-8');

    expect(content).toContain('plugin/skills/mem-search/SKILL.md');
    expect(content).toContain('plugin/hooks/hooks.json');
    expect(content).toContain('plugin/sqlite/SessionStore.js');
    expect(content).toContain('plugin/sqlite/observations/files.js');
    expect(content).toContain('plugin/.claude-plugin/plugin.json');
    expect(content).toContain('dist/bug-report/index.js');
  });
});

describe('Plugin Distribution - Setup Hook (#1547)', () => {
  it('should not reference removed setup.sh in Setup hook', () => {
    const hooksPath = path.join(projectRoot, 'plugin/hooks/hooks.json');
    const content = readFileSync(hooksPath, 'utf-8');
    expect(content).not.toContain('setup.sh');
  });

  it('should call version-check.js in the Setup hook', () => {
    const hooksPath = path.join(projectRoot, 'plugin/hooks/hooks.json');
    const parsed = JSON.parse(readFileSync(hooksPath, 'utf-8'));
    const setupHooks: any[] = parsed.hooks['Setup'] ?? [];

    const commandHooks = setupHooks.flatMap((matcher: any) =>
      (matcher.hooks ?? []).filter((h: any) => h.type === 'command')
    );

    expect(commandHooks.length).toBeGreaterThan(0);

    const versionCheckHooks = commandHooks.filter((h: any) =>
      h.command?.includes('version-check.js')
    );
    expect(versionCheckHooks.length).toBeGreaterThan(0);
  });

  it('version-check.js referenced by Setup hook should exist on disk', () => {
    const versionCheckPath = path.join(projectRoot, 'plugin/scripts/version-check.js');
    expect(existsSync(versionCheckPath)).toBe(true);
  });
});

describe('Plugin Distribution - Non-blocking bookkeeping hooks (#3206)', () => {
  it('runs observation, summarization, and SessionEnd asynchronously', () => {
    const hooksPath = path.join(projectRoot, 'plugin/hooks/hooks.json');
    const parsed = JSON.parse(readFileSync(hooksPath, 'utf-8'));

    const postToolUse = parsed.hooks.PostToolUse[0].hooks[0];
    const postToolUseFailure = parsed.hooks.PostToolUseFailure[0].hooks[0];
    const stop = parsed.hooks.Stop[0].hooks[0];
    const sessionEnd = parsed.hooks.SessionEnd[0].hooks[0];

    expect(postToolUse.command).toContain('observation');
    expect(postToolUse.async).toBe(true);
    expect(parsed.hooks.PostToolUseFailure[0].matcher).toBe('*');
    expect(postToolUseFailure.command).toContain('observation');
    expect(postToolUseFailure.async).toBe(true);
    expect(stop.command).toContain('summarize');
    expect(stop.async).toBe(true);
    expect(sessionEnd.command).toContain('session-end');
    expect(sessionEnd.async).toBe(true);
  });

  it('runs the SessionStart worker start asynchronously and keeps context and UserPromptSubmit synchronous (#3303)', () => {
    const hooksPath = path.join(projectRoot, 'plugin/hooks/hooks.json');
    const parsed = JSON.parse(readFileSync(hooksPath, 'utf-8'));

    const sessionStart = parsed.hooks.SessionStart.flatMap((group: any) => group.hooks);
    const workerStart = sessionStart.find((hook: any) => hook.command.includes('"$_P/scripts/worker-service.cjs" start'));
    const context = sessionStart.find((hook: any) => hook.command.includes(' hook claude-code context'));
    const userPromptSubmit = parsed.hooks.UserPromptSubmit[0].hooks[0];

    expect(sessionStart).toHaveLength(2);
    expect(workerStart.command).toContain(' start');
    expect(workerStart.async).toBe(true);
    expect(context.command).toContain(' hook claude-code context');
    expect(context).not.toHaveProperty('async');
    expect(userPromptSubmit.command).toContain(' hook claude-code session-init');
    expect(userPromptSubmit).not.toHaveProperty('async');
  });

  it('keeps the PreToolUse Read file-context hook synchronous so the File Read Gate can deny', () => {
    const hooksPath = path.join(projectRoot, 'plugin/hooks/hooks.json');
    const parsed = JSON.parse(readFileSync(hooksPath, 'utf-8'));

    const preToolUseGroup = parsed.hooks.PreToolUse[0];
    const fileContext = preToolUseGroup.hooks[0];

    const matcher = new RegExp(preToolUseGroup.matcher);
    for (const tool of ['Read', 'Grep', 'Glob', 'memory_search', 'memory', 'mcp__native__memory_search']) {
      expect(matcher.test(tool)).toBe(true);
    }
    expect(matcher.test('save_memory')).toBe(false);
    expect(fileContext.command).toContain(' hook claude-code file-context');
    expect(fileContext).not.toHaveProperty('async');
  });
});

const hookScript = (tail: string[]) => tail[0] === 'hook' ? 'hook-runner.cjs' : 'worker-service.cjs';
const ccTrailing = (...tail: string[]) => [
  'node', '"$_P/scripts/bun-runner.js"', `"$_P/scripts/${hookScript(tail)}"`, ...tail,
];
const claudeHook = (tail: string[], extra: Record<string, unknown> = {}) => buildShellCommand({
  host: 'claude-code', requireFile: 'bun-runner.js', requireFileSecondary: hookScript(tail),
  trailingCommand: ccTrailing(...tail), notFoundMessage: 'memindex: plugin scripts not found', failOpen: true, ...extra,
});
const codexHook = (tail: string[]) => buildShellCommand({
  host: 'codex-cli', requireFile: 'bun-runner.js', requireFileSecondary: hookScript(tail),
  trailingCommand: ccTrailing(...tail), notFoundMessage: 'memindex: plugin scripts not found',
  extraEnv: { MEMINDEX_CODEX_HOOK: '1' },
});
const codexHookPair = (tail: string[], entryOptions: Record<string, unknown> = {}) => ({
  command: codexHook(tail),
  commandWindows: buildCodexWindowsCommand(tail),
  ...entryOptions,
});

const SESSION_INIT_HOOK_TIMEOUT_SECONDS = 15;
const SESSION_INIT_HOOK_PATH = 'UserPromptSubmit.0.0';
const FILE_CONTEXT_HOOK_TIMEOUT_SECONDS = 15;
const FILE_CONTEXT_HOOK_PATH = 'PreToolUse.0.0';

type RuleAExpectation = string | { command: string; commandWindows?: string; timeout?: number };

const RULE_A_EXPECTATIONS: Record<string, Record<string, RuleAExpectation>> = {
  'plugin/hooks/hooks.json': {
    'Setup.0.0': buildShellCommand({
      host: 'claude-code-setup', requireFile: 'version-check.js',
      trailingCommand: ['node', '"$_P/scripts/version-check.js"'],
      notFoundMessage: 'memindex: version-check.js not found',
    }),
    'SessionStart.0.0': claudeHook(['start']),
    'SessionStart.1.0': claudeHook(['hook', 'claude-code', 'context']),
    'UserPromptSubmit.0.0': {
      command: claudeHook(['hook', 'claude-code', 'session-init']),
      timeout: SESSION_INIT_HOOK_TIMEOUT_SECONDS,
    },
    'PostToolUse.0.0': claudeHook(['hook', 'claude-code', 'observation']),
    'PostToolUseFailure.0.0': claudeHook(['hook', 'claude-code', 'observation']),
    'PreToolUse.0.0': {
      command: claudeHook(['hook', 'claude-code', 'file-context']),
      timeout: FILE_CONTEXT_HOOK_TIMEOUT_SECONDS,
    },
    'Stop.0.0': claudeHook(['hook', 'claude-code', 'summarize']),
    'SessionEnd.0.0': claudeHook(['hook', 'claude-code', 'session-end']),
  },
  'integrations/codex-hooks/hooks/codex-hooks.json': {
    'SessionStart.0.0': codexHookPair(['hook', 'codex', 'context']),
    'UserPromptSubmit.0.0': codexHookPair(['hook', 'codex', 'session-init']),
    'PreToolUse.0.0': codexHookPair(['hook', 'codex', 'file-context']),
    'PostToolUse.0.0': codexHookPair(
      ['hook', 'codex', 'observation'],
      { timeout: 5 },
    ),
    'Stop.0.0': codexHookPair(['hook', 'codex', 'summarize']),
    'PostCompact.0.0': codexHookPair(['hook', 'codex', 'post-compact']),
  },
};

const MCP_EXPECTED = buildShellCommand({
  host: 'mcp', requireFile: 'mcp-server.cjs',
  notFoundMessage: 'memindex: mcp server not found',
  mcpExtraCacheRoots: [
    '$HOME/.codex/plugins/cache/memindex-local/memindex',
    '$HOME/.codex/plugins/cache/memindex/memindex',
  ],
  mcpDevCandidates: ['$PWD/plugin', '$PWD'],
});

function hookEntryByPath(parsed: any, dottedPath: string): any | null {
  const [event, groupIdx, hookIdx] = dottedPath.split('.');
  return parsed.hooks?.[event]?.[Number(groupIdx)]?.hooks?.[Number(hookIdx)] ?? null;
}

function hookCommandByPath(parsed: any, dottedPath: string): string | null {
  return hookEntryByPath(parsed, dottedPath)?.command ?? null;
}

describe('Spawn-Contract Templating - Rule A generator parity', () => {
  for (const [filePath, commands] of Object.entries(RULE_A_EXPECTATIONS)) {
    for (const [dottedPath, expected] of Object.entries(commands)) {
      it(`${filePath} [${dottedPath}] equals buildShellCommand output`, () => {
        const parsed = readJson(filePath);
        const entry = hookEntryByPath(parsed, dottedPath);
        const expectedCommand = typeof expected === 'string' ? expected : expected.command;
        expect(entry?.command ?? null).toBe(expectedCommand);
        if (typeof expected !== 'string' && expected.commandWindows !== undefined) {
          expect(entry?.commandWindows ?? null).toBe(expected.commandWindows);
        }
        if (typeof expected !== 'string' && expected.timeout !== undefined) {
          expect(entry?.timeout ?? null).toBe(expected.timeout);
        }
      });
    }
  }

  it('plugin/.mcp.json mcp-search command equals buildShellCommand output', () => {
    const parsed = readJson('plugin/.mcp.json');
    expect(parsed.mcpServers['mcp-search'].args[1]).toBe(MCP_EXPECTED);
  });

  it('bounds the Claude Code UserPromptSubmit hook below the legacy 60 second stall (#3434)', () => {
    const parsed = readJson('plugin/hooks/hooks.json');
    expect(hookEntryByPath(parsed, SESSION_INIT_HOOK_PATH)?.timeout).toBe(SESSION_INIT_HOOK_TIMEOUT_SECONDS);
    expect(HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX).toBeLessThan(SESSION_INIT_HOOK_TIMEOUT_SECONDS * 1000);
    const codex = readJson('integrations/codex-hooks/hooks/codex-hooks.json');
    expect(hookEntryByPath(codex, SESSION_INIT_HOOK_PATH)?.timeout).toBeGreaterThan(
      (HOOK_TIMEOUTS.POST_SPAWN_WAIT + 2_000) / 1000,
    );
  });

  it('bounds the synchronous Claude Code PreToolUse Read hook below the legacy 60 second stall', () => {
    const parsed = readJson('plugin/hooks/hooks.json');
    const timeoutSeconds = hookEntryByPath(parsed, FILE_CONTEXT_HOOK_PATH)?.timeout;
    expect(timeoutSeconds).toBe(FILE_CONTEXT_HOOK_TIMEOUT_SECONDS);
    expect(timeoutSeconds).toBeGreaterThan(FILE_CONTEXT_WORKER_BUDGET_MS / 1000 + 5);
  });

  it('never leaks a raw ${CLAUDE_PLUGIN_ROOT} into the resolved trailing command', () => {
    const shCommands = Object.values(RULE_A_EXPECTATIONS).flatMap((c) =>
      Object.values(c).map((expectation) =>
        typeof expectation === 'string' ? expectation : expectation.command
      )
    );
    for (const command of shCommands) {
      expect(command).not.toMatch(/\$\{CLAUDE_PLUGIN_ROOT\}(?!:-)/);
      expect(command).toContain('_E="${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-}}"');
    }
    expect(MCP_EXPECTED).not.toContain('${CLAUDE_PLUGIN_ROOT}');
    expect(MCP_EXPECTED).toContain('process.env.CLAUDE_PLUGIN_ROOT');
    expect(MCP_EXPECTED).toContain('process.env.PLUGIN_ROOT');
  });
});

describe('Spawn-Contract Templating - Rule A shell resolution matrix', () => {
  function writeProbeScripts(root: string): void {
    mkdirSync(path.join(root, 'scripts'), { recursive: true });
    for (const file of ['version-check.js', 'bun-runner.js', 'worker-service.cjs', 'hook-runner.cjs']) {
      writeFileSync(path.join(root, 'scripts', file),
        "console.log('RESOLVED=' + require('path').dirname(__dirname));\n");
    }
  }

  const claudeCommands = () => {
    const parsed = readJson('plugin/hooks/hooks.json');
    return Object.entries(RULE_A_EXPECTATIONS['plugin/hooks/hooks.json']).map(
      ([dottedPath]) => ({ dottedPath, command: hookCommandByPath(parsed, dottedPath)! })
    );
  };

  it('resolves _P from CLAUDE_PLUGIN_ROOT when the env var points at a valid root', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cm-root-'));
    writeProbeScripts(root);
    try {
      for (const { command } of claudeCommands()) {
        const { stdout } = shellEval(command, {
          CLAUDE_PLUGIN_ROOT: root,
          HOME: mkdtempSync(path.join(tmpdir(), 'cm-home-')),
        });
        expectResolvedPath(stdout, root);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves a valid CLAUDE_PLUGIN_ROOT without scanning the plugin cache (#3449, #4121)', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cm-root-'));
    const home = mkdtempSync(path.join(tmpdir(), 'cm-home-'));
    const shimBin = mkdtempSync(path.join(tmpdir(), 'cm-bin-'));
    const cacheScanMarker = path.join(home, 'cache-scan-ran');
    mkdirSync(path.join(root, 'scripts'), { recursive: true });
    mkdirSync(path.join(root, 'node_modules', 'zod'), { recursive: true });
    writeProbeScripts(root);
    writeFileSync(
      path.join(shimBin, 'sort'),
      '#!/bin/sh\n[ "$1" = "-r" ] && printf touched > "$CACHE_SCAN_MARKER"\ncat\n',
    );
    chmodSync(path.join(shimBin, 'sort'), 0o755);

    const codexHooks = readJson('integrations/codex-hooks/hooks/codex-hooks.json');
    const codexCommands = Object.keys(RULE_A_EXPECTATIONS['integrations/codex-hooks/hooks/codex-hooks.json']).map(
      (dottedPath) => ({ dottedPath, command: hookCommandByPath(codexHooks, dottedPath)! }),
    );

    try {
      for (const { dottedPath, command } of [...claudeCommands(), ...codexCommands]) {
        rmSync(cacheScanMarker, { force: true });
        const { status, stdout } = shellEval(command, {
          CLAUDE_PLUGIN_ROOT: root,
          HOME: home,
          CACHE_SCAN_MARKER: posixPath(cacheScanMarker),
          PATH: `${shimBin}${path.delimiter}${process.env.PATH ?? ''}`,
        });
        expect({ dottedPath, status }).toEqual({ dottedPath, status: 0 });
        expectResolvedPath(stdout, root);
        expect({ dottedPath, cacheScanned: existsSync(cacheScanMarker) }).toEqual({ dottedPath, cacheScanned: false });
      }

      rmSync(cacheScanMarker, { force: true });
      const [{ command: sessionStartCommand }] = claudeCommands().filter(
        ({ dottedPath }) => dottedPath === 'SessionStart.1.0',
      );
      shellEval(sessionStartCommand, {
        CLAUDE_PLUGIN_ROOT: path.join(home, 'not-a-plugin-root'),
        HOME: home,
        CACHE_SCAN_MARKER: posixPath(cacheScanMarker),
        PATH: `${shimBin}${path.delimiter}${process.env.PATH ?? ''}`,
      });
      expect(existsSync(cacheScanMarker)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
      rmSync(shimBin, { recursive: true, force: true });
    }
  });

  it('resolves _P from the cache directory when CLAUDE_PLUGIN_ROOT is unset', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cm-home-'));
    const cacheRoot = path.join(home, '.claude', 'plugins','cache','memindex','memindex', '99.0.0');
    writeProbeScripts(cacheRoot);
    try {
      for (const { command } of claudeCommands()) {
        const { stdout } = shellEval(command, { HOME: home });
        expectResolvedPath(stdout, cacheRoot);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('prefers the highest cache version over the newest mtime and skips .orphaned_at dirs (2026-07-22 restart storm)', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cm-home-'));
    const cacheBase = path.join(home, '.claude', 'plugins','cache','memindex','memindex');
    const makeVersion = (version: string) => {
      const root = path.join(cacheBase, version);
      mkdirSync(path.join(root, 'scripts'), { recursive: true });
      writeProbeScripts(root);
      return root;
    };
    const oldRoot = makeVersion('13.11.0');
    writeFileSync(path.join(oldRoot, '.orphaned_at'), String(Date.now()));
    const newRoot = makeVersion('13.12.0');
    const past = new Date(Date.now() - 600_000);
    utimesSync(newRoot, past, past);
    try {
      for (const { command } of claudeCommands()) {
        const { status, stdout } = shellEval(command, { HOME: home });
        expect(status).toBe(0);
        expectResolvedPath(stdout, newRoot);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps Setup fail-loud while runtime hooks fail open when no candidate exists', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cm-empty-'));
    try {
      const parsed = readJson('plugin/hooks/hooks.json');
      const setupCommand = hookCommandByPath(parsed, 'Setup.0.0')!;
      const setupResult = shellEval(setupCommand, { HOME: home });
      expect(setupResult.status).not.toBe(0);
      expect(setupResult.stderr).toMatch(/memindex: .* not found/);

      const runtimeCommand = hookCommandByPath(parsed, 'UserPromptSubmit.0.0')!;
      const runtimeResult = shellEval(runtimeCommand, { HOME: home });
      expect(runtimeResult.status).toBe(0);
      expect(runtimeResult.stderr).toMatch(/memindex: .* not found/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps runtime hooks fail-open when the resolved command exits non-zero (#3412)', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cm-command-fail-'));
    const pluginRoot = path.join(home, '.claude', 'plugins','cache','memindex','memindex', '99.0.0');
    mkdirSync(path.join(pluginRoot, 'scripts'), { recursive: true });
    writeFileSync(path.join(pluginRoot, 'scripts', 'bun-runner.js'), 'process.exit(7);\n');
    writeFileSync(path.join(pluginRoot, 'scripts', 'worker-service.cjs'), '');
    writeFileSync(path.join(pluginRoot, 'scripts', 'hook-runner.cjs'), '');

    try {
      const parsed = readJson('plugin/hooks/hooks.json');
      const runtimeCommand = hookCommandByPath(parsed, 'UserPromptSubmit.0.0')!;
      const runtimeResult = shellEval(runtimeCommand, { HOME: home });

      expect(runtimeResult.status).toBe(0);
      expect(runtimeResult.stderr).toContain('memindex: hook command failed (exit 7)');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('prepends the highest NVM node bin to PATH without login shell (#3190)', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'cm-nvm-only-'));
    installFakeNvmNode(home, '18.20.0');
    const newestBin = installFakeNvmNode(home, '20.11.0');
    const root = path.join(home, 'plugin');
    writeProbeScripts(root);
    const command = hookCommandByPath(readJson('plugin/hooks/hooks.json'), 'Setup.0.0')!;
    try {
      const { status, stdout } = shellEval(command, {
        CLAUDE_PLUGIN_ROOT: root,
        HOME: home,
        PATH: '/usr/bin:/bin',
      });
      expect(status).toBe(0);
      expect(stdout).toContain(`NODE=${path.join(newestBin, 'node')}`);
      expect(stdout).toContain(`PATH=${newestBin}:`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('Spawn-Contract Templating - Rule B installers bake absolute paths', () => {
  const installerFiles = [
    'src/services/integrations/CursorHooksInstaller.ts',
    'src/services/integrations/WindsurfHooksInstaller.ts',
    'src/services/integrations/McpIntegrations.ts',
    'src/services/integrations/AntigravityCliHooksInstaller.ts',
  ];

  for (const file of installerFiles) {
    it(`${file} emits no raw \${CLAUDE_PLUGIN_ROOT} placeholder`, () => {
      const content = readFileSync(path.join(projectRoot, file), 'utf-8');
      expect(content).not.toMatch(/\$\{CLAUDE_PLUGIN_ROOT\}/);
    });
  }

  it('install-paths.ts centralizes the Rule B helpers', () => {
    const content = readFileSync(
      path.join(projectRoot, 'src/services/integrations/install-paths.ts'),
      'utf-8',
    );
    for (const name of [
      'getMcpServerAbsolutePath',
      'getWorkerServiceAbsolutePath',
      'getBunAbsolutePath',
      'getNodeAbsolutePath',
      'getPluginRootAbsolutePath',
    ]) {
      expect(content).toContain(`export function ${name}`);
    }
  });
});
