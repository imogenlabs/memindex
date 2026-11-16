import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';

const repo = resolve(import.meta.dir, '../..');
let root: string;
let grokHome: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = mkdtempSync('/tmp/amem64-cli-');
  const home = join(root, 'home');
  const data = join(root, 'data');
  grokHome = join(root, 'custom-grok');
  const plugin = join(root, 'plugin');
  for (const dir of [home, data, join(plugin, 'scripts')]) mkdirSync(dir, { recursive: true });
  for (const script of ['worker-service.cjs', 'hook-runner.cjs', 'mcp-server.cjs']) {
    writeFileSync(join(plugin, 'scripts', script), 'throw new Error("Installer executed runtime asset");');
  }
  env = sanitizeEnv({
    PATH: '/usr/bin:/bin', HOME: home, USERPROFILE: home,
    GROK_HOME: grokHome, MEMINDEX_DATA_DIR: data,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CLAUDE_PLUGIN_ROOT: plugin, PLUGIN_ROOT: plugin,
    MEMINDEX_WORKER_AUTOSTART: 'false', MEMINDEX_WORKER_PORT: '1',
    MEMINDEX_TELEMETRY: '0', DO_NOT_TRACK: '1', NO_COLOR: '1',
  });
});

afterEach(() => removeTree(root, '/tmp'));

async function run(args: string[], inline = false) {
  const cli = join(root, 'dist', 'npx-cli', 'index.js');
  if (!inline && !existsSync(cli)) {
    mkdirSync(join(root, 'dist', 'npx-cli'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{"type":"module","version":"1.0.0"}');
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
    const bundle = await run([`
      const result = await Bun.build({
        entrypoints: [${JSON.stringify(join(repo, 'src/npx-cli/index.ts'))}], target: 'bun',
        outdir: ${JSON.stringify(join(root, 'dist', 'npx-cli'))}, naming: 'index.js', packages: 'external',
      });
      if (!result.success) { console.error(result.logs); process.exit(1); }
    `], true);
    if (bundle.code !== 0) throw new Error('CLI fixture build failed: ' + bundle.stderr);
  }
  const child = Bun.spawn([process.execPath, ...(inline ? ['--eval', args[0]] : [cli, ...args])], {
    cwd: root, env: sanitizeEnv(env), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
  const guard = setTimeout(() => child.kill(), 15_000);
  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    return { code, stdout: stdout.replace(/\u001b\[[0-9;]*m/g, ''), stderr };
  } finally { clearTimeout(guard); }
}

describe('Grok Build public CLI', () => {
  it('lists grok install|status|uninstall and install --ide grok in help', async () => {
    const result = await run(['--help']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('memindex grok install|status|uninstall');
    expect(result.stdout).toMatch(/IDE Identifiers:[\s\S]*\bgrok\b/);
  });

  it('detects GROK_HOME as grok independently of Grok Bot', async () => {
    mkdirSync(grokHome);
    const result = await run([`
      const { detectInstalledIDEs } = await import(${JSON.stringify(join(repo, 'src/npx-cli/commands/ide-detection.ts'))});
      console.log(JSON.stringify(detectInstalledIDEs().filter(ide => ide.id === 'grok' || ide.id === 'grok-bot')));
    `], true);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      { id: 'grok', label: 'Grok Build', detected: true, hint: 'hooks + MCP integration' },
      { id: 'grok-bot', label: 'Grok Bot', detected: false, hint: 'transcript watch + MCP integration' },
    ]);
  });

  it('routes grok install, status and uninstall to the isolated hooks and MCP installer', async () => {
    expect((await run(['grok', 'status'])).code).toBe(1);
    expect(existsSync(grokHome)).toBe(false);
    const installed = await run(['grok', 'install']);
    expect(installed.code).toBe(0);
    const config = join(grokHome, 'config.toml');
    const hooks = join(grokHome, 'hooks', 'memindex.json');
    expect(readFileSync(config, 'utf8')).toContain('[mcp_servers.mcp-search]');
    expect(readFileSync(hooks, 'utf8')).toContain('hook grok');
    expect((await run(['grok', 'status'])).code).toBe(0);
    expect((await run(['grok', 'uninstall'])).code).toBe(0);
    expect((await run(['grok', 'status'])).code).toBe(1);
    expect(existsSync(join(env.HOME!, '.grok'))).toBe(false);
    expect(existsSync(join(env.HOME!, '.claude'))).toBe(false);
  });

  it('install --ide grok selects a task that installs both hooks and MCP', async () => {
    const result = await run([`
      const { makeIDETask } = await import(${JSON.stringify(join(repo, 'src/npx-cli/commands/install.ts'))});
      const summary = { warnings: [], failedIDEs: [] };
      const task = makeIDETask('grok', summary);
      if (!task) throw new Error('grok is not a supported install --ide');
      console.log(await task.task(() => {}));
      console.log(JSON.stringify(summary));
    `], true);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Grok Build: hooks + MCP installed');
    expect(result.stdout).toContain('"failedIDEs":[]');
    expect(readFileSync(join(grokHome, 'config.toml'), 'utf8')).toContain('mcp-server.cjs');
    expect(readFileSync(join(grokHome, 'hooks', 'memindex.json'), 'utf8')).toContain('hook grok');
  });

  it('global uninstall removes Grok hooks and MCP while preserving user configuration and memory', async () => {
    mkdirSync(join(grokHome, 'hooks'), { recursive: true });
    const config = join(grokHome, 'config.toml');
    const originalConfig = 'model = "user-choice"\n';
    const userHook = join(grokHome, 'hooks', 'user.json');
    const memory = join(env.MEMINDEX_DATA_DIR!, 'memory-sentinel');
    writeFileSync(config, originalConfig);
    writeFileSync(userHook, '{"hooks":{}}\n');
    writeFileSync(memory, 'preserve this memory');
    // Uninstall only runs when an installed copy exists; the current folder never counts as one.
    const installed = join(env.CLAUDE_CONFIG_DIR!, 'plugins', 'cache', 'memindex', 'memindex', '1.0.0', 'scripts');
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, 'worker-service.cjs'), 'throw new Error("Installer executed runtime asset");');
    expect((await run(['grok', 'install'])).code).toBe(0);
    const result = await run([`
      const { mock } = await import('bun:test');
      mock.module('@clack/prompts', () => ({
        intro() {}, outro() {}, note() {}, tasks: async () => {},
        log: { warn() {}, info() {}, error() {} },
      }));
      mock.module(${JSON.stringify(join(repo, 'src/services/install/shutdown-helper.ts'))}, () => ({
        shutdownWorkerAndWait: async () => ({ stopped: true, workerWasRunning: false }),
      }));
      // Exercise the global cleanup's real Grok installer; unrelated integrations
      // and package removal tasks are outside this regression's responsibility.
      for (const [file, name] of ${JSON.stringify([
        ['DeepSeekHarnessInstaller', 'uninstallDeepSeekHarness'],
        ['T3CodeInstaller', 'uninstallT3Code'], ['PiInstaller', 'uninstallPiExtension'],
        ['WindsurfHooksInstaller', 'uninstallWindsurfHooks'], ['OpenCodeInstaller', 'uninstallOpenCodePlugin'],
        ['OpenClawInstaller', 'uninstallOpenClawPlugin'], ['CodexCliInstaller', 'uninstallCodexCli'],
        ['AntigravityCliHooksInstaller', 'uninstallAntigravityCliHooks'], ['KimiHooksInstaller', 'uninstallKimiHooks'],
        ['OmpHooksInstaller', 'uninstallOmpHooks'], ['HermesInstaller', 'uninstallHermesIntegration'],
      ])}) {
        mock.module(${JSON.stringify(join(repo, 'src/services/integrations'))} + '/' + file + '.ts', () => ({ [name]: () => 0 }));
      }
      const { runUninstallCommand } = await import(${JSON.stringify(join(repo, 'src/npx-cli/commands/uninstall.ts'))});
      await runUninstallCommand();
    `], true);
    expect(result.code).toBe(0);
    expect(readFileSync(config, 'utf8')).toBe(originalConfig);
    expect(existsSync(join(grokHome, 'hooks', 'memindex.json'))).toBe(false);
    expect(readFileSync(userHook, 'utf8')).toBe('{"hooks":{}}\n');
    expect(readFileSync(memory, 'utf8')).toBe('preserve this memory');
    expect(existsSync(join(env.PLUGIN_ROOT!, 'scripts', 'worker-service.cjs'))).toBe(true);
  });
});
