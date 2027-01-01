import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, accessSync, chmodSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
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

/** True when the OS actually denies writes to `target` (chmod alone does not deny writes as root). */
function writeDenied(target: string): boolean {
  try { accessSync(target, fsConstants.W_OK); return false; } catch { return true; }
}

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
  "plugin add memindex-hooks@"*)
    dir="$HOME/.codex/plugins/cache/memindex-local/memindex-hooks"
    mkdir -p "$dir" && cp -R "$HOME/.claude/plugins/marketplaces/memindex/integrations/codex-hooks" "$dir/1.0.0.new" && rm -rf "$dir/1.0.0" && mv "$dir/1.0.0.new" "$dir/1.0.0"
    ;;
  "plugin add"*)
    dir="$HOME/.codex/plugins/cache/memindex-local/memindex/$(cat ${JSON.stringify(path.join(root, 'release'))})"
    mkdir -p "$dir/.codex-plugin" "$dir/hooks" "$dir/scripts"
    touch "$dir/.mcp.json" "$dir/.codex-plugin/plugin.json" "$dir/hooks/codex-hooks.json" "$dir/scripts/worker-service.cjs" "$dir/scripts/hook-runner.cjs" "$dir/scripts/mcp-server.cjs"
    ;;
  "plugin list"*) echo '{"installed":[{"pluginId":"memindex-hooks@memindex-local","installed":true},{"pluginId":"memindex@memindex-local","installed":true}]}' ;;
esac
exit 0
`);
  chmodSync(path.join(bin, 'codex'), 0o755);
  writeFileSync(path.join(root, 'release'), version);
  return calls;
}

/** Helpers every child uses: the marketplace folder of a release, snapshots, and a check of every MemIndex path. */
const SETUP = `
  import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, cpSync } from 'node:fs';
  import { tmpdir } from 'node:os';
  const { removeTree } = await import(${JSON.stringify(path.join(REPO, 'src/shared/safe-remove.ts'))});
  import { join } from 'node:path';
  import { createHash } from 'node:crypto';
  const repo = ${JSON.stringify(REPO)};
  const home = process.env.HOME;
  const claude = process.env.CLAUDE_CONFIG_DIR;
  const market = join(claude, 'plugins', 'marketplaces', 'memindex');
  const writeRelease = (dir, version, complete) => {
    cpSync(join(repo, 'integrations', 'codex-hooks'), join(market, 'integrations', 'codex-hooks'), { recursive: true });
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
  const realWarn = console.warn;
  const capture = async (fn) => { captured.length = 0; console.log = console.warn = (...a) => { captured.push(a.join(' ')); }; try { return await fn(); } finally { console.log = realLog; console.warn = realWarn; } };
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
      for (const f of ['.github', 'WARP.md', '.windsurf']) if (existsSync(join(process.cwd(), f))) removeTree(join(process.cwd(), f), process.cwd());

      // 2. The update copies in 1.8.10 (complete, Pi's file changed) and Claude Code drops the 1.8.2
      //    folder. Then the hook step runs, then the same repair step the real update runs.
      removeTree(cache, home);
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      writeFileSync(join(market, 'dist', 'pi-extension', 'index.js'), 'export default () => {}; // 1.8.10\\n');
      writeFileSync(${JSON.stringify(path.join(root, 'release'))}, '1.8.10');
      const selected = resolveUnconfiguredUpdateIDEs();
      const update = async () => {
        const hookFiles = migrateInstalledHookCommands({ hookScriptPath: join(market, 'plugin', 'scripts', 'hook-runner.cjs') });
        const summary = { warnings: [], failedIDEs: [] };
        const repaired = await capture(() => repairOutOfDateTools(summary, undefined, hookFiles));
        return { repaired, warnings: summary.warnings.map(w => w.component), failed: summary.failedIDEs, printed: [...captured] };
      };
      const codexBefore = readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').length;
      const first = await update();
      const codexInUpdate = readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').slice(codexBefore);
      const afterFirst = snapshot();
      const brokenAfter = brokenPaths();
      const second = await update();
      const afterSecond = snapshot();
      const changedBySecond = [...new Set([...Object.keys(afterFirst), ...Object.keys(afterSecond)])].filter(f => afterSecond[f] !== afterFirst[f]);
      const projectFiles = ['.github', 'WARP.md', '.windsurf'].filter(f => existsSync(join(process.cwd(), f)));
      console.log('@@' + JSON.stringify({ installFailures, brokenBefore, selected, first, brokenAfter, second, changedBySecond, codexInUpdate, projectFiles }));
    `, project);

    expect(result.installFailures).toEqual([]);
    expect(result.brokenBefore).toBeGreaterThan(10);
    // Update itself still selects only Claude Code (and OpenCode when present); the other tools are repaired after.
    expect(result.selected).toEqual(['claude-code']);
    // omp and OpenClaw copies already match the release: not copied again, not listed (AC9). Hermes is
    // listed because its config.yaml named the deleted 1.8.2 folder, though its copy is current.
    // Windsurf is repaired by the hook step alone, and is named with the rest.
    expect([...result.first.repaired].sort()).toEqual(
      ['antigravity', 'codex-cli', 'copilot-cli', 'cursor', 'devin', 'goose', 'grok', 'hermes', 'kimi', 'muse', 'pi', 'warp', 'windsurf'].sort());
    // One block: a single line names every tool repaired, each once, and says to restart them.
    const repairedLines = result.first.printed.filter((l: string) => l.includes('Repaired MemIndex'));
    expect(repairedLines.length).toBe(1);
    expect(repairedLines[0]).toStartWith('  Repaired MemIndex in 13 other tools: ');
    expect(repairedLines[0]).toEndWith('. Restart them if they are open.');
    for (const name of ['Cursor', 'Windsurf', 'Antigravity', 'Kimi Code', 'Devin', 'Copilot CLI', 'Warp', 'Muse Code', 'Goose', 'Grok Build', 'Hermes Agent', 'Pi', 'Codex CLI']) {
      expect(repairedLines[0].split(name).length - 1).toBe(1);
    }
    expect(result.first.printed.filter((l: string) => !l.includes('Repaired MemIndex'))).toEqual([]);
    expect(result.first.warnings).toEqual([]);
    expect(result.first.failed).toEqual([]);
    expect(result.brokenAfter).toEqual([]);
    expect(result.codexInUpdate).toContain('plugin add memindex@memindex-local');
    expect(result.projectFiles).toEqual([]);
    expect(result.second.repaired).toEqual([]);
    expect(result.second.printed).toEqual([]);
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
    expect(result.printed).toEqual(['  Repaired MemIndex in 2 other tools: Cursor, Antigravity. Restart them if they are open.']);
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

  it('names a settings folder it may not write, with its fix, and repairs the rest', () => {
    const stale = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
    mkdirSync(path.join(home, '.warp'), { recursive: true });
    mkdirSync(path.join(home, '.cursor'), { recursive: true });
    writeFileSync(path.join(home, '.warp', '.mcp.json'), JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale] } } }));
    writeFileSync(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale] } } }));
    chmodSync(path.join(home, '.warp', '.mcp.json'), 0o444);
    chmodSync(path.join(home, '.warp'), 0o555);
    try {
      if (!writeDenied(path.join(home, '.warp'))) return;
      const result = runChild(`${SETUP}
        writeRelease(join(market, 'plugin'), '1.8.10', true);
        const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
        const summary = { warnings: [], failedIDEs: [] };
        const repaired = await capture(() => repairOutOfDateTools(summary));
        console.log('@@' + JSON.stringify({ repaired, failed: summary.failedIDEs, printed: captured }));
      `);
      expect(result.repaired).toEqual(['cursor']);
      expect(result.failed).toEqual([]);
      // A folder update may not write is the user's to fix: plain words, the file, no raw system error.
      expect(result.printed).toEqual([
        '  Repaired MemIndex in one other tool: Cursor. Restart it if it is open.',
        '  Needs you: Warp: its settings file cannot be written.\n    File: ~/.warp/.mcp.json\n    Make it writable, then run npx memindex@latest update.',
      ]);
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
      const writeCodexCopy = (base) => {
        const dir = join(base, 'plugins', 'cache', 'memindex-local', 'memindex', '1.8.10');
        cpSync(join(repo, 'integrations', 'codex-hooks'), join(base, 'plugins', 'cache', 'memindex-local', 'memindex-hooks', '1.0.0'), { recursive: true });
        for (const f of ['.mcp.json', '.codex-plugin/plugin.json', 'hooks/codex-hooks.json', 'scripts/worker-service.cjs', 'scripts/hook-runner.cjs', 'scripts/mcp-server.cjs']) {
          mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), '');
        }
      };
      writeCodexCopy(join(home, '.codex'));
      const m = await import(${JSON.stringify(REPAIR)});
      const before = m.findOutOfDateTools();
      writeCodexCopy(${JSON.stringify(t3Codex)});
      console.log('@@' + JSON.stringify({ before, after: m.findOutOfDateTools() }));
    `);
    expect(result.before.setup).toEqual(['t3code']);
    expect(result.after.setup).toEqual([]);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('round 1 review findings', () => {
  const stale = () => path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
  const server = () => path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
  const put = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); writeFileSync(path.join(home, rel), text); };
  const repairChild = (extra = '') => runChild(`${SETUP}
    writeRelease(join(market, 'plugin'), '1.8.10', true);
    ${extra}
    const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
    const m = await import(${JSON.stringify(REPAIR)});
    const run = async () => { const summary = { warnings: [], failedIDEs: [] }; const repaired = await capture(() => repairOutOfDateTools(summary)); return { repaired, printed: [...captured], warnings: summary.warnings.map(w => w.component) }; };
    const first = await run();
    const second = await run();
    console.log('@@' + JSON.stringify({ first, second, doctor: m.detectIntegrationsNeedingRepair() }));
  `);

  it('F1: refreshes only T3 Code homes that have MemIndex and are out of date', () => {
    const calls = path.join(root, 'codex-calls.txt');
    mkdirSync(path.join(root, 'bin'), { recursive: true });
    writeFileSync(path.join(root, 'bin', 'codex'), `#!/bin/sh
echo "$CODEX_HOME $*" >> ${JSON.stringify(calls)}
case "$*" in
  --version) echo "codex-cli 0.177.3" ;;
  "plugin list"*) echo '{"installed":[{"pluginId":"memindex-hooks@memindex-local","installed":true},{"pluginId":"memindex@memindex-local","installed":true}]}' ;;
  "plugin add memindex-hooks@"*)
    dir="$CODEX_HOME/plugins/cache/memindex-local/memindex-hooks"
    mkdir -p "$dir" && cp -R "$HOME/.claude/plugins/marketplaces/memindex/integrations/codex-hooks" "$dir/1.0.0.new" && rm -rf "$dir/1.0.0" && mv "$dir/1.0.0.new" "$dir/1.0.0"
    ;;
  "plugin add"*)
    dir="$CODEX_HOME/plugins/cache/memindex-local/memindex/1.8.10"
    mkdir -p "$dir/.codex-plugin" "$dir/hooks" "$dir/scripts"
    touch "$dir/.mcp.json" "$dir/.codex-plugin/plugin.json" "$dir/hooks/codex-hooks.json" "$dir/scripts/worker-service.cjs" "$dir/scripts/hook-runner.cjs" "$dir/scripts/mcp-server.cjs"
    ;;
esac
exit 0
`);
    chmodSync(path.join(root, 'bin', 'codex'), 0o755);
    const enabled = '[plugins."memindex@memindex-local"]\nenabled = true\n[features]\nhooks = true\n';
    put('t3-a/config.toml', enabled);
    put('t3-b/config.toml', '# no memindex here\nmodel = "x"\n');
    put('.codex/config.toml', enabled);
    for (const f of ['.mcp.json', '.codex-plugin/plugin.json', 'hooks/codex-hooks.json', 'scripts/worker-service.cjs', 'scripts/hook-runner.cjs', 'scripts/mcp-server.cjs']) {
      put(path.join('.codex/plugins/cache/memindex-local/memindex/1.8.10', f), '');
    }
    cpSync(path.join(REPO, 'integrations/codex-hooks'), path.join(home, '.codex/plugins/cache/memindex-local/memindex-hooks/1.0.0'), { recursive: true });
    put('.t3/userdata/settings.json', JSON.stringify({ providerInstances: {
      a: { driver: 'codex', config: { homePath: path.join(home, 't3-a') } },
      b: { driver: 'codex', config: { homePath: path.join(home, 't3-b') } },
      normal: { driver: 'codex', config: { homePath: path.join(home, '.codex') } },
    } }));
    const result = repairChild(`for (const f of ['.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json', 'plugin/.mcp.json', 'plugin/hooks/codex-hooks.json', 'plugin/skills/mem-search/SKILL.md']) { mkdirSync(join(market, f, '..'), { recursive: true }); cpSync(join(repo, f), join(market, f)); }`);
    expect(result.first.repaired).toEqual(['t3code']);
    const homes = readFileSync(calls, 'utf8').trim().split('\n').map(l => l.split(' ')[0]);
    expect([...new Set(homes)]).toEqual([path.join(home, 't3-a')]);
    expect(readFileSync(path.join(home, 't3-b/config.toml'), 'utf8')).toBe('# no memindex here\nmodel = "x"\n');
    expect(result.second.repaired).toEqual([]);
  }, 60_000);

  it('F3: Goose keeps a switched-off MemIndex server and is not counted out of date because of someone else\'s Homebrew path', () => {
    put('.config/goose/config.yaml', `mcpServers:\n  other:\n    command: "/opt/homebrew/Cellar/node/22.0.0/bin/node"\n  memindex:\n    command: node\n    args:\n      - "${stale()}"\n    enabled: false\n`);
    const result = repairChild();
    expect(result.first.repaired).toEqual(['goose']);
    const after = readFileSync(path.join(home, '.config/goose/config.yaml'), 'utf8');
    expect(after).toBe(`mcpServers:\n  other:\n    command: "/opt/homebrew/Cellar/node/22.0.0/bin/node"\n  memindex:\n    command: node\n    args:\n      - "${server()}"\n    enabled: false\n`);
    expect(result.second.repaired).toEqual([]);
    expect(result.doctor).toEqual([]);
  }, 60_000);

  it('F4: says repaired only when a file changed, and repairs a file saved with a byte-order mark', () => {
    put('.cursor/mcp.json', '\uFEFF' + JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale()] } } }));
    put('.warp/.mcp.json', '{ "mcpServers": { "memindex": { "command": "node", "args": ["' + stale() + '"] } ');
    const result = repairChild();
    expect(result.first.repaired).toEqual(['cursor']);
    expect(result.first.printed).toEqual([
      '  Repaired MemIndex in one other tool: Cursor. Restart it if it is open.',
      '  Needs you: Warp: its settings file is not valid JSON.\n    File: ~/.warp/.mcp.json\n    Fix it by hand, then run npx memindex@latest update.',
    ]);
    const cursor = readFileSync(path.join(home, '.cursor/mcp.json'), 'utf8');
    expect(cursor.startsWith('\uFEFF')).toBe(true);
    expect(JSON.parse(cursor.slice(1)).mcpServers.memindex.args).toEqual([server()]);
  }, 60_000);

  it('F5: doctor sees hook commands that name a deleted version folder, Windsurf included', () => {
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    put('.cursor/hooks.json', JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: `bun "${runner}" hook cursor session-init` }] } }));
    put('.codeium/windsurf/hooks.json', JSON.stringify({ hooks: { pre_user_prompt: [{ command: `bun "${runner}" hook windsurf session-init` }] } }));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      console.log('@@' + JSON.stringify({ present: m.detectSetUpIntegrations(), doctor: m.detectIntegrationsNeedingRepair() }));
    `);
    expect(result.present).toContain('windsurf');
    expect(result.doctor).toEqual(['cursor', 'windsurf']);
  }, 60_000);

  it('F10: keeps a comment inside the args list', () => {
    put('.cursor/mcp.json', `{ "mcpServers": { "memindex": { "command": "node", "args": [ /* MemIndex search */ "${stale()}" ] } } }\n`);
    repairChild();
    expect(readFileSync(path.join(home, '.cursor/mcp.json'), 'utf8')).toBe(`{ "mcpServers": { "memindex": { "command": "node", "args": [ /* MemIndex search */ "${server()}" ] } } }\n`);
  }, 60_000);

  it('F2: a path into the version folder MemIndex itself uses now is not out of date', () => {
    const current = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.10');
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale()] } } }));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', false);
      writeRelease(${JSON.stringify(current)}, '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const m = await import(${JSON.stringify(REPAIR)});
      const summary = { warnings: [], failedIDEs: [] };
      const first = await capture(() => repairOutOfDateTools(summary));
      const second = await capture(() => repairOutOfDateTools(summary));
      console.log('@@' + JSON.stringify({ first, second, doctor: m.detectIntegrationsNeedingRepair() }));
    `);
    expect(result.first).toEqual(['cursor']);
    expect(JSON.parse(readFileSync(path.join(home, '.cursor/mcp.json'), 'utf8')).mcpServers.memindex.args).toEqual([path.join(current, 'scripts/mcp-server.cjs')]);
    expect(result.second).toEqual([]);
    expect(result.doctor).toEqual([]);
  }, 60_000);

  it('F12 and round 2 F7: Codex with an old copy is listed by doctor even where codex cannot run', () => {
    put('.codex/config.toml', '[plugins."memindex@memindex-local"]\nenabled = true\n');
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      process.env.PATH = '/nonexistent';
      const m = await import(${JSON.stringify(REPAIR)});
      console.log('@@' + JSON.stringify({ present: m.detectSetUpIntegrations(), doctor: m.detectIntegrationsNeedingRepair() }));
    `);
    expect(result.present).toContain('codex-cli');
    expect(result.doctor).toEqual(['codex-cli']);
  }, 60_000);

  it('F15: repairs Roo Code in the project update runs in', () => {
    const project = path.join(root, 'project');
    mkdirSync(path.join(project, '.roo'), { recursive: true });
    writeFileSync(path.join(project, '.roo', 'mcp.json'), JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale()] } } }));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const summary = { warnings: [], failedIDEs: [] };
      console.log('@@' + JSON.stringify(await capture(() => repairOutOfDateTools(summary))));
    `, project);
    expect(result).toEqual(['roo-code']);
    expect(JSON.parse(readFileSync(path.join(project, '.roo', 'mcp.json'), 'utf8')).mcpServers.memindex.args).toEqual([server()]);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('round 2 review findings', () => {
  const stale = () => path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
  const server = () => path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
  const put = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); writeFileSync(path.join(home, rel), text); };
  /** A Homebrew-like runtime: a version folder that does not exist, and a link on PATH that does. */
  const homebrew = () => {
    const bin = path.join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const real = path.join(root, 'Cellar-now', 'node');
    mkdirSync(path.dirname(real), { recursive: true });
    writeFileSync(real, '');
    symlinkSync(real, path.join(bin, 'node'));
    return { gone: '/opt/homebrew/Cellar/node/22.0.0/bin/node', link: path.join(bin, 'node') };
  };
  const repair = (extra = '', cwd = root) => runChild(`${SETUP}
    writeRelease(join(market, 'plugin'), '1.8.10', true);
    ${extra}
    const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
    const m = await import(${JSON.stringify(REPAIR)});
    const summary = { warnings: [], failedIDEs: [] };
    const first = await capture(() => repairOutOfDateTools(summary));
    const second = await capture(() => repairOutOfDateTools(summary));
    console.log('@@' + JSON.stringify({ first, second, warnings: summary.warnings.map(w => w.component), doctor: m.detectIntegrationsNeedingRepair() }));
  `, cwd);

  it('F1: no source file imports the jsonc-parser build that crashes the command-line bundle', () => {
    const out = spawnSync('git', ['grep', '-n', "from 'jsonc-parser'", '--', 'src'], { cwd: REPO, encoding: 'utf8' });
    expect(out.stdout).toBe('');
  });

  it('F2: repairs a Homebrew version runtime inside MemIndex\'s Goose and Grok blocks, and nothing outside them', () => {
    const { gone, link } = homebrew();
    const goose = `mcpServers:\n  other:\n    command: "${gone}"\n  memindex:\n    command: "${gone}"\n    args:\n      - "${server()}"\n    enabled: false\n`;
    const grok = `model = "x"\n[mcp_servers.other]\ncommand = "${gone}"\n# >>> memindex grok MCP >>>\n[mcp_servers.mcp-search]\ncommand = "${gone}"\nargs = ["${stale()}", "--grok"]\n# <<< memindex grok MCP <<<\n`;
    put('.config/goose/config.yaml', goose);
    put('.grok/config.toml', grok);
    const result = repair();
    expect(result.first).toEqual(['goose', 'grok']);
    expect(readFileSync(path.join(home, '.config/goose/config.yaml'), 'utf8')).toBe(goose.replace(`  memindex:\n    command: "${gone}"`, `  memindex:\n    command: "${link}"`));
    expect(readFileSync(path.join(home, '.grok/config.toml'), 'utf8')).toBe(grok
      .replace(`[mcp_servers.mcp-search]\ncommand = "${gone}"`, `[mcp_servers.mcp-search]\ncommand = "${link}"`)
      .replace(stale(), server()));
    expect(result.second).toEqual([]);
    expect(result.doctor).toEqual([]);
  }, 60_000);

  it('F3: doctor sees out-of-date hooks in a home whose name has a space, and Gemini CLI hooks', () => {
    home = path.join(root, 'John Doe');
    mkdirSync(home, { recursive: true });
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    put('.cursor/hooks.json', JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: `bun "${runner}" hook cursor session-init` }] } }));
    put('.gemini/settings.json', JSON.stringify({ hooks: { BeforeAgent: [{ hooks: [{ type: 'command', command: `bun "${runner}" hook gemini session-init` }] }] } }));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      console.log('@@' + JSON.stringify(m.detectIntegrationsNeedingRepair()));
    `);
    expect(result).toEqual(['cursor', 'gemini-cli']);
  }, 60_000);

  it('F4: repairs a Muse search entry, keeps a change the user made, and uninstall still owns an untouched one', () => {
    const owned = { transport: 'stdio', command: 'node', args: [stale()], env: {} };
    const writeMuse = (entry: Record<string, unknown>) => {
      put('.config/muse/settings.json', JSON.stringify({ schema_version: 1, mcp_servers: { 'mcp-search': entry } }, null, 2));
      put('.config/muse/.memindex-install.json', JSON.stringify({ schema_version: 1, hooks: {}, mcp: [owned] }, null, 2));
    };
    const phase = (entry: Record<string, unknown>) => {
      writeMuse(entry);
      return runChild(`${SETUP}
        writeRelease(join(market, 'plugin'), '1.8.10', true);
        const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
        const summary = { warnings: [], failedIDEs: [] };
        const first = await capture(() => repairOutOfDateTools(summary));
        const entry = JSON.parse(readFileSync(join(home, '.config/muse/settings.json'), 'utf8')).mcp_servers['mcp-search'];
        const { uninstallMuseHooks } = await import(${JSON.stringify(path.join(REPO, 'src/services/integrations/MuseHooksInstaller.ts'))});
        const code = await capture(() => uninstallMuseHooks());
        const after = JSON.parse(readFileSync(join(home, '.config/muse/settings.json'), 'utf8'));
        console.log('@@' + JSON.stringify({ first, entry, code, removed: !after.mcp_servers?.['mcp-search'], warnings: summary.warnings.length }));
      `);
    };
    const changed = phase({ ...owned, enabled: false });
    expect(changed.first).toEqual(['muse']);
    expect(changed.entry).toEqual({ ...owned, args: [server()], enabled: false });
    expect(changed.code).toBe(0);
    expect(changed.removed).toBe(false);
    const untouched = phase(owned);
    expect(untouched.first).toEqual(['muse']);
    expect(untouched.entry).toEqual({ ...owned, args: [server()] });
    expect(untouched.code).toBe(0);
    expect(untouched.removed).toBe(true);
  }, 60_000);

  it('F6: a developer checkout on a drive that is not mounted, and a fork in Goose, are left alone', () => {
    const dev = '/Volumes/NotMounted/repos/memindex/plugin/scripts/mcp-server.cjs';
    put('.warp/.mcp.json', JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [dev] } } }));
    const goose = `mcpServers:\n  my-fork:\n    args:\n      - "/Volumes/NotMounted/repos/memindex-fork/plugin/scripts/mcp-server.cjs"\n  memindex:\n    command: node\n    args:\n      - "${stale()}"\n`;
    put('.config/goose/config.yaml', goose);
    const result = repair();
    expect(result.first).toEqual(['goose']);
    expect(JSON.parse(readFileSync(path.join(home, '.warp/.mcp.json'), 'utf8')).mcpServers.memindex.args).toEqual([dev]);
    expect(readFileSync(path.join(home, '.config/goose/config.yaml'), 'utf8')).toBe(goose.replace(stale(), server()));
  }, 60_000);

  it('F9: refreshing Codex on update calls only plugin add and leaves its settings as they were', () => {
    const calls = fakeCodex('1.8.10');
    const config = '[plugins."memindex@memindex-local"]\nenabled = true\n[features]\nhooks = false\n';
    put('.codex/config.toml', config);
    mkdirSync(path.join(home, '.codex/plugins/cache/memindex-local/memindex/1.7.1'), { recursive: true });
    const result = repair();
    expect(result.first).toEqual(['codex-cli']);
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual(['plugin add memindex-hooks@memindex-local', 'plugin add memindex@memindex-local']);
    expect(readFileSync(path.join(home, '.codex/config.toml'), 'utf8')).toBe(config);
    expect(result.second).toEqual([]);
  }, 60_000);

  it('leaves the Codex hooks plugin off when the user switched it off', () => {
    const calls = fakeCodex('1.8.10');
    const config = '[plugins."memindex@memindex-local"]\nenabled = true\n[plugins."memindex-hooks@memindex-local"]\nenabled = false\n';
    put('.codex/config.toml', config);
    const result = repair();
    expect(result.first).toEqual(['codex-cli']);
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual(['plugin add memindex@memindex-local']);
    expect(result.second).toEqual([]);
  }, 60_000);

  it('keeps the old Codex copy, hooks included, when the hooks plugin cannot be added', () => {
    const calls = fakeCodex('1.8.10');
    const codex = path.join(root, 'bin', 'codex');
    writeFileSync(codex, readFileSync(codex, 'utf8').replace('"plugin add memindex-hooks@"*)', '"plugin add memindex-hooks@"*) echo "no such plugin" >&2; exit 1;;\n  "never"*)'));
    put('.codex/config.toml', '[plugins."memindex@memindex-local"]\nenabled = true\n');
    const result = repair();
    expect(result.first).toEqual([]);
    expect([...new Set(readFileSync(calls, 'utf8').trim().split('\n'))]).toEqual(['plugin add memindex-hooks@memindex-local']);
  }, 60_000);

  it('F10: names DeepSeek Harness, which update cannot repair, when it is set up', () => {
    const watch = path.join(home, 'watch.json');
    put('watch.json', JSON.stringify({ schemas: { dsh: {} } }));
    put('.memindex/settings.json', JSON.stringify({ MEMINDEX_TRANSCRIPTS_CONFIG_PATH: watch }));
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale()] } } }));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }, undefined, [], { versionChanged: true }));
      console.log('@@' + JSON.stringify(captured));
    `);
    expect(result).toContain('  Not covered by update: DeepSeek Harness.\n    If its memory stops working, run: npx memindex install --ide dsh');
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('round 3 review findings', () => {
  const put = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); writeFileSync(path.join(home, rel), text); };

  it('F2 and F8: doctor names files only a hand edit fixes: invalid JSON, and a wrapped hook that runs a deleted file', () => {
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    put('.cursor/hooks.json', JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: `nice -n 5 bun "${runner}" hook cursor session-init` }] } }));
    put('.warp/.mcp.json', '{ "mcpServers": { "memindex": ');
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      const { otherToolsCheck } = await import(${JSON.stringify(path.join(REPO, 'src/npx-cli/commands/doctor.ts'))});
      const manual = m.findOutOfDateTools().manual;
      console.log('@@' + JSON.stringify({ manual: manual.map(i => [i.id, i.file]), check: otherToolsCheck(m.detectIntegrationsNeedingRepair(), [{ id: 'cursor', label: 'Cursor' }, { id: 'warp', label: 'Warp' }], true, manual) }));
    `);
    expect(result.manual).toEqual([['warp', path.join(home, '.warp/.mcp.json')], ['cursor', path.join(home, '.cursor/hooks.json')]]);
    expect(result.check.status).toBe('warn');
    expect(result.check.detail).toContain('Warp: its settings file is not valid JSON (~/.warp/.mcp.json). Fix it by hand, then run npx memindex@latest update.');
    expect(result.check.detail).toContain(`Cursor: a hook runs a MemIndex file that no longer exists (~/.cursor/hooks.json). In that hook, replace ${runner} with ${path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/hook-runner.cjs')}.`);
    expect(result.check.detail).not.toContain('install --ide');
  }, 60_000);

  it('F3: Codex whose copy did not change after plugin add is reported as not repaired', () => {
    const bin = path.join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, 'codex'), 0o755);
    put('.codex/config.toml', '[plugins."memindex@memindex-local"]\nenabled = true\n');
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      console.log('@@' + JSON.stringify({ repaired, printed: captured }));
    `);
    expect(result.repaired).toEqual([]);
    expect(result.printed).toEqual(['  Not repaired: Codex CLI: codex plugin add ran, but its copy is still not the installed version.\n    Run: codex plugin add memindex@memindex-local']);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('round 4 review findings', () => {
  const stale = () => path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
  const put = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); writeFileSync(path.join(home, rel), text); };
  const update = (opts = '{}', extra = '') => runChild(`${SETUP}
    writeRelease(join(market, 'plugin'), '1.8.10', true);
    ${extra}
    const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
    const { migrateInstalledHookCommands } = await import(${JSON.stringify(path.join(REPO, 'src/npx-cli/install/migrate-hook-commands.ts'))});
    const m = await import(${JSON.stringify(REPAIR)});
    const run = async () => {
      const hookFiles = migrateInstalledHookCommands({ hookScriptPath: join(market, 'plugin', 'scripts', 'hook-runner.cjs') });
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }, undefined, hookFiles, ${opts}));
      return { repaired, printed: [...captured] };
    };
    const first = await run();
    const second = await run();
    console.log('@@' + JSON.stringify({ first, second, doctor: m.detectIntegrationsNeedingRepair(), manual: m.findOutOfDateTools().manual }));
  `);

  it('F1: in a home whose name has a space, repaired hooks are not reported as needing the user', () => {
    home = path.join(root, 'John Doe');
    mkdirSync(home, { recursive: true });
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    put('.cursor/hooks.json', JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: `bun "${runner}" hook cursor session-init` }] } }));
    put('.codeium/windsurf/hooks.json', JSON.stringify({ hooks: { pre_user_prompt: [{ command: `bun "${runner}" hook windsurf session-init` }] } }));
    const result = update();
    expect(result.first.printed).toEqual(['  Repaired MemIndex in 2 other tools: Cursor, Windsurf. Restart them if they are open.']);
    expect(result.second.printed).toEqual([]);
    expect(result.doctor).toEqual([]);
    expect(result.manual).toEqual([]);
  }, 60_000);

  it('F1: reads a quoted hook path with spaces as one piece', async () => {
    const { hookScriptPaths } = await import(REPAIR);
    expect(hookScriptPaths(JSON.stringify({ command: 'bun "/Users/John Doe/.claude/plugins/marketplaces/memindex/plugin/scripts/hook-runner.cjs" hook cursor' })))
      .toEqual(['/Users/John Doe/.claude/plugins/marketplaces/memindex/plugin/scripts/hook-runner.cjs']);
    expect(hookScriptPaths('command = "bun /home/u/.claude/plugins/marketplaces/memindex/plugin/scripts/worker-service.cjs start"'))
      .toEqual(['/home/u/.claude/plugins/marketplaces/memindex/plugin/scripts/worker-service.cjs']);
  });

  it('F2: doctor names a settings folder update may not write, with the same fix update gives', () => {
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale()] } } }));
    chmodSync(path.join(home, '.cursor'), 0o555);
    try {
      if (!writeDenied(path.join(home, '.cursor'))) return;
      const result = update();
      expect(result.first.repaired).toEqual([]);
      expect(result.first.printed).toEqual(['  Needs you: Cursor: its settings file cannot be written.\n    File: ~/.cursor/mcp.json\n    Make it writable, then run npx memindex@latest update.']);
      expect(result.manual.map((item: { id: string; problem: string; fix: string }) => [item.id, item.problem, item.fix]))
        .toEqual([['cursor', 'its settings file cannot be written', 'Make it writable, then run npx memindex@latest update.']]);
    } finally { chmodSync(path.join(home, '.cursor'), 0o755); }
  }, 60_000);

  it('F4: names DeepSeek Harness whenever a new version went in, even when it is the only other tool', () => {
    const extra = `writeFileSync(join(home, 'watch.json'), JSON.stringify({ schemas: { dsh: {} } })); mkdirSync(join(home, '.memindex'), { recursive: true }); writeFileSync(join(home, '.memindex/settings.json'), JSON.stringify({ MEMINDEX_TRANSCRIPTS_CONFIG_PATH: join(home, 'watch.json') }));`;
    const changed = update('{ versionChanged: true }', extra);
    expect(changed.first.printed).toEqual(['  Not covered by update: DeepSeek Harness.\n    If its memory stops working, run: npx memindex install --ide dsh']);
    const same = update('{ versionChanged: false }', extra);
    expect(same.first.printed).toEqual([]);
  }, 60_000);

  it('F5: a tool with something left to do is listed once, under Needs you, saying what was done', () => {
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    put('.cursor/hooks.json', JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: `bun "${runner}" hook cursor session-init` }] } }));
    put('.cursor/mcp.json', '{ "mcpServers": { "memindex": ');
    const result = update();
    expect(result.first.repaired).toEqual([]);
    expect(result.first.printed).toEqual(['  Needs you: Cursor: partly repaired, but its settings file is not valid JSON.\n    File: ~/.cursor/mcp.json\n    Fix it by hand, then run npx memindex@latest update.']);
  }, 60_000);

  it('F6: a failed Codex refresh keeps what codex said', () => {
    const bin = path.join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\necho "error: marketplace not found" >&2\nexit 1\n');
    chmodSync(path.join(bin, 'codex'), 0o755);
    put('.codex/config.toml', '[plugins."memindex@memindex-local"]\nenabled = true\n');
    const result = update();
    expect(result.first.printed).toEqual(['  Not repaired: Codex CLI: codex plugin add failed: error: marketplace not found.\n    Run: codex plugin add memindex@memindex-local']);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('round 5 review findings', () => {
  const stale = () => path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
  const put = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); writeFileSync(path.join(home, rel), text); };
  const check = (extra = '') => runChild(`${SETUP}
    writeRelease(join(market, 'plugin'), '1.8.10', true);
    ${extra}
    const m = await import(${JSON.stringify(REPAIR)});
    console.log('@@' + JSON.stringify({ doctor: m.detectIntegrationsNeedingRepair(), manual: m.findOutOfDateTools().manual.map(i => [i.id, i.problem]) }));
  `);

  it('F1: the closing box names the repaired tools and says Partial only when something is left', async () => {
    const { repairBoxRows } = await import(INSTALL);
    const ides = [{ id: 'cursor', label: 'Cursor' }, { id: 'warp', label: 'Warp' }];
    const base = { repaired: [], needsYou: [], notRepaired: [], notCovered: [], note: null };
    expect(repairBoxRows(undefined, ides)).toEqual({ row: null, somethingLeft: false });
    expect(repairBoxRows(base, ides)).toEqual({ row: null, somethingLeft: false });
    expect(repairBoxRows({ ...base, repaired: ['cursor'] }, ides)).toEqual({ row: 'Other tools: Cursor repaired; restart it if open', somethingLeft: false });
    expect(repairBoxRows({ ...base, repaired: ['cursor', 'warp'], needsYou: [{ id: 'warp', problem: 'x', fix: 'y' }] }, ides))
      .toEqual({ row: 'Other tools: Cursor, Warp repaired; restart them if open', somethingLeft: true });
    expect(repairBoxRows({ ...base, notCovered: ['dsh'] }, ides)).toEqual({ row: null, somethingLeft: false });
    expect(repairBoxRows({ ...base, notRepaired: [{ id: 'cursor', reason: 'r' }] }, ides).somethingLeft).toBe(true);
  });

  it('F2: the Muse agent worker service that names a deleted version folder is out of date; one at the stable folder is not', () => {
    const unit = '.config/systemd/user/memindex-worker.service';
    put(unit, `[Service]\nExecStart="/usr/bin/bun" "${path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/worker-service.cjs')}" --daemon\n`);
    expect(check().doctor).toEqual(['muse-agent']);
    put(unit, `[Service]\nExecStart="/usr/bin/bun" "${path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/worker-service.cjs')}" --daemon\n`);
    expect(check().doctor).toEqual([]);
  }, 60_000);

  it('F3: doctor sees an OpenCode search setting that names a deleted folder', () => {
    put('.config/opencode/opencode.json', JSON.stringify({ mcp: { memindex: { type: 'local', command: ['node', stale()] } } }));
    expect(check().doctor).toEqual(['opencode']);
    put('.config/opencode/opencode.json', JSON.stringify({ mcp: { memindex: { type: 'local', command: ['node', path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs')] } } }));
    expect(check().doctor).toEqual([]);
  }, 60_000);

  it('F4: a hook file update may not write is named under Needs you, not sent back to update', () => {
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    put('.cursor/hooks.json', JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: `bun "${runner}" hook cursor session-init` }] } }));
    chmodSync(path.join(home, '.cursor'), 0o555);
    try {
      if (!writeDenied(path.join(home, '.cursor'))) return;
      expect(check().manual).toEqual([['cursor', 'its hook file cannot be written']]);
    }
    finally { chmodSync(path.join(home, '.cursor'), 0o755); }
  }, 60_000);

  it('F9: a settings file the owner marked read-only is left alone and named', () => {
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { memindex: { command: 'node', args: [stale()] } } }));
    chmodSync(path.join(home, '.cursor/mcp.json'), 0o444);
    try {
      if (!writeDenied(path.join(home, '.cursor/mcp.json'))) return;
      expect(check().manual).toEqual([['cursor', 'its settings file cannot be written']]);
      expect(JSON.parse(readFileSync(path.join(home, '.cursor/mcp.json'), 'utf8')).mcpServers.memindex.args).toEqual([stale()]);
    } finally { chmodSync(path.join(home, '.cursor/mcp.json'), 0o644); }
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
      const { changed } = m.repairSettingsInPlace('cursor');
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
      console.log('@@' + JSON.stringify(m.settingsFileIsStale(${JSON.stringify(goose)}, 'goose')));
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

  it('preserves custom env on an owned mcp-search entry and skips writing when nothing is stale', () => {
    const plugin = path.join(home, '.claude', 'plugins', 'marketplaces', 'memindex', 'plugin');
    mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
    const current = path.join(plugin, 'scripts', 'mcp-server.cjs');
    writeFileSync(current, '');
    writeFileSync(path.join(plugin, 'package.json'), '{}');
    const mcp = path.join(home, '.kimi-code', 'mcp.json');
    mkdirSync(path.dirname(mcp), { recursive: true });

    // Stale owned entry with custom env -> repairs only args, keeps env.
    const stale = path.join(home, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.8.2', 'scripts', 'mcp-server.cjs');
    writeFileSync(mcp, JSON.stringify({ mcpServers: { 'mcp-search': { type: 'stdio', command: 'node', args: [stale], env: { CUSTOM: 'yes' } } } }, null, 2));
    runChild(`const k = await import(${JSON.stringify(KIMI)}); console.log('@@' + k.configureKimiMcp());`);
    expect(JSON.parse(readFileSync(mcp, 'utf8')).mcpServers['mcp-search']).toEqual({
      type: 'stdio', command: 'node', args: [current], env: { CUSTOM: 'yes' },
    });

    // Already current owned entry with custom formatting -> file is not rewritten.
    const exact = `{"mcpServers":{"mcp-search":{"type":"stdio","command":"node","args":[${JSON.stringify(current)}],"env":{"CUSTOM":"yes"}}}}`;
    writeFileSync(mcp, exact);
    runChild(`const k = await import(${JSON.stringify(KIMI)}); console.log('@@' + k.configureKimiMcp());`);
    expect(readFileSync(mcp, 'utf8')).toBe(exact);
  }, 60_000);
});

describe('repair edge cases', () => {
  it('leaves equivalent path spellings of the current script unchanged while repairing older version folders', async () => {
    const { repairedEntry, repairSettingsText } = await import(path.join(REPO, 'src/npx-cli/install/repair-settings-text.ts'));
    const currentWin = 'C:\\Users\\me\\.claude\\plugins\\cache\\memindex\\memindex\\1.8.10\\scripts\\mcp-server.cjs';
    const currentSlash = 'C:/Users/me/.claude/plugins/cache/memindex/memindex/1.8.10/scripts/mcp-server.cjs';
    const oldSlash = 'C:/Users/me/.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs';
    const deps = { exists: () => true, stableRuntime: () => null };
    expect(repairedEntry({ command: 'node', args: [currentSlash] }, currentWin, deps)).toBeNull();
    const raw = `{\n  "mcpServers": {\n    "memindex": { "command": "node", "args": ["${currentSlash}"] }\n  }\n}\n`;
    expect(repairSettingsText(raw, ['mcpServers', 'memindex'], currentWin, deps)).toBe(raw);
    expect(repairedEntry({ command: 'node', args: [oldSlash] }, currentWin, deps)).toEqual({ args: [[0, currentWin]] });
  });

  it.skipIf(process.platform === 'win32')('detects and repairs a JSON settings file with trailing commas and a stale MemIndex path', () => {
    const stale = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
    const server = path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    const cursor = path.join(home, '.cursor', 'mcp.json');
    mkdirSync(path.dirname(cursor), { recursive: true });
    writeFileSync(cursor, `{\n  "mcpServers": {\n    "memindex": {\n      "command": "node",\n      "args": [${JSON.stringify(stale)},],\n    },\n  },\n}\n`);
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const present = m.detectSetUpIntegrations();
      const before = m.detectIntegrationsNeedingRepair();
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      const after = m.detectIntegrationsNeedingRepair();
      console.log('@@' + JSON.stringify({ present, before, repaired, after }));
    `);
    expect(result).toEqual({ present: ['cursor'], before: ['cursor'], repaired: ['cursor'], after: [] });
    expect(readFileSync(cursor, 'utf8')).toContain(JSON.stringify(server));
  }, 60_000);

  it.skipIf(process.platform === 'win32')('ignores comments in YAML and TOML blocks during detection and repair', () => {
    const stale = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
    const server = path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    const goose = path.join(home, '.config/goose/config.yaml');
    const grok = path.join(home, '.grok/config.toml');
    mkdirSync(path.dirname(goose), { recursive: true });
    mkdirSync(path.dirname(grok), { recursive: true });
    const gooseContent = `mcpServers:\n  memindex:\n    # Previous script: "${stale}"\n    command: node\n    args:\n      - "${server}" # old: "${stale}"\n`;
    const grokContent = `# >>> memindex grok MCP >>>\n[mcp_servers.mcp-search]\n# Previous: "${stale}"\ncommand = "node"\nargs = ["${stale}", "--grok"] # keep "${stale}"\n# <<< memindex grok MCP <<<\n`;
    writeFileSync(goose, gooseContent);
    writeFileSync(grok, grokContent);
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const before = m.detectIntegrationsNeedingRepair();
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      const after = m.detectIntegrationsNeedingRepair();
      console.log('@@' + JSON.stringify({ before, repaired, after }));
    `);
    expect(result).toEqual({ before: ['grok'], repaired: ['grok'], after: [] });
    expect(readFileSync(goose, 'utf8')).toBe(gooseContent);
    expect(readFileSync(grok, 'utf8')).toBe(
      `# >>> memindex grok MCP >>>\n[mcp_servers.mcp-search]\n# Previous: "${stale}"\ncommand = "node"\nargs = ["${server}", "--grok"] # keep "${stale}"\n# <<< memindex grok MCP <<<\n`,
    );
  }, 60_000);

  it.skipIf(process.platform === 'win32')('encodes replacement paths for single-quoted YAML and TOML scalars when the new path has an apostrophe', () => {
    home = path.join(root, "O'Neil");
    mkdirSync(home, { recursive: true });
    const stale = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
    const server = path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    const goose = path.join(home, '.config/goose/config.yaml');
    const grok = path.join(home, '.grok/config.toml');
    mkdirSync(path.dirname(goose), { recursive: true });
    mkdirSync(path.dirname(grok), { recursive: true });
    writeFileSync(goose, `mcpServers:\n  memindex:\n    command: node\n    args:\n      - '${stale.replace(/'/g, "''")}'\n`);
    writeFileSync(grok, `# >>> memindex grok MCP >>>\n[mcp_servers.mcp-search]\ncommand = "node"\nargs = ['/home/u/.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs']\n# <<< memindex grok MCP <<<\n`);
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const m = await import(${JSON.stringify(REPAIR)});
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      const after = m.detectIntegrationsNeedingRepair();
      console.log('@@' + JSON.stringify({ repaired, after }));
    `);
    expect(result).toEqual({ repaired: ['goose', 'grok'], after: [] });
    expect(readFileSync(goose, 'utf8')).toBe(`mcpServers:\n  memindex:\n    command: node\n    args:\n      - '${server.replace(/'/g, "''")}'\n`);
    expect(readFileSync(grok, 'utf8')).toBe(`# >>> memindex grok MCP >>>\n[mcp_servers.mcp-search]\ncommand = "node"\nargs = [${JSON.stringify(server)}]\n# <<< memindex grok MCP <<<\n`);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('keeps triple-quoted TOML and YAML block text in their own form when the new path has a space and an apostrophe', () => {
    home = path.join(root, "O'Neil Home");
    const stale = '/home/u/.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs';
    const server = path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    const goose = path.join(home, '.config/goose/config.yaml');
    const grok = path.join(home, '.grok/config.toml');
    mkdirSync(path.dirname(goose), { recursive: true });
    mkdirSync(path.dirname(grok), { recursive: true });
    const yaml = (script: string) => `mcpServers:\n  memindex:\n    command: node\n    args:\n      - >-\n        ${script}\n    enabled: true\n`;
    const toml = (script: string) => `# >>> memindex grok MCP >>>\n[mcp_servers.mcp-search]\ncommand = "node"\nargs = ['''${script}''']\n# <<< memindex grok MCP <<<\n`;
    writeFileSync(goose, yaml(stale));
    writeFileSync(grok, toml(stale));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const m = await import(${JSON.stringify(REPAIR)});
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      console.log('@@' + JSON.stringify({ repaired, after: m.detectIntegrationsNeedingRepair() }));
    `);
    expect(result).toEqual({ repaired: ['goose', 'grok'], after: [] });
    expect(readFileSync(goose, 'utf8')).toBe(yaml(server));
    expect(readFileSync(grok, 'utf8')).toBe(toml(server));
    expect((Bun.TOML.parse(readFileSync(grok, 'utf8')) as any).mcp_servers['mcp-search'].args).toEqual([server]);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('calls a Muse service current when it starts the worker MEMINDEX_WORKER_SCRIPT_PATH names', () => {
    const named = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/worker-service.cjs');
    const unitPath = path.join(home, '.config/systemd/user/memindex-worker.service');
    mkdirSync(path.dirname(named), { recursive: true });
    writeFileSync(named, '');
    mkdirSync(path.dirname(unitPath), { recursive: true });
    writeFileSync(unitPath, `[Service]\nExecStart=/usr/bin/bun "${named}" --daemon\n`);
    const probe = (value: string) => runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      process.env.MEMINDEX_WORKER_SCRIPT_PATH = ${JSON.stringify(value)};
      const m = await import(${JSON.stringify(REPAIR)});
      console.log('@@' + JSON.stringify(m.detectIntegrationsNeedingRepair()));
    `);
    expect(probe('')).toEqual(['muse-agent']);
    expect(probe(named)).toEqual([]);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('records Muse receipt before writing settings so a failed receipt write can be retried', () => {
    const stale = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
    const server = path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    const owned = { transport: 'stdio', command: 'node', args: [stale], env: {} };
    const settingsPath = path.join(home, '.config/muse/settings.json');
    const receiptPath = path.join(home, '.config/muse/.memindex-install.json');
    mkdirSync(path.dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ schema_version: 1, mcp_servers: { 'mcp-search': owned } }, null, 2));
    writeFileSync(receiptPath, JSON.stringify({ schema_version: 1, hooks: {}, mcp: [owned] }, null, 2));
    chmodSync(receiptPath, 0o444);
    try {
      const denied = runChild(`const { writable } = await import(${JSON.stringify(REPAIR)}); console.log('@@' + JSON.stringify(!writable(${JSON.stringify(receiptPath)})));`);
      if (!denied) return;
      const first = runChild(`${SETUP}
        writeRelease(join(market, 'plugin'), '1.8.10', true);
        const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
        const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
        console.log('@@' + JSON.stringify({ repaired, printed: captured }));
      `);
      expect(first.repaired).toEqual([]);
      expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcp_servers['mcp-search'].args).toEqual([stale]);
    } finally {
      chmodSync(receiptPath, 0o644);
    }
    const second = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const { uninstallMuseHooks } = await import(${JSON.stringify(path.join(REPO, 'src/services/integrations/MuseHooksInstaller.ts'))});
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      const receiptMcp = JSON.parse(readFileSync(${JSON.stringify(receiptPath)}, 'utf8')).mcp;
      const code = await capture(() => uninstallMuseHooks());
      const after = JSON.parse(readFileSync(${JSON.stringify(settingsPath)}, 'utf8'));
      console.log('@@' + JSON.stringify({ repaired, receiptMcp, code, removed: !after.mcp_servers?.['mcp-search'] }));
    `);
    expect(second).toEqual({ repaired: ['muse'], receiptMcp: [owned, { ...owned, args: [server] }], code: 0, removed: true });
  }, 60_000);

  it.skipIf(process.platform === 'win32')('records Muse command-only repairs in the receipt only when the original entry matched the receipt', () => {
    const bin = path.join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const real = path.join(root, 'Cellar-now', 'node');
    mkdirSync(path.dirname(real), { recursive: true });
    writeFileSync(real, '');
    symlinkSync(real, path.join(bin, 'node'));
    const gone = '/opt/homebrew/Cellar/node/22.0.0/bin/node';
    const link = path.join(bin, 'node');
    const server = path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    const owned = { transport: 'stdio', command: gone, args: [server], env: {} };
    const settingsPath = path.join(home, '.config/muse/settings.json');
    const receiptPath = path.join(home, '.config/muse/.memindex-install.json');
    mkdirSync(path.dirname(settingsPath), { recursive: true });

    // Case 1: untouched owned entry with only a stale Homebrew command -> receipt records new command, uninstall removes it.
    writeFileSync(settingsPath, JSON.stringify({ schema_version: 1, mcp_servers: { 'mcp-search': owned } }, null, 2));
    writeFileSync(receiptPath, JSON.stringify({ schema_version: 1, hooks: {}, mcp: [owned] }, null, 2));
    const untouched = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const { uninstallMuseHooks } = await import(${JSON.stringify(path.join(REPO, 'src/services/integrations/MuseHooksInstaller.ts'))});
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      const repairedEntry = JSON.parse(readFileSync(${JSON.stringify(settingsPath)}, 'utf8')).mcp_servers['mcp-search'];
      const code = await capture(() => uninstallMuseHooks());
      const after = JSON.parse(readFileSync(${JSON.stringify(settingsPath)}, 'utf8'));
      console.log('@@' + JSON.stringify({ repaired, repairedEntry, code, removed: !after.mcp_servers?.['mcp-search'] }));
    `);
    expect(untouched.repaired).toEqual(['muse']);
    expect(untouched.repairedEntry).toEqual({ ...owned, command: link });
    expect(untouched.code).toBe(0);
    expect(untouched.removed).toBe(true);

    // Case 2: user-edited entry -> repaired in settings, NOT recorded in receipt, uninstall leaves it alone.
    const userEdited = { ...owned, env: { CUSTOM: '1' } };
    writeFileSync(settingsPath, JSON.stringify({ schema_version: 1, mcp_servers: { 'mcp-search': userEdited } }, null, 2));
    writeFileSync(receiptPath, JSON.stringify({ schema_version: 1, hooks: {}, mcp: [owned] }, null, 2));
    const edited = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const { uninstallMuseHooks } = await import(${JSON.stringify(path.join(REPO, 'src/services/integrations/MuseHooksInstaller.ts'))});
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      const receiptMcp = JSON.parse(readFileSync(${JSON.stringify(receiptPath)}, 'utf8')).mcp;
      const code = await capture(() => uninstallMuseHooks());
      const after = JSON.parse(readFileSync(${JSON.stringify(settingsPath)}, 'utf8'));
      console.log('@@' + JSON.stringify({ repaired, receiptMcp, code, removed: !after.mcp_servers?.['mcp-search'] }));
    `);
    expect(edited.repaired).toEqual(['muse']);
    expect(edited.receiptMcp).toEqual([owned]);
    expect(edited.code).toBe(0);
    expect(edited.removed).toBe(false);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('keeps hook diagnostics from other tools and reports an unreadable hook file', () => {
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    const cursorHooks = path.join(home, '.cursor/hooks.json');
    mkdirSync(path.dirname(cursorHooks), { recursive: true });
    writeFileSync(cursorHooks, JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: `bun "${runner}" hook cursor session-init` }] } }));
    // Make Kimi's config.toml a directory so reading it throws EISDIR.
    const kimiConfig = path.join(home, '.kimi-code/config.toml');
    mkdirSync(kimiConfig, { recursive: true });
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      const out = m.findOutOfDateTools();
      console.log('@@' + JSON.stringify({ hooks: out.hooks, manual: out.manual.map(i => [i.id, i.file, i.problem]) }));
    `);
    expect(result.hooks).toEqual(['cursor']);
    expect(result.manual).toContainEqual(['kimi', kimiConfig, 'its hook file could not be read']);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('checks hook file write permission before a real hook save so a read-only file is left alone', () => {
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    const cursorHooks = path.join(home, '.cursor/hooks.json');
    mkdirSync(path.dirname(cursorHooks), { recursive: true });
    const before = JSON.stringify({ hooks: { beforeSubmitPrompt: [{ command: `bun "${runner}" hook cursor session-init` }] } });
    writeFileSync(cursorHooks, before);
    chmodSync(cursorHooks, 0o444);
    try {
      const denied = runChild(`const { writable } = await import(${JSON.stringify(REPAIR)}); console.log('@@' + JSON.stringify(!writable(${JSON.stringify(cursorHooks)})));`);
      if (!denied) return;
      const result = runChild(`${SETUP}
        writeRelease(join(market, 'plugin'), '1.8.10', true);
        const { migrateInstalledHookCommands } = await import(${JSON.stringify(MIGRATE)});
        const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
        const hookFiles = migrateInstalledHookCommands({ hookScriptPath: join(market, 'plugin', 'scripts', 'hook-runner.cjs') });
        const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }, undefined, hookFiles));
        console.log('@@' + JSON.stringify({ hookFiles, repaired, printed: captured }));
      `);
      expect(result.hookFiles).toEqual([]);
      expect(result.repaired).toEqual([]);
      expect(readFileSync(cursorHooks, 'utf8')).toBe(before);
      expect(result.printed).toEqual([
        '  Needs you: Cursor: its hook file cannot be written.\n    File: ~/.cursor/hooks.json\n    Make it writable, then run npx memindex@latest update.',
      ]);
    } finally {
      chmodSync(cursorHooks, 0o644);
    }
  }, 60_000);

  it.skipIf(process.platform === 'win32')('reports a wrapped broken hook even when the same file has a repairable hook', () => {
    const runner = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/hook-runner.cjs');
    const cursorHooks = path.join(home, '.cursor/hooks.json');
    mkdirSync(path.dirname(cursorHooks), { recursive: true });
    writeFileSync(cursorHooks, JSON.stringify({
      hooks: {
        beforeSubmitPrompt: [
          { command: `bun "${runner}" hook cursor session-init` },
          { command: `nice -n 5 bun "${runner}" hook cursor session-init` },
        ],
      },
    }));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      const out = m.findOutOfDateTools();
      console.log('@@' + JSON.stringify({ hooks: out.hooks, manual: out.manual.map(i => [i.id, i.file, i.problem]) }));
    `);
    expect(result.hooks).toEqual(['cursor']);
    expect(result.manual).toEqual([['cursor', cursorHooks, 'a hook runs a MemIndex file that no longer exists']]);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('treats an empty or file-only current-version cache folder as stale for Codex and T3 Claude', () => {
    mkdirSync(path.join(home, '.codex'), { recursive: true });
    writeFileSync(path.join(home, '.codex/config.toml'), '[plugins."memindex@memindex-local"]\nenabled = true\n');
    // Empty directory named 1.8.10 for Codex
    mkdirSync(path.join(home, '.codex/plugins/cache/memindex-local/memindex/1.8.10'), { recursive: true });
    // T3 Claude with a regular file named 1.8.10
    const t3Claude = path.join(home, 't3-claude');
    mkdirSync(path.join(t3Claude, 'plugins/cache/memindex/memindex'), { recursive: true });
    writeFileSync(path.join(t3Claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'memindex@memindex': true } }));
    writeFileSync(path.join(t3Claude, 'plugins/cache/memindex/memindex/1.8.10'), 'not a directory');
    mkdirSync(path.join(home, '.t3/userdata'), { recursive: true });
    writeFileSync(path.join(home, '.t3/userdata/settings.json'), JSON.stringify({
      providerInstances: { claude: { driver: 'claudeAgent', config: { homePath: t3Claude } } },
    }));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const m = await import(${JSON.stringify(REPAIR)});
      console.log('@@' + JSON.stringify(m.findOutOfDateTools().setup));
    `);
    expect(result).toEqual(['codex-cli', 't3code']);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('picks T3 Code refresh providers by driver and home folder when Codex and Claude share a home', () => {
    const shared = path.join(home, 't3-shared');
    mkdirSync(shared, { recursive: true });
    writeFileSync(path.join(shared, 'config.toml'), '[plugins."memindex@memindex-local"]\nenabled = true\n');
    const calls = path.join(root, 'codex-calls.txt');
    mkdirSync(path.join(root, 'bin'), { recursive: true });
    writeFileSync(path.join(root, 'bin', 'codex'), `#!/bin/sh
echo "$CODEX_HOME $*" >> ${JSON.stringify(calls)}
case "$*" in
  "plugin add memindex-hooks@"*)
    dir="$CODEX_HOME/plugins/cache/memindex-local/memindex-hooks"
    mkdir -p "$dir" && cp -R "$HOME/.claude/plugins/marketplaces/memindex/integrations/codex-hooks" "$dir/1.0.0.new" && rm -rf "$dir/1.0.0" && mv "$dir/1.0.0.new" "$dir/1.0.0"
    ;;
  "plugin add"*)
    dir="$CODEX_HOME/plugins/cache/memindex-local/memindex/1.8.10"
    mkdir -p "$dir/.codex-plugin" "$dir/hooks" "$dir/scripts"
    touch "$dir/.mcp.json" "$dir/.codex-plugin/plugin.json" "$dir/hooks/codex-hooks.json" "$dir/scripts/worker-service.cjs" "$dir/scripts/hook-runner.cjs" "$dir/scripts/mcp-server.cjs"
    ;;
esac
exit 0
`);
    chmodSync(path.join(root, 'bin', 'codex'), 0o755);
    mkdirSync(path.join(home, '.t3/userdata'), { recursive: true });
    writeFileSync(path.join(home, '.t3/userdata/settings.json'), JSON.stringify({
      providerInstances: {
        codex: { driver: 'codex', config: { homePath: shared } },
        claude: { driver: 'claudeAgent', config: { homePath: shared, launchArgs: '--disable-all-hooks' } },
      },
    }));
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      for (const f of ['.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json', 'plugin/.mcp.json', 'plugin/hooks/codex-hooks.json']) {
        mkdirSync(join(market, f, '..'), { recursive: true }); cpSync(join(repo, f), join(market, f));
      }
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      console.log('@@' + JSON.stringify({ repaired, printed: captured }));
    `);
    expect(result.repaired).toEqual(['t3code']);
    expect(readFileSync(calls, 'utf8')).toContain('plugin add memindex@memindex-local');
    expect(existsSync(path.join(shared, 'settings.json'))).toBe(false);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('refreshes only the worker reference in a stale Muse agent systemd unit without recreating the transcript watch', () => {
    const staleWorker = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/worker-service.cjs');
    const currentWorker = path.join(home, '.claude/plugins/marketplaces/memindex/plugin/scripts/worker-service.cjs');
    const unitPath = path.join(home, '.config/systemd/user/memindex-worker.service');
    mkdirSync(path.dirname(unitPath), { recursive: true });
    const unitBefore = `[Unit]\nDescription=Custom Muse Worker\n\n[Service]\nEnvironment=CUSTOM_VAR=1\nExecStart="/usr/bin/bun" --no-install "${staleWorker}" --daemon\nRestart=always\n`;
    writeFileSync(unitPath, unitBefore);
    const watchPath = path.join(home, '.memindex/transcript-watch.json');
    mkdirSync(path.dirname(watchPath), { recursive: true });
    const watchBefore = JSON.stringify({
      version: 1,
      schemas: {},
      watches: [{ name: 'muse-agent', schema: 'muse-agent', path: '/custom/sessions/*.jsonl', workspace: '/custom', project: 'custom-muse' }],
    }, null, 2);
    writeFileSync(watchPath, watchBefore);
    const result = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      const m = await import(${JSON.stringify(REPAIR)});
      const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }));
      const after = m.detectIntegrationsNeedingRepair();
      console.log('@@' + JSON.stringify({ repaired, after }));
    `);
    expect(result).toEqual({ repaired: ['muse-agent'], after: [] });
    const unitAfter = readFileSync(unitPath, 'utf8');
    expect(unitAfter).toContain(currentWorker);
    expect(unitAfter).toContain('Description=Custom Muse Worker');
    expect(unitAfter).toContain('Environment=CUSTOM_VAR=1');
    expect(readFileSync(watchPath, 'utf8')).toBe(watchBefore);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('excludes a tool whose setup repair failed from repaired and shows its setup error in the report', () => {
    const stale = path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs');
    const hermesDir = path.join(home, '.hermes');
    const pluginDir = path.join(hermesDir, 'plugins', 'memindex');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(path.join(pluginDir, 'plugin.py'), '# old hermes plugin\n');
    writeFileSync(path.join(hermesDir, 'config.yaml'), `mcp_servers:\n  memindex:\n    command: node\n    args:\n      - "${stale}"\n`);
    chmodSync(pluginDir, 0o555);
    try {
      const denied = runChild(`const { writable } = await import(${JSON.stringify(REPAIR)}); console.log('@@' + JSON.stringify(!writable(${JSON.stringify(path.join(pluginDir, 'probe'))})));`);
      if (!denied) return;
      const result = runChild(`${SETUP}
        writeRelease(join(market, 'plugin'), '1.8.10', true);
        cpSync(join(repo, 'integrations'), join(market, 'integrations'), { recursive: true });
        const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
        let report;
        const repaired = await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }, undefined, [], { onReport: r => { report = r; } }));
        console.log('@@' + JSON.stringify({ repaired, report, printed: captured }));
      `);
      expect(result.repaired).not.toContain('hermes');
      expect(result.report.repaired).not.toContain('hermes');
      const hermesFailure = result.report.notRepaired.find((item: { id: string; reason: string }) => item.id === 'hermes');
      expect(hermesFailure).toBeDefined();
      expect(hermesFailure.reason).not.toBe('its MemIndex copy is still out of date');
      expect(hermesFailure.reason.toLowerCase()).toMatch(/eacces|permission|failed|hermes/);
      const inTerminal = runChild(`${SETUP}
        writeRelease(join(market, 'plugin'), '1.8.10', true);
        cpSync(join(repo, 'integrations'), join(market, 'integrations'), { recursive: true });
        process.stdin.isTTY = process.stdout.isTTY = true;
        const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
        let report;
        await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }, undefined, [], { onReport: r => { report = r; } }));
        console.log('@@' + JSON.stringify(report.notRepaired.find(item => item.id === 'hermes')?.reason ?? ''));
      `);
      expect(inTerminal).toMatch(/EACCES|permission denied/i);
      expect(result.printed).toEqual([]);
    } finally {
      chmodSync(pluginDir, 0o755);
    }
  }, 60_000);

  it.each([['without a terminal', false], ['in a terminal', true]])('names the cause, not the follow-up instruction, when a failed setup prints both (%s)', (_name, terminal) => {
    const pluginDir = path.join(home, '.hermes', 'plugins', 'memindex');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(path.join(pluginDir, 'plugin.py'), '# old hermes plugin\n');
    writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'memory: { provider: other }\n');
    const reason = runChild(`${SETUP}
      writeRelease(join(market, 'plugin'), '1.8.10', true);
      cpSync(join(repo, 'integrations'), join(market, 'integrations'), { recursive: true });
      process.stdin.isTTY = process.stdout.isTTY = ${terminal};
      const { repairOutOfDateTools } = await import(${JSON.stringify(INSTALL)});
      let report;
      await capture(() => repairOutOfDateTools({ warnings: [], failedIDEs: [] }, undefined, [], { onReport: r => { report = r; } }));
      console.log('@@' + JSON.stringify(report.notRepaired.find(item => item.id === 'hermes')?.reason ?? ''));
    `);
    expect(reason).toStartWith('Hermes config.yaml was not changed:');
  }, 60_000);
});

describe('npx memindex doctor', () => {
  it('names each other tool still set up for an older copy, with the fix, and says ok when there is none', async () => {
    const { otherToolsCheck } = await import(path.join(REPO, 'src/npx-cli/commands/doctor.ts'));
    const labels = [{ id: 'codex-cli', label: 'Codex CLI' }, { id: 'antigravity', label: 'Antigravity' }];
    expect(otherToolsCheck(['codex-cli', 'antigravity'], labels)).toEqual({
      name: 'Other agent tools', status: 'warn', required: false,
      detail: 'Codex CLI, Antigravity are set up for an older copy of MemIndex. Fix: npx memindex@latest update.\nIf update cannot refresh Codex, run codex plugin add memindex@memindex-local to see why.',
    });
    expect(otherToolsCheck(['antigravity'], labels).detail).toBe('Antigravity is set up for an older copy of MemIndex. Fix: npx memindex@latest update.');
    expect(otherToolsCheck([], labels)).toEqual({ name: 'Other agent tools', status: 'ok', detail: 'MemIndex is current in every tool doctor checks', required: false });
  });
});

describe('the block update prints after repairing other tools', () => {
  it('names the repaired tools once, then what needs the user, what failed and what update does not cover', async () => {
    const { describeRepairReport } = await import(INSTALL);
    const ides = [{ id: 'cursor', label: 'Cursor' }, { id: 'codex-cli', label: 'Codex CLI' }, { id: 'warp', label: 'Warp' }, { id: 'dsh', label: 'DeepSeek Harness' }];
    expect(describeRepairReport({
      repaired: ['codex-cli', 'cursor', 'gemini-cli'],
      needsYou: [{ id: 'warp', problem: 'its settings file is not valid JSON', file: '/h/.warp/.mcp.json', fix: 'Fix it by hand, then run npx memindex@latest update.' }],
      notRepaired: [{ id: 'cursor', reason: 'permission denied' }],
      notCovered: ['dsh'],
      note: 'MemIndex is running from a folder named by its version.',
    }, ides)).toEqual([
      'Repaired MemIndex in 3 other tools: Codex CLI, Cursor, Gemini CLI. Restart them if they are open.',
      'Needs you: Warp: its settings file is not valid JSON.\n    File: /h/.warp/.mcp.json\n    Fix it by hand, then run npx memindex@latest update.',
      'Not repaired: Cursor: permission denied.\n    Run: npx memindex install --ide cursor',
      'Not covered by update: DeepSeek Harness.\n    If its memory stops working, run: npx memindex install --ide dsh',
      'Note: MemIndex is running from a folder named by its version.',
    ]);
    expect(describeRepairReport({ repaired: ['cursor'], needsYou: [], notRepaired: [], notCovered: [], note: null }, ides))
      .toEqual(['Repaired MemIndex in one other tool: Cursor. Restart it if it is open.']);
    expect(describeRepairReport({ repaired: [], needsYou: [], notRepaired: [], notCovered: [], note: null }, ides)).toEqual([]);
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
