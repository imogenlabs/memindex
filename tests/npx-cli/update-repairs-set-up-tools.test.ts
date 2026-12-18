import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { getNodeAbsolutePath } from '../../src/services/integrations/install-paths.js';

const REPO = path.resolve(import.meta.dir, '../..');
const INSTALL = path.join(REPO, 'src/npx-cli/commands/install.ts');
const REPAIR = path.join(REPO, 'src/npx-cli/install/set-up-integrations.ts');
const MIGRATE = path.join(REPO, 'src/npx-cli/install/migrate-hook-commands.ts');
const KIMI = path.join(REPO, 'src/services/integrations/KimiHooksInstaller.ts');

// Every tool update can repair. Windsurf is repaired by update's hook step.
const TOOLS = ['cursor', 'windsurf', 'antigravity', 'kimi', 'devin', 'muse', 'grok', 'copilot-cli',
  'hermes', 'pi', 'omp', 'openclaw', 'goose', 'warp', 'codex-cli'];

let root: string;
let home: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'update-repairs-'));
  home = path.join(root, 'home');
  mkdirSync(home, { recursive: true });
});
afterEach(() => { removeTree(root, tmpdir()); });

/** Runs a script in a child whose HOME and every tool home are inside the throwaway folder. */
function runChild(script: string, cwd: string = root): any {
  const file = path.join(root, `child-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(file, script);
  const child = spawnSync(process.execPath, [file], {
    cwd, encoding: 'utf8', timeout: 180_000,
    env: {
      ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      XDG_CONFIG_HOME: path.join(home, '.config'), MEMINDEX_DATA_DIR: path.join(home, '.memindex'),
      CODEX_HOME: '', GROK_HOME: '', HERMES_HOME: '', COPILOT_HOME: '', KIMI_CODE_HOME: '', PI_CODING_AGENT_DIR: '',
      PI_CONFIG_DIR: '', OPENCLAW_HOME: '', OPENCLAW_CONFIG_DIR: '', GEMINI_CLI_HOME: '', CLAUDE_PLUGIN_ROOT: '',
      PLUGIN_ROOT: '', MEMINDEX_DEV_HOOK_SOURCE: '0', MEMINDEX_WORKER_SCRIPT_PATH: '', T3CODE_HOME: '',
      MEMINDEX_T3CODE_SETTINGS_PATH: '',
      PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
    },
  });
  if (child.status !== 0) throw new Error(`child failed (${child.status}): ${child.stderr}\n${child.stdout.slice(-4000)}`);
  const line = child.stdout.split('\n').find(l => l.startsWith('@@'));
  if (!line) throw new Error(`no result line: ${child.stdout.slice(-4000)}`);
  return JSON.parse(line.slice(2));
}

/** A fake `codex` on PATH that records its calls and, like Codex, keeps one copy of the plugin per version. */
function fakeCodex(version: string): string {
  const bin = path.join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const calls = path.join(root, 'codex-calls.txt');
  writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
echo "$*" >> ${JSON.stringify(calls)}
case "$*" in
  --version) echo "codex-cli 0.177.3" ;;
  "plugin add"*) mkdir -p "$HOME/.codex/plugins/cache/memindex-local/memindex/$(cat ${JSON.stringify(path.join(root, 'release'))})" ;;
  "plugin list"*) echo '{"installed":[{"pluginId":"memindex@memindex-local","installed":true}]}' ;;
esac
exit 0
`);
  chmodSync(path.join(bin, 'codex'), 0o755);
  writeFileSync(path.join(root, 'release'), version);
  return calls;
}

/** Helpers every child uses: the marketplace folder of a release, snapshots, and a check of every MemIndex path. */
const SETUP = `
  import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync, cpSync } from 'node:fs';
  import { join } from 'node:path';
  import { createHash } from 'node:crypto';
  const repo = ${JSON.stringify(REPO)};
  const home = process.env.HOME;
  const claude = process.env.CLAUDE_CONFIG_DIR;
  const market = join(claude, 'plugins', 'marketplaces', 'memindex');
  const writeRelease = (dir, version, complete) => {
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    for (const s of ['mcp-server.cjs', 'hook-runner.cjs', 'worker-service.cjs']) writeFileSync(join(dir, 'scripts', s), '// ' + version + '\\n');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'memindex-plugin', dependencies: { 'fixture-dep': '1.0.0' } }));
    for (const m of ['.claude-plugin', '.codex-plugin']) { mkdirSync(join(dir, m), { recursive: true }); writeFileSync(join(dir, m, 'plugin.json'), JSON.stringify({ name: 'memindex', version })); }
    if (complete) { mkdirSync(join(dir, 'node_modules', 'fixture-dep'), { recursive: true }); writeFileSync(join(dir, 'node_modules', 'fixture-dep', 'package.json'), '{}'); }
  };
  const files = () => { const out = []; const walk = d => { if (!existsSync(d)) return; for (const n of readdirSync(d)) { const p = join(d, n); const s = statSync(p, { throwIfNoEntry: false }); if (!s) continue; if (s.isDirectory()) { if (p !== claude && p !== join(home, '.memindex') && p !== join(home, 'Library')) walk(p); } else out.push(p); } }; walk(home); return out; };
  const snapshot = () => Object.fromEntries(files().map(f => [f.slice(home.length), createHash('sha256').update(readFileSync(f)).digest('hex')]));
  // Every MemIndex script any tool names must exist, outside a version folder, not behind a Cellar runtime.
  const brokenPaths = () => files().filter(f => /\\.(?:json|toml|ya?ml|ts)$/.test(f) && !f.endsWith('.memindex-install.json')).flatMap(f => {
    const content = readFileSync(f, 'utf8');
    const scripts = (content.match(/\\/[^"'\\s,\\]]*?\\/scripts\\/(?:mcp-server|hook-runner|worker-service)\\.cjs/g) ?? []).filter(s => s.includes('memindex'));
    return scripts.filter(s => !existsSync(s) || s.includes('/cache/memindex/memindex/')).map(s => f.slice(home.length) + ' -> ' + s)
      .concat(scripts.length && /\\/Cellar\\/(?:node|bun)\\//.test(content) ? [f.slice(home.length) + ' -> Cellar runtime'] : []);
  });
  const captured = [];
  const realLog = console.log;
  const capture = async (fn) => { captured.length = 0; console.log = (...a) => { captured.push(a.join(' ')); }; try { return await fn(); } finally { console.log = realLog; } };
`;

describe.skipIf(process.platform === 'win32')('npx memindex update repairs every tool already set up', () => {
  it('repairs each out-of-date tool after the new release is in place, leaves current ones and the project folder alone, and a second update changes nothing', () => {
    const calls = fakeCodex('1.8.2');
    const project = path.join(root, 'project');
    mkdirSync(project, { recursive: true });
    const result = runChild(`${SETUP}
      // 1. The old install: only the 1.8.2 version folder is complete, so every tool was pointed at it.
      const cache = join(claude, 'plugins', 'cache', 'memindex', 'memindex', '1.8.2');
      writeRelease(join(market, 'plugin'), '1.8.2', false);
      writeRelease(cache, '1.8.2', true);
      cpSync(join(repo, 'integrations'), join(market, 'integrations'), { recursive: true });
      for (const f of ['.agents/plugins/marketplace.json', 'plugin/.mcp.json', 'plugin/hooks/codex-hooks.json', 'plugin/skills/mem-search/SKILL.md', 'LICENSE', 'NOTICE']) {
        mkdirSync(join(market, f, '..'), { recursive: true }); cpSync(join(repo, f), join(market, f));
      }
      mkdirSync(join(market, 'dist', 'pi-extension'), { recursive: true });
      writeFileSync(join(market, 'dist', 'pi-extension', 'index.js'), 'export default () => {}; // 1.8.2\\n');
      for (const [name, from] of [['LICENSE.txt', 'integrations/pi/THIRD-PARTY-LICENSE.txt'], ['UPSTREAM-LICENSE.txt', 'LICENSE'], ['UPSTREAM-NOTICE.txt', 'NOTICE'], ['TYPEBOX-LICENSE.txt', 'integrations/pi/TYPEBOX-LICENSE.txt'], ['TYPEBOX-PROVENANCE.json', 'integrations/pi/TYPEBOX-PROVENANCE.json']]) cpSync(join(repo, from), join(market, 'dist', 'pi-extension', name));
      mkdirSync(join(market, 'integrations', 'openclaw', 'dist'), { recursive: true });
      writeFileSync(join(market, 'integrations', 'openclaw', 'dist', 'index.js'), 'export default {};\\n');
      mkdirSync(join(home, '.warp'), { recursive: true });
      mkdirSync(join(home, '.codex'), { recursive: true });
      writeFileSync(join(home, '.codex', 'config.toml'), '[plugins."someone-else@market"]\\nenabled = true\\n');

      const { makeIDETask, repairOutOfDateTools, resolveUnconfiguredUpdateIDEs } = await import(${JSON.stringify(INSTALL)});
      const { migrateInstalledHookCommands } = await import(${JSON.stringify(MIGRATE)});
      const installFailures = [];
      for (const id of ${JSON.stringify(TOOLS)}) { const s = { warnings: [], failedIDEs: [] }; await makeIDETask(id, s).task(() => {}); if (s.failedIDEs.length) installFailures.push(id); }
      const brokenBefore = brokenPaths().length;
      for (const f of ['.github', 'WARP.md', '.windsurf']) rmSync(join(process.cwd(), f), { recursive: true, force: true });

      // 2. The update copies in 1.8.10 (complete, Pi's file changed) and Claude Code drops the 1.8.2
      //    folder. Then the hook step runs, then the same repair step the real update runs.
      rmSync(cache, { recursive: true, force: true });
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      writeFileSync(join(market, 'dist', 'pi-extension', 'index.js'), 'export default () => {}; // 1.8.10\\n');
      writeFileSync(${JSON.stringify(path.join(root, 'release'))}, '1.8.10');
      const selected = resolveUnconfiguredUpdateIDEs();
      const update = async () => {
        migrateInstalledHookCommands({ hookScriptPath: join(market, 'plugin', 'scripts', 'hook-runner.cjs') });
        const summary = { warnings: [], failedIDEs: [] };
        const repaired = await capture(() => repairOutOfDateTools(summary));
        return { repaired, warnings: summary.warnings.map(w => w.component), failed: summary.failedIDEs, printed: [...captured] };
      };
      const codexBefore = readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').length;
      const first = await update();
      const codexInUpdate = readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').slice(codexBefore);
      const afterFirst = snapshot();
      const brokenAfter = brokenPaths();
      const second = await update();
      const afterSecond = snapshot();
      const changedBySecond = Object.keys(afterSecond).filter(f => afterSecond[f] !== afterFirst[f]);
      const projectFiles = ['.github', 'WARP.md', '.windsurf'].filter(f => existsSync(join(process.cwd(), f)));
      console.log('@@' + JSON.stringify({ installFailures, brokenBefore, selected, first, brokenAfter, second, changedBySecond, codexInUpdate, projectFiles }));
    `, project);

    expect(result.installFailures).toEqual([]);
    expect(result.brokenBefore).toBeGreaterThan(10);
    // Update itself still selects only Claude Code (and OpenCode when present); the other tools are repaired after.
    expect(result.selected).toEqual(['claude-code']);
    expect([...result.first.repaired].sort()).toEqual(
      ['antigravity', 'codex-cli', 'copilot-cli', 'cursor', 'devin', 'goose', 'grok', 'hermes', 'kimi', 'muse', 'pi', 'warp'].sort());
    // omp and OpenClaw copies already match the release: not copied again, not listed (AC9). Hermes is
    // listed because its config.yaml named the deleted 1.8.2 folder, though its copy is current.
    expect(result.first.printed.find((l: string) => l.includes('Repairing MemIndex'))).toBe(
      '  Repairing MemIndex in 12 other tools still set up for an older copy: Cursor, Antigravity, Kimi Code, Devin, Copilot CLI, Warp, Muse Code, Grok Build, Goose, Hermes Agent, Pi, Codex CLI');
    expect(result.first.warnings).toEqual([]);
    expect(result.first.failed).toEqual([]);
    expect(result.brokenAfter).toEqual([]);
    expect(result.codexInUpdate).toContain('plugin add memindex@memindex-local');
    expect(result.projectFiles).toEqual([]);
    expect(result.second.repaired).toEqual([]);
    expect(result.second.printed.some((l: string) => l.includes('Repairing'))).toBe(false);
    expect(result.changedBySecond.filter((f: string) => !f.endsWith('codex-calls.txt'))).toEqual([]);
  }, 180_000);

  it('changes only the broken path: comments, a switched-off server, its env and a search-only setup stay as they were', () => {
    const stale = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
    const cursor = path.join(home, '.cursor', 'mcp.json');
    const antigravity = path.join(home, '.gemini', 'config', 'mcp_config.json');
    mkdirSync(path.dirname(cursor), { recursive: true });
    mkdirSync(path.dirname(antigravity), { recursive: true });
    const cursorBefore = `{
  // my servers
  "mcpServers": {
    "memindex": { "command": "node", "args": [${JSON.stringify(stale)}], "env": { "MINE": "1" }, "disabled": true },
    "other": { "command": "npx", "args": ["someone-else"] }
  },
  "mySetting": true
}
`;
    writeFileSync(cursor, cursorBefore);
    writeFileSync(antigravity, `{ /* search only */ "mcpServers": { "memindex": { "command": "node", "args": [${JSON.stringify(stale)}] } } }\n`);
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const summary = { warnings: [], failedIDEs: [] };
      const repaired = await capture(() => repairOutOfDateTools(summary));
      console.log('@@' + JSON.stringify({ repaired, warnings: summary.warnings.length, printed: captured }));
    `);
    const server = path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    expect(result.repaired).toEqual(['cursor', 'antigravity']);
    expect(result.warnings).toBe(0);
    expect(result.printed).toContain('  Cursor: search setting repaired');
    const cursorAfter = readFileSync(cursor, 'utf8');
    // Only the stale path changed: same text once the new path is put back to the old one.
    expect(cursorAfter.replace(/\[\s*"[^"]*mcp-server\.cjs"\s*\]/, `[${JSON.stringify(stale)}]`)).toBe(cursorBefore);
    expect(cursorAfter).toContain(JSON.stringify(server));
    const antigravityAfter = readFileSync(antigravity, 'utf8');
    expect(antigravityAfter).toContain('/* search only */');
    expect(antigravityAfter).toContain(JSON.stringify(server));
    // A search-only setup gains no hooks and no second Antigravity settings file.
    expect(existsSync(path.join(home, '.cursor', 'hooks.json'))).toBe(false);
    expect(existsSync(path.join(home, '.gemini', 'config', 'hooks.json'))).toBe(false);
    expect(existsSync(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'))).toBe(false);
  }, 60_000);

  it('reports a tool it may not change as a warning with its fix, and repairs the rest', () => {
    const stale = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
    mkdirSync(path.join(home, '.warp'), { recursive: true });
    mkdirSync(path.join(home, '.cursor'), { recursive: true });
    writeFileSync(path.join(home, '.warp', '.mcp.json'), JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale] } } }));
    writeFileSync(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale] } } }));
    chmodSync(path.join(home, '.warp', '.mcp.json'), 0o444);
    chmodSync(path.join(home, '.warp'), 0o555);
    try {
      const result = runChild(`${SETUP}
        writeRelease(join(market, 'plugin'), '1.8.10', true);
        const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
        const summary = { warnings: [], failedIDEs: [] };
        const repaired = await capture(() => repairOutOfDateTools(summary));
        console.log('@@' + JSON.stringify({ repaired, failed: summary.failedIDEs, warnings: summary.warnings.map(w => [w.component, w.remediation]) }));
      `);
      expect(result.repaired).toEqual(['cursor']);
      expect(result.failed).toEqual([]);
      expect(result.warnings).toEqual([['Warp', 'Run: npx memindex install --ide warp']]);
    } finally {
      chmodSync(path.join(home, '.warp'), 0o755);
      chmodSync(path.join(home, '.warp', '.mcp.json'), 0o644);
    }
  }, 60_000);

  it('leaves a home where no tool has MemIndex untouched', () => {
    const files: Record<string, string> = {
      '.cursor/mcp.json': JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['/opt/other/scripts/mcp-server.cjs'] } } }),
      '.gemini/config/mcp_config.json': JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['x'] } } }),
      '.warp/.mcp.json': JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['x'] } } }),
      '.codex/config.toml': '[plugins."memindex@memindex-local"]\nenabled = false\n',
      '.kimi-code/mcp.json': JSON.stringify({ mcpServers: { 'mcp-search': { command: 'npx', args: ['their-search'] } } }),
      '.config/goose/config.yaml': 'extensions:\n  other: {}\n',
    };
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
      writeFileSync(path.join(home, rel), text);
    }
    const result = runChild(`
      const m = await import(${JSON.stringify(REPAIR)});
      console.log('@@' + JSON.stringify({ present: m.detectSetUpIntegrations(), repair: m.detectIntegrationsNeedingRepair() }));
    `);
    expect(result).toEqual({ present: [], repair: [] });
    for (const [rel, text] of Object.entries(files)) expect(readFileSync(path.join(home, rel), 'utf8')).toBe(text);
  }, 60_000);

  it('decides from MemIndex entries only: someone else\'s missing server and a current path with a space do not trigger a repair', () => {
    const plugin = path.join(home, 'My Stuff', 'memindex', 'plugin', 'scripts', 'mcp-server.cjs');
    mkdirSync(path.dirname(plugin), { recursive: true });
    writeFileSync(plugin, '');
    mkdirSync(path.join(home, '.cursor'), { recursive: true });
    writeFileSync(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: {
      memindex: { command: 'node', args: [plugin] },
      other: { command: 'node', args: ['/opt/other/scripts/mcp-server.cjs'] },
    } }));
    const goose = path.join(home, '.config', 'goose', 'config.yaml');
    mkdirSync(path.dirname(goose), { recursive: true });
    writeFileSync(goose, `mcpServers:\n  memindex:\n    command: node\n    args:\n      - "${plugin}"\n`);
    const result = runChild(`
      const m = await import(${JSON.stringify(REPAIR)});
      console.log('@@' + JSON.stringify({ present: m.detectSetUpIntegrations(), repair: m.detectIntegrationsNeedingRepair() }));
    `);
    expect(result.present).toEqual(['cursor', 'goose']);
    expect(result.repair).toEqual([]);
  }, 60_000);

  it('finds a T3 Code home whose Codex copy is out of date, and leaves the normal Codex home to the Codex step', () => {
    const t3Codex = path.join(home, 't3-codex');
    mkdirSync(t3Codex, { recursive: true });
    writeFileSync(path.join(t3Codex, 'config.toml'), '[plugins."memindex@memindex-local"]\nenabled = true\n');
    const settings = path.join(home, '.t3', 'userdata', 'settings.json');
    mkdirSync(path.dirname(settings), { recursive: true });
    writeFileSync(settings, JSON.stringify({ providerInstances: {
      mine: { driver: 'codex', config: { homePath: t3Codex } },
      normal: { driver: 'codex', config: { homePath: path.join(home, '.codex') } },
    } }));
    mkdirSync(path.join(home, '.codex'), { recursive: true });
    writeFileSync(path.join(home, '.codex', 'config.toml'), '[plugins."memindex@memindex-local"]\nenabled = true\n');
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      mkdirSync(join(home, '.codex', 'plugins', 'cache', 'memindex-local', 'memindex', '1.8.10'), { recursive: true });
      const m = await import(${JSON.stringify(REPAIR)});
      const before = m.findOutOfDateTools();
      mkdirSync(join(${JSON.stringify(t3Codex)}, 'plugins', 'cache', 'memindex-local', 'memindex', '1.8.10'), { recursive: true });
      console.log('@@' + JSON.stringify({ before, after: m.findOutOfDateTools() }));
    `);
    expect(result.before.setup).toEqual(['t3code']);
    expect(result.after.setup).toEqual([]);
  }, 60_000);
});

describe('settings written on Windows', () => {
  it('recognizes and repairs a doubled-backslash path into a version folder, on every platform', () => {
    const cursor = path.join(home, '.cursor', 'mcp.json');
    mkdirSync(path.dirname(cursor), { recursive: true });
    const windowsStale = 'C:\\Users\\me\\.claude\\plugins\\cache\\memindex\\memindex\\1.8.2\\scripts\\mcp-server.cjs';
    writeFileSync(cursor, JSON.stringify({ mcpServers: { memindex: { command: 'node.exe', args: [windowsStale] } } }, null, 2));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      const repair = m.detectIntegrationsNeedingRepair();
      const changed = m.repairSettingsInPlace('cursor');
      console.log('@@' + JSON.stringify({ repair, changed: changed.length, isStale: m.isStaleScript(${JSON.stringify(windowsStale)}), owned: m.isMemIndexScript(${JSON.stringify(windowsStale)}) }));
    `);
    expect(result).toEqual({ repair: ['cursor'], changed: 1, isStale: true, owned: true });
    const args = JSON.parse(readFileSync(cursor, 'utf8')).mcpServers.memindex.args;
    expect(args).toEqual([path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs')]);
  }, 60_000);

  it('reads a YAML settings file with a doubled-backslash Windows path', () => {
    const goose = path.join(home, '.config', 'goose', 'config.yaml');
    mkdirSync(path.dirname(goose), { recursive: true });
    writeFileSync(goose, 'mcpServers:\n  memindex:\n    args:\n      - "C:\\\\Users\\\\me\\\\.claude\\\\plugins\\\\cache\\\\memindex\\\\memindex\\\\1.8.2\\\\scripts\\\\mcp-server.cjs"\n');
    const result = runChild(`
      const m = await import(${JSON.stringify(REPAIR)});
      console.log('@@' + JSON.stringify(m.settingsFileIsStale(${JSON.stringify(goose)})));
    `);
    expect(result).toBe(true);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('Kimi', () => {
  it('keeps an mcp-search server that is not MemIndex and rewrites one that is', () => {
    const plugin = path.join(home, '.claude', 'plugins', 'marketplaces', 'memindex', 'plugin');
    mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
    writeFileSync(path.join(plugin, 'scripts', 'mcp-server.cjs'), '');
    writeFileSync(path.join(plugin, 'package.json'), '{}');
    const mcp = path.join(home, '.kimi-code', 'mcp.json');
    mkdirSync(path.dirname(mcp), { recursive: true });
    const theirs = { command: 'npx', args: ['their-search'] };
    writeFileSync(mcp, JSON.stringify({ mcpServers: { 'mcp-search': theirs } }));
    runChild(`const k = await import(${JSON.stringify(KIMI)}); console.log('@@' + k.configureKimiMcp());`);
    expect(JSON.parse(readFileSync(mcp, 'utf8')).mcpServers['mcp-search']).toEqual(theirs);

    const stale = path.join(home, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.8.2', 'scripts', 'mcp-server.cjs');
    writeFileSync(mcp, JSON.stringify({ mcpServers: { 'mcp-search': { type: 'stdio', command: 'node', args: [stale] } } }));
    runChild(`const k = await import(${JSON.stringify(KIMI)}); console.log('@@' + k.configureKimiMcp());`);
    expect(JSON.parse(readFileSync(mcp, 'utf8')).mcpServers['mcp-search'].args).toEqual([path.join(plugin, 'scripts', 'mcp-server.cjs')]);
  }, 60_000);
});

describe('npx memindex doctor', () => {
  it('names each other tool still set up for an older copy, with the fix, and says ok when there is none', async () => {
    const { otherToolsCheck } = await import(path.join(REPO, 'src/npx-cli/commands/doctor.ts'));
    const labels = [{ id: 'codex-cli', label: 'Codex CLI' }, { id: 'antigravity', label: 'Antigravity' }];
    expect(otherToolsCheck(['codex-cli', 'antigravity'], labels)).toEqual({
      name: 'Other agent tools', status: 'warn', required: false,
      detail: 'Codex CLI, Antigravity are still set up for an older copy of MemIndex, so memory may not work there. Fix: npx memindex@latest update',
    });
    expect(otherToolsCheck(['antigravity'], labels).detail).toStartWith('Antigravity is still set up');
    expect(otherToolsCheck([], labels)).toEqual({ name: 'Other agent tools', status: 'ok', detail: 'MemIndex is current in every tool it is set up in', required: false });
  });
});

describe('the line update prints before repairing other tools', () => {
  it('names the tools by their labels, and prints nothing when none is out of date', async () => {
    const { describeUpdateRepairs } = await import(INSTALL);
    const ides = [{ id: 'cursor', label: 'Cursor' }, { id: 'codex-cli', label: 'Codex CLI' }, { id: 'antigravity', label: 'Antigravity' }];
    expect(describeUpdateRepairs(['codex-cli', 'antigravity'], ides))
      .toBe('Repairing MemIndex in 2 other tools still set up for an older copy: Codex CLI, Antigravity');
    expect(describeUpdateRepairs(['cursor'], ides)).toBe('Repairing MemIndex in one other tool still set up for an older copy: Cursor');
    expect(describeUpdateRepairs([], ides)).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('getNodeAbsolutePath', () => {
  it('writes the PATH link instead of a Homebrew version folder', () => {
    const cellar = path.join(root, 'Cellar', 'node', '25.8.1_1', 'bin');
    const bin = path.join(root, 'homebrew', 'bin');
    mkdirSync(cellar, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(cellar, 'node'), '');
    symlinkSync(path.join(cellar, 'node'), path.join(bin, 'node'));
    expect(lstatSync(path.join(bin, 'node')).isSymbolicLink()).toBe(true);
    expect(getNodeAbsolutePath(path.join(cellar, 'node'), ['/nonexistent', bin].join(path.delimiter))).toBe(path.join(bin, 'node'));
  });

  it('keeps the runtime path when no PATH entry links to the same program', () => {
    const other = path.join(root, 'other', 'bin');
    const runtime = path.join(root, 'runtime', 'node');
    mkdirSync(other, { recursive: true });
    mkdirSync(path.dirname(runtime), { recursive: true });
    writeFileSync(runtime, '');
    writeFileSync(path.join(other, 'node'), '');
    expect(getNodeAbsolutePath(runtime, other)).toBe(runtime);
    expect(existsSync(runtime)).toBe(true);
  });
});
