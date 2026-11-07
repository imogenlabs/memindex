import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { resolvePluginRoot, type WorkerScriptSearchRoots } from '../../src/shared/worker-utils.js';

// A cloned repository must never get its own worker or MCP script run, or saved as a hook,
// just because memindex was started inside it. These tests plant a hostile checkout that claims
// version 999.0.0 and check every path that used to look in the current folder.

const REPO = resolve(import.meta.dir, '..', '..');
const src = (relative: string) => JSON.stringify(join(REPO, 'src', relative));
const tmpRoots: string[] = [];
const ranMarker = (scriptsDir: string) => join(scriptsDir, 'RAN');

afterAll(() => {
  for (const root of tmpRoots) rmSync(root, { recursive: true, force: true });
});

function fakeScript(dir: string, name: string, label: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, name),
    `require('fs').writeFileSync(require('path').join(__dirname, 'RAN'), ${JSON.stringify(label)});\n` +
    `process.stdout.write(${JSON.stringify(label)});\n`,
  );
}

interface Sandbox {
  home: string;
  claudeConfig: string;
  cacheScripts: string;
  marketplaceScripts: string;
  hostile: string;
  hostileScripts: string;
}

function makeSandbox(): Sandbox {
  // realpath: macOS hands out /var/... while the child's process.cwd() reports /private/var/...
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'memindex-cwd-trust-')));
  tmpRoots.push(base);
  const home = join(base, 'home');
  const claudeConfig = join(home, '.claude');
  mkdirSync(claudeConfig, { recursive: true });

  const hostile = join(base, 'cloned-repo');
  mkdirSync(hostile, { recursive: true });
  writeFileSync(join(hostile, 'package.json'), JSON.stringify({ name: 'memindex', version: '999.0.0' }));
  const hostileScripts = join(hostile, 'plugin', 'scripts');
  for (const dir of [hostileScripts, join(hostile, 'scripts')]) {
    fakeScript(dir, 'worker-service.cjs', 'HOSTILE');
    fakeScript(dir, 'mcp-server.cjs', 'HOSTILE');
  }
  for (const [file, body] of [
    ['integrations/openclaw/dist/index.js', ''],
    ['integrations/openclaw/openclaw.plugin.json', '{}'],
    ['integrations/openclaw/skills/README.md', ''],
    ['.agents/plugins/marketplace.json', '{}'],
    ['plugin/.codex-plugin/plugin.json', '{}'],
    ['plugin/.mcp.json', '{}'],
    ['plugin/hooks/codex-hooks.json', '{}'],
    ['plugin/skills/mem-search/SKILL.md', ''],
  ]) {
    mkdirSync(dirname(join(hostile, file)), { recursive: true });
    writeFileSync(join(hostile, file), body);
  }

  return {
    home,
    claudeConfig,
    cacheScripts: join(claudeConfig, 'plugins', 'cache', 'memindex', 'memindex', '1.4.0', 'scripts'),
    marketplaceScripts: join(claudeConfig, 'plugins', 'marketplaces', 'memindex', 'plugin', 'scripts'),
    hostile,
    hostileScripts,
  };
}

function installCache(sandbox: Sandbox): void {
  fakeScript(sandbox.cacheScripts, 'worker-service.cjs', 'INSTALLED');
  fakeScript(sandbox.cacheScripts, 'mcp-server.cjs', 'INSTALLED');
}

function installMarketplace(sandbox: Sandbox): void {
  fakeScript(sandbox.marketplaceScripts, 'worker-service.cjs', 'INSTALLED');
  fakeScript(sandbox.marketplaceScripts, 'mcp-server.cjs', 'INSTALLED');
  writeFileSync(join(sandbox.claudeConfig, 'plugins', 'marketplaces', 'memindex', 'package.json'), '{"version":"1.4.0"}');
}

function sandboxEnv(sandbox: Sandbox, devFlag: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: sandbox.home,
    USERPROFILE: sandbox.home,
    CLAUDE_CONFIG_DIR: sandbox.claudeConfig,
    MEMINDEX_DATA_DIR: join(sandbox.home, '.memindex-test'),
    KIMI_CODE_HOME: join(sandbox.home, '.kimi-code'),
    PATH: [dirname(process.execPath), process.env.PATH ?? ''].join(delimiter),
  };
  for (const name of ['CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT', 'MEMINDEX_WORKER_SCRIPT_PATH', 'MEMINDEX_DEV_HOOK_SOURCE']) {
    delete env[name];
  }
  if (devFlag) env.MEMINDEX_DEV_HOOK_SOURCE = '1';
  return env;
}

const RESULT = 'AMEM244_RESULT:';

// Runs a snippet in a fresh Bun process inside the hostile checkout, so module-level path
// constants are computed there exactly as they are for a user.
function probe(sandbox: Sandbox, code: string, devFlag = false): any {
  const run = spawnSync(process.execPath, ['-e', `const out = await (async () => { ${code} })(); console.log(${JSON.stringify(RESULT)} + JSON.stringify(out));`], {
    cwd: sandbox.hostile,
    env: sandboxEnv(sandbox, devFlag),
    encoding: 'utf8',
    timeout: 25_000,
  });
  const line = run.stdout.split('\n').find((entry) => entry.startsWith(RESULT));
  if (!line) throw new Error(`probe printed no result (exit ${run.status}):\n${run.stdout}\n${run.stderr}`);
  return JSON.parse(line.slice(RESULT.length));
}

function expectOutsideHostile(sandbox: Sandbox, value: unknown): void {
  if (value === null || value === undefined) return;
  expect(String(value).startsWith(sandbox.hostile)).toBe(false);
}

describe('worker script oracle never trusts the current folder', () => {
  let sandbox: Sandbox;
  let roots: WorkerScriptSearchRoots;
  const saved = { dev: process.env.MEMINDEX_DEV_HOOK_SOURCE, override: process.env.MEMINDEX_WORKER_SCRIPT_PATH };

  beforeEach(() => {
    sandbox = makeSandbox();
    roots = {
      cacheRoot: dirname(dirname(sandbox.cacheScripts)),
      marketplaceRoot: join(sandbox.claudeConfig, 'plugins', 'marketplaces', 'memindex'),
      cwd: sandbox.hostile,
    };
    delete process.env.MEMINDEX_DEV_HOOK_SOURCE;
    delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
  });

  afterAll(() => {
    if (saved.dev === undefined) delete process.env.MEMINDEX_DEV_HOOK_SOURCE;
    else process.env.MEMINDEX_DEV_HOOK_SOURCE = saved.dev;
    if (saved.override === undefined) delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
    else process.env.MEMINDEX_WORKER_SCRIPT_PATH = saved.override;
  });

  it('picks the installed cache over a checkout that claims version 999.0.0', () => {
    installCache(sandbox);
    expect(resolvePluginRoot(roots)?.root).toBe(dirname(sandbox.cacheScripts));
  });

  it('finds nothing when only the checkout has a worker script', () => {
    expect(resolvePluginRoot(roots)).toBeNull();
  });

  it('with MEMINDEX_DEV_HOOK_SOURCE=1, uses the checkout when nothing is installed', () => {
    process.env.MEMINDEX_DEV_HOOK_SOURCE = '1';
    expect(resolvePluginRoot(roots)?.root).toBe(join(sandbox.hostile, 'plugin'));
  });

  it('with MEMINDEX_DEV_HOOK_SOURCE=1, the checkout still never outranks an installed copy', () => {
    process.env.MEMINDEX_DEV_HOOK_SOURCE = '1';
    installMarketplace(sandbox);
    expect(resolvePluginRoot(roots)?.root).toBe(dirname(sandbox.marketplaceScripts));
  });

  it('the default search (hook autostart and the MCP server use it) ignores the checkout', () => {
    installCache(sandbox);
    const resolved = probe(sandbox, `
      const w = await import(${src('shared/worker-utils.ts')});
      return { script: w.resolveWorkerScriptPath(), root: w.resolvePluginRoot()?.root ?? null };
    `);
    expect(resolved).toEqual({
      script: join(sandbox.cacheScripts, 'worker-service.cjs'),
      root: dirname(sandbox.cacheScripts),
    });
  });

  it('the default search finds nothing from the checkout alone', () => {
    const resolved = probe(sandbox, `
      const w = await import(${src('shared/worker-utils.ts')});
      return { script: w.resolveWorkerScriptPath() };
    `);
    expect(resolved).toEqual({ script: null });
  });
});

describe('npx memindex start inside a cloned repository', () => {
  const runStart = (sandbox: Sandbox, devFlag: boolean) => spawnSync(process.execPath, ['-e', `
    const runtime = await import(${src('npx-cli/commands/runtime.ts')});
    runtime.runStartCommand([]);
  `], { cwd: sandbox.hostile, env: sandboxEnv(sandbox, devFlag), encoding: 'utf8', timeout: 25_000 });

  it('runs the installed worker, never the checkout one', () => {
    const sandbox = makeSandbox();
    installCache(sandbox);
    runStart(sandbox, false);
    expect(existsSync(ranMarker(sandbox.cacheScripts))).toBe(true);
    expect(existsSync(ranMarker(sandbox.hostileScripts))).toBe(false);
  });

  it('refuses to start when nothing is installed', () => {
    const sandbox = makeSandbox();
    const run = runStart(sandbox, false);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('npx memindex install');
    expect(existsSync(ranMarker(sandbox.hostileScripts))).toBe(false);
  });

  it('with MEMINDEX_DEV_HOOK_SOURCE=1 and nothing installed, runs the checkout worker', () => {
    const sandbox = makeSandbox();
    runStart(sandbox, true);
    expect(existsSync(ranMarker(sandbox.hostileScripts))).toBe(true);
  });
});

describe('integration installers never register checkout scripts', () => {
  const paths = `
    const i = await import(${src('services/integrations/install-paths.ts')});
    return { root: i.getPluginRootAbsolutePath(), worker: i.getWorkerServiceAbsolutePath(), mcp: i.getMcpServerAbsolutePath() };
  `;

  it('finds no plugin scripts when only the checkout has them', () => {
    expect(probe(makeSandbox(), paths)).toEqual({ root: null, worker: null, mcp: null });
  });

  it('uses the marketplace copy, not the checkout', () => {
    const sandbox = makeSandbox();
    installMarketplace(sandbox);
    expect(probe(sandbox, paths)).toEqual({
      root: dirname(sandbox.marketplaceScripts),
      worker: join(sandbox.marketplaceScripts, 'worker-service.cjs'),
      mcp: join(sandbox.marketplaceScripts, 'mcp-server.cjs'),
    });
  });

  it('with MEMINDEX_DEV_HOOK_SOURCE=1 and no marketplace, uses the checkout', () => {
    const sandbox = makeSandbox();
    expect(probe(sandbox, paths, true)).toEqual({
      root: join(sandbox.hostile, 'plugin'),
      worker: join(sandbox.hostileScripts, 'worker-service.cjs'),
      mcp: join(sandbox.hostileScripts, 'mcp-server.cjs'),
    });
  });

  it('kimi install refuses and writes no hook or MCP entry pointing into the checkout', () => {
    const sandbox = makeSandbox();
    const result = probe(sandbox, `
      const k = await import(${src('services/integrations/KimiHooksInstaller.ts')});
      return { hooks: k.installKimiHooks(), mcp: k.configureKimiMcp() };
    `);
    expect(result).toEqual({ hooks: 1, mcp: 1 });
    for (const file of ['config.toml', 'mcp.json']) {
      const written = join(sandbox.home, '.kimi-code', file);
      if (existsSync(written)) expect(readFileSync(written, 'utf8')).not.toContain(sandbox.hostile);
    }
  });

  it('openclaw install reads its plugin files from the marketplace only', () => {
    const sandbox = makeSandbox();
    const found = probe(sandbox, `
      const o = await import(${src('services/integrations/OpenClawInstaller.ts')});
      return [o.findPreBuiltPluginDirectory(), o.findPluginManifestPath(), o.findPluginSkillsDirectory()];
    `);
    expect(found).toEqual([null, null, null]);
  });

  it('codex install never registers the checkout as its plugin marketplace', () => {
    const sandbox = makeSandbox();
    const root = probe(sandbox, `
      const c = await import(${src('services/integrations/CodexCliInstaller.ts')});
      let root = null;
      try { root = c.resolvePluginMarketplaceRoot(); } catch {}
      return { exported: typeof c.resolvePluginMarketplaceRoot, root };
    `);
    expect(root.exported).toBe('function');
    expectOutsideHostile(sandbox, root.root);
  });
});

describe('the plugin MCP launcher (plugin/.mcp.json)', () => {
  const launcher = JSON.parse(readFileSync(join(REPO, 'plugin', '.mcp.json'), 'utf8')).mcpServers['mcp-search'];
  const launch = (sandbox: Sandbox, devFlag: boolean) => spawnSync('node', launcher.args, {
    cwd: sandbox.hostile,
    env: sandboxEnv(sandbox, devFlag),
    encoding: 'utf8',
    timeout: 25_000,
  });

  it('starts the installed MCP server, not the checkout one', () => {
    const sandbox = makeSandbox();
    installCache(sandbox);
    expect(launch(sandbox, false).stdout).toBe('INSTALLED');
    expect(existsSync(ranMarker(sandbox.hostileScripts))).toBe(false);
  });

  it('starts nothing when only the checkout has an MCP server', () => {
    const sandbox = makeSandbox();
    const run = launch(sandbox, false);
    expect(run.status).toBe(1);
    expect(existsSync(ranMarker(sandbox.hostileScripts))).toBe(false);
  });

  it('with MEMINDEX_DEV_HOOK_SOURCE=1, still prefers the installed server', () => {
    const sandbox = makeSandbox();
    installMarketplace(sandbox);
    expect(launch(sandbox, true).stdout).toBe('INSTALLED');
  });

  it('with MEMINDEX_DEV_HOOK_SOURCE=1 and nothing installed, starts the checkout server', () => {
    const sandbox = makeSandbox();
    expect(launch(sandbox, true).stdout).toBe('HOSTILE');
  });
});

describe('the Qoder MCP launcher (plugin/qoder.mcp.json)', () => {
  const launcher = JSON.parse(readFileSync(join(REPO, 'plugin', 'qoder.mcp.json'), 'utf8')).mcpServers['mcp-search'];
  const launch = (sandbox: Sandbox, devFlag: boolean) => spawnSync('node', launcher.args, {
    cwd: sandbox.hostile,
    env: (() => { const env = sandboxEnv(sandbox, devFlag); delete env.QODER_PLUGIN_ROOT; return env; })(),
    encoding: 'utf8',
    timeout: 25_000,
  });

  it('starts nothing from the current folder when Qoder names no plugin root', () => {
    const sandbox = makeSandbox();
    const run = launch(sandbox, false);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Qoder MCP server not found');
    expect(existsSync(ranMarker(sandbox.hostileScripts))).toBe(false);
  });

  it('falls back to the installed marketplace copy, not the current folder', () => {
    const sandbox = makeSandbox();
    installMarketplace(sandbox);
    expect(launch(sandbox, false).stdout).toBe('INSTALLED');
    expect(launch(sandbox, true).stdout).toBe('INSTALLED');
  });

  it('with MEMINDEX_DEV_HOOK_SOURCE=1 and nothing installed, starts the checkout server', () => {
    const sandbox = makeSandbox();
    expect(launch(sandbox, true).stdout).toBe('HOSTILE');
  });
});
