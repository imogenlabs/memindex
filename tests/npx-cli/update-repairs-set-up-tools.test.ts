import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { getNodeAbsolutePath } from '../../src/services/integrations/install-paths.js';

const REPO = path.resolve(import.meta.dir, '../..');
const INSTALL = path.join(REPO, 'src/npx-cli/commands/install.ts');
const DETECT = path.join(REPO, 'src/npx-cli/install/set-up-integrations.ts');
const MIGRATE = path.join(REPO, 'src/npx-cli/install/migrate-hook-commands.ts');
const KIMI = path.join(REPO, 'src/services/integrations/KimiHooksInstaller.ts');

// Every tool update can re-run. Windsurf is set up too: update repairs it through the hook migrator.
const TOOLS = ['cursor', 'windsurf', 'antigravity', 'kimi', 'devin', 'muse', 'grok', 'copilot-cli',
  'hermes', 'pi', 'omp', 'openclaw', 'goose', 'warp', 'codex-cli'];

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'update-repairs-')); });
afterEach(() => { removeTree(root, tmpdir()); });

/** Runs a script in a child with HOME and every tool home inside the throwaway folder. */
function runChild(script: string, cwd: string): string {
  const home = path.join(root, 'home');
  const file = path.join(root, `child-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(file, script);
  const child = spawnSync(process.execPath, [file], {
    cwd, encoding: 'utf8', timeout: 180_000,
    env: {
      ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      XDG_CONFIG_HOME: path.join(home, '.config'), MEMINDEX_DATA_DIR: path.join(home, '.memindex'),
      CODEX_HOME: '', GROK_HOME: '', HERMES_HOME: '', COPILOT_HOME: '', KIMI_CODE_HOME: '', PI_CODING_AGENT_DIR: '',
      PI_CONFIG_DIR: '', OPENCLAW_HOME: '', OPENCLAW_CONFIG_DIR: '', GEMINI_CLI_HOME: '', CLAUDE_PLUGIN_ROOT: '',
      PLUGIN_ROOT: '', MEMINDEX_DEV_HOOK_SOURCE: '0', MEMINDEX_WORKER_SCRIPT_PATH: '',
      PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
    },
  });
  if (child.status !== 0) throw new Error(`child failed (${child.status}): ${child.stderr}\n${child.stdout.slice(-4000)}`);
  const line = child.stdout.split('\n').find(l => l.startsWith('@@'));
  if (!line) throw new Error(`no result line: ${child.stdout.slice(-4000)}`);
  return line.slice(2);
}

function fakeCodex(): string {
  const bin = path.join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const calls = path.join(root, 'codex-calls.txt');
  writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
echo "$*" >> ${JSON.stringify(calls)}
case "$*" in
  --version) echo "codex-cli 0.177.3" ;;
  "plugin list"*) echo '{"installed":[{"pluginId":"memindex@memindex-local","installed":true}]}' ;;
esac
exit 0
`);
  chmodSync(path.join(bin, 'codex'), 0o755);
  return calls;
}

describe.skipIf(process.platform === 'win32')('npx memindex update repairs every tool already set up', () => {
  it('repairs paths into a deleted version folder, writes nothing into the project, and a second update changes nothing', () => {
    const calls = fakeCodex();
    const project = path.join(root, 'project');
    mkdirSync(project, { recursive: true });
    const result = JSON.parse(runChild(`
      import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync, cpSync } from 'node:fs';
      import { join } from 'node:path';
      import { createHash } from 'node:crypto';
      const repo = ${JSON.stringify(REPO)};
      const home = process.env.HOME;
      const claude = process.env.CLAUDE_CONFIG_DIR;
      const market = join(claude, 'plugins', 'marketplaces', 'memindex');
      const cache = join(claude, 'plugins', 'cache', 'memindex', 'memindex', '1.8.2');
      const writeRoot = (dir, complete) => {
        mkdirSync(join(dir, 'scripts'), { recursive: true });
        for (const s of ['mcp-server.cjs', 'hook-runner.cjs', 'worker-service.cjs']) writeFileSync(join(dir, 'scripts', s), '// fixture\\n');
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'memindex-plugin', dependencies: { 'fixture-dep': '1.0.0' } }));
        if (complete) { mkdirSync(join(dir, 'node_modules', 'fixture-dep'), { recursive: true }); writeFileSync(join(dir, 'node_modules', 'fixture-dep', 'package.json'), '{}'); }
      };
      // The old install: only the 1.8.2 version folder has its dependencies, so tools are pointed there.
      writeRoot(join(market, 'plugin'), false);
      writeRoot(cache, true);
      writeFileSync(join(market, 'package.json'), '{"version":"1.8.2"}');
      cpSync(join(repo, 'integrations'), join(market, 'integrations'), { recursive: true });
      for (const f of ['.agents/plugins/marketplace.json', 'plugin/.codex-plugin/plugin.json', 'plugin/.mcp.json', 'plugin/hooks/codex-hooks.json', 'plugin/skills/mem-search/SKILL.md', 'LICENSE', 'NOTICE']) {
        mkdirSync(join(market, f, '..'), { recursive: true }); cpSync(join(repo, f), join(market, f));
      }
      // Built bundles that only a release build makes: small stand-ins are enough to copy.
      mkdirSync(join(market, 'dist', 'pi-extension'), { recursive: true });
      writeFileSync(join(market, 'dist', 'pi-extension', 'index.js'), 'export default () => {};\\n');
      for (const [name, from] of [['LICENSE.txt', 'integrations/pi/THIRD-PARTY-LICENSE.txt'], ['UPSTREAM-LICENSE.txt', 'LICENSE'], ['UPSTREAM-NOTICE.txt', 'NOTICE'], ['TYPEBOX-LICENSE.txt', 'integrations/pi/TYPEBOX-LICENSE.txt'], ['TYPEBOX-PROVENANCE.json', 'integrations/pi/TYPEBOX-PROVENANCE.json']]) cpSync(join(repo, from), join(market, 'dist', 'pi-extension', name));
      mkdirSync(join(market, 'integrations', 'openclaw', 'dist'), { recursive: true });
      writeFileSync(join(market, 'integrations', 'openclaw', 'dist', 'index.js'), 'export default {};\\n');
      mkdirSync(join(home, '.warp'), { recursive: true }); // Warp writes its settings only when Warp is installed
      mkdirSync(join(home, '.codex'), { recursive: true });
      writeFileSync(join(home, '.codex', 'config.toml'), '[plugins."someone-else@market"]\\nenabled = true\\n');

      const { makeIDETask, resolveUnconfiguredUpdateIDEs } = await import(${JSON.stringify(INSTALL)});
      const { migrateInstalledHookCommands } = await import(${JSON.stringify(MIGRATE)});
      const run = async (id, update) => { const summary = { warnings: [], failedIDEs: [] }; const title = await makeIDETask(id, summary, undefined, update).task(() => {}); return { title, failed: summary.failedIDEs.length > 0 }; };
      const walk = (dir, out = []) => { if (!existsSync(dir)) return out; for (const n of readdirSync(dir)) { const p = join(dir, n); const s = statSync(p, { throwIfNoEntry: false }); if (!s) continue; if (s.isDirectory()) { if (p !== claude && p !== join(home, '.memindex') && p !== join(home, 'Library')) walk(p, out); } else out.push(p); } return out; };
      const snapshot = () => Object.fromEntries(walk(home).map(f => [f.slice(home.length), createHash('sha256').update(readFileSync(f)).digest('hex')]));
      const pinned = () => walk(home).filter(f => readFileSync(f, 'utf8').includes('/cache/memindex/memindex/1.8.2/')).map(f => f.slice(home.length));

      const installFailures = [];
      for (const id of ${JSON.stringify(TOOLS)}) if ((await run(id, false)).failed) installFailures.push(id);
      const pinnedAfterInstall = pinned();
      for (const f of ['.github', 'WARP.md', '.windsurf']) rmSync(join(process.cwd(), f), { recursive: true, force: true });

      // Claude Code replaces 1.8.2 with a complete new release and deletes the old folder.
      rmSync(cache, { recursive: true, force: true });
      writeRoot(join(market, 'plugin'), true);
      writeFileSync(join(market, 'package.json'), '{"version":"1.8.10"}');

      // The real update chooses the tools first, then rewrites hook commands, then runs each tool's setup.
      const update = async () => {
        const selected = resolveUnconfiguredUpdateIDEs().filter(id => id !== 'claude-code' && id !== 'opencode');
        migrateInstalledHookCommands({ hookScriptPath: join(market, 'plugin', 'scripts', 'hook-runner.cjs') });
        const failures = [];
        for (const id of selected) if ((await run(id, true)).failed) failures.push(id);
        return { selected, failures };
      };
      const codexLinesBefore = existsSync(${JSON.stringify(calls)}) ? readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').length : 0;
      const first = await update();
      const codexInUpdate = readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').slice(codexLinesBefore);
      const afterFirst = snapshot();
      const stillPinned = pinned();
      const second = await update();
      const afterSecond = snapshot();
      const changedBySecond = Object.keys(afterSecond).filter(f => afterSecond[f] !== afterFirst[f]);
      const projectFiles = ['.github', 'WARP.md', '.windsurf'].filter(f => existsSync(join(process.cwd(), f)));
      console.log('@@' + JSON.stringify({ installFailures, pinnedAfterInstall, first, second, stillPinned, changedBySecond, codexInUpdate, projectFiles }));
    `, project));

    expect(result.installFailures).toEqual([]);
    // The fixture really is the broken state: tools named the 1.8.2 folder before the update.
    expect(result.pinnedAfterInstall.length).toBeGreaterThan(10);
    expect(result.first.failures).toEqual([]);
    expect([...result.first.selected].sort()).toEqual(TOOLS.filter(id => id !== 'windsurf').sort());
    // Only Muse's ownership receipt keeps the old command, so uninstall can still remove it.
    expect(result.stillPinned).toEqual(['/.config/muse/.memindex-install.json']);
    expect(result.codexInUpdate).toContain('plugin add memindex@memindex-local');
    expect(result.projectFiles).toEqual([]);
    expect(result.second.failures).toEqual([]);
    // Once repaired, only the tools that hold a copy of MemIndex files are refreshed again (and Codex,
    // whose fake never writes a copy); settings that are already current are left alone.
    expect([...result.second.selected].sort()).toEqual(['codex-cli', 'hermes', 'omp', 'openclaw', 'pi']);
    expect(result.changedBySecond.filter((f: string) => !f.endsWith('codex-calls.txt'))).toEqual([]);
  }, 180_000);

  it('leaves a home where no tool has MemIndex untouched and selects nothing beyond Claude Code', () => {
    const home = path.join(root, 'home');
    const files: Record<string, string> = {
      '.cursor/mcp.json': JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['someone-else'] } } }),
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
    const detected = JSON.parse(runChild(`
      const { detectSetUpIntegrations } = await import(${JSON.stringify(DETECT)});
      console.log('@@' + JSON.stringify(detectSetUpIntegrations()));
    `, root));
    expect(detected).toEqual([]);
    for (const [rel, text] of Object.entries(files)) expect(readFileSync(path.join(home, rel), 'utf8')).toBe(text);
  }, 60_000);

  it('keeps a Kimi mcp-search server that is not MemIndex and rewrites one that is', () => {
    const home = path.join(root, 'home');
    const plugin = path.join(home, '.claude', 'plugins', 'marketplaces', 'memindex', 'plugin');
    mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
    writeFileSync(path.join(plugin, 'scripts', 'mcp-server.cjs'), '');
    writeFileSync(path.join(plugin, 'package.json'), '{}');
    const mcp = path.join(home, '.kimi-code', 'mcp.json');
    mkdirSync(path.dirname(mcp), { recursive: true });
    const theirs = { command: 'npx', args: ['their-search'] };
    writeFileSync(mcp, JSON.stringify({ mcpServers: { 'mcp-search': theirs } }));
    runChild(`const k = await import(${JSON.stringify(KIMI)}); console.log('@@' + k.configureKimiMcp());`, root);
    expect(JSON.parse(readFileSync(mcp, 'utf8')).mcpServers['mcp-search']).toEqual(theirs);

    const stale = path.join(home, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.8.2', 'scripts', 'mcp-server.cjs');
    writeFileSync(mcp, JSON.stringify({ mcpServers: { 'mcp-search': { type: 'stdio', command: 'node', args: [stale] } } }));
    runChild(`const k = await import(${JSON.stringify(KIMI)}); console.log('@@' + k.configureKimiMcp());`, root);
    const rewritten = JSON.parse(readFileSync(mcp, 'utf8')).mcpServers['mcp-search'];
    expect(rewritten.args).toEqual([path.join(plugin, 'scripts', 'mcp-server.cjs')]);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('which set-up tools update re-runs', () => {
  it('re-runs a tool only when its MemIndex paths are missing, version-pinned or on a Homebrew version folder', () => {
    const home = path.join(root, 'home');
    const plugin = path.join(home, '.claude', 'plugins', 'marketplaces', 'memindex', 'plugin', 'scripts', 'mcp-server.cjs');
    mkdirSync(path.dirname(plugin), { recursive: true });
    writeFileSync(plugin, '');
    const write = (rel: string, value: unknown) => {
      mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
      writeFileSync(path.join(home, rel), JSON.stringify(value));
    };
    // Current and customized by the user: must be left alone.
    write('.cursor/mcp.json', { mcpServers: { memindex: { command: 'node', args: [plugin], env: { MEMINDEX_X: '1' } } } });
    // Pinned to a version folder that no longer exists.
    write('.gemini/config/mcp_config.json', { mcpServers: { memindex: { command: 'node', args: [path.join(home, '.claude/plugins/cache/memindex/memindex/1.8.2/scripts/mcp-server.cjs')] } } });
    // Stable script, but started through a Homebrew runtime inside a version folder.
    write('.warp/.mcp.json', { mcpServers: { memindex: { command: '/opt/homebrew/Cellar/node/25.8.1_1/bin/node', args: [plugin] } } });
    const result = JSON.parse(runChild(`
      const m = await import(${JSON.stringify(DETECT)});
      console.log('@@' + JSON.stringify({ present: m.detectSetUpIntegrations(), repair: m.detectIntegrationsNeedingRepair() }));
    `, root));
    expect(result.present).toEqual(['cursor', 'antigravity', 'warp']);
    expect(result.repair).toEqual(['antigravity', 'warp']);
  }, 60_000);
});

describe('the line update prints before repairing other tools', () => {
  it('names the tools by their labels and says why, and prints nothing when only Claude Code is refreshed', async () => {
    const { describeUpdateRepairs } = await import(INSTALL);
    const ides = [{ id: 'cursor', label: 'Cursor' }, { id: 'codex-cli', label: 'Codex CLI' }, { id: 'antigravity', label: 'Antigravity' }];
    expect(describeUpdateRepairs(['claude-code', 'opencode', 'codex-cli', 'antigravity'], ides))
      .toBe('Updating MemIndex in 2 other tools that use an older copy: Codex CLI, Antigravity');
    expect(describeUpdateRepairs(['claude-code', 'cursor'], ides)).toBe('Updating MemIndex in one other tool that uses an older copy: Cursor');
    expect(describeUpdateRepairs(['claude-code', 'opencode'], ides)).toBeNull();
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
