import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const repoRoot = join(__dirname, '..', '..');

const packageRoot = mkdtempSync(join(repoRoot, '.tmp-help-pkg-'));
const cliEntry = join(packageRoot, 'dist', 'npx-cli', 'index.js');

beforeAll(() => {
  mkdirSync(join(packageRoot, 'dist', 'npx-cli'), { recursive: true });
  copyFileSync(join(repoRoot, 'package.json'), join(packageRoot, 'package.json'));
  const pluginScripts = join(packageRoot, 'plugin', 'scripts');
  mkdirSync(pluginScripts, { recursive: true });
  writeFileSync(join(pluginScripts, 'mcp-server.cjs'), "console.log('MCP fixture started');\n");
  const build = spawnSync(
    process.execPath,
    ['build', join(repoRoot, 'src', 'npx-cli', 'index.ts'), '--target', 'node', '--outfile', cliEntry],
    { encoding: 'utf-8', cwd: repoRoot, timeout: 120_000 },
  );
  if (build.status !== 0) throw new Error(`bundling the CLI failed: ${build.stderr}`);
});

afterAll(() => {
  removeTree(packageRoot, repoRoot);
});

function runCli(args: string[]) {
  const home = mkdtempSync(join(packageRoot, 'home-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: home, USERPROFILE: home, MEMINDEX_DATA_DIR: join(home, '.memindex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'),
    APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    MEMINDEX_WORKER_PORT: '1', MEMINDEX_WORKER_URL: 'http://127.0.0.1:1',
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', CLAUDE_PLUGIN_ROOT: join(packageRoot, 'plugin'),
    KIMI_CODE_HOME: join(home, '.kimi'), PI_CODING_AGENT_DIR: join(home, '.pi'),
    T3CODE_HOME: join(home, '.t3'), MEMINDEX_T3CODE_SETTINGS_PATH: join(home, '.t3', 'settings.json'),
  };
  delete env.MEMINDEX_WORKER_SCRIPT_PATH;
  try {
    const result = spawnSync(process.execPath, [cliEntry, ...args], {
      encoding: 'utf-8',
      timeout: 30_000,
      stdin: 'ignore',
      cwd: home,
      env,
    });
    return { ...result, homeEntries: readdirSync(home).filter((entry) => entry !== '.bun' && entry !== 'Library') };
  } finally {
    removeTree(home, packageRoot);
  }
}

describe('npx CLI subcommand --help', () => {
  it('help prints the real command reference and package version without changing the install', () => {
    const result = runCli(['help']);
    const { version } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain(`v${version}`);
    expect(result.stdout).toContain('persistent memory for AI coding assistants');
    expect(result.stdout).toContain('Install Commands');
    expect(result.stdout).toContain('Runtime Commands');
    expect(result.stdout).toContain('IDE Identifiers');
    expect(result.stdout).toContain('npx memindex search <query>');
    expect(result.stdout).toContain('npx memindex server api-key create|list|revoke');
    expect(result.stdout).toBe(runCli(['--help']).stdout);
    expect(result.homeEntries).toEqual([]);
  });

  for (const sub of ['install', 'update', 'upgrade', 'uninstall', 'remove', 'repair', 'prune', 'start', 'stop', 'restart', 'adopt', 'cleanup']) {
    for (const flag of ['--help', '-h']) {
      it(`${sub} ${flag} prints help and does not run the command`, () => {
        const r = runCli([sub, flag]);
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('Install Commands');
        expect(r.stdout).not.toContain('Stopped running worker');
        expect(r.stdout).not.toContain('Uninstall');
        expect(r.stdout).not.toContain('Cache root:');
        expect(r.homeEntries).toEqual([]);
      });
    }
  }

  // The flag can also follow a verb, e.g. `kimi uninstall --help`.
  for (const command of [
    ['memory', 'ingest'],
    ['telemetry', 'disable'],
    ['kimi', 'uninstall'],
    ['devin', 'uninstall'],
    ['antigravity-cli', 'uninstall'],
    ['pi', 'uninstall'],
    ['project', 'merge', 'a', 'b'],
    ['backup', 'run'],
    ['restore', 'snap.db'],
    ['server', 'start'],
    ['worker', 'start'],
    ['transcript', 'watch'],
  ]) {
    for (const flag of ['--help', '-h']) {
      it(`${command.join(' ')} ${flag} prints help and does not run the command`, () => {
        const r = runCli([...command, flag]);
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('Install Commands');
        expect(r.homeEntries).toEqual([]);
      });
    }
  }
  for (const command of [
    ['status'], ['doctor'], ['hook', 'cursor'], ['t3code', 'uninstall'],
    ['t3-code', 'status'], ['t3', 'uninstall'], ['memory', 'status'],
    ['telemetry', 'disable'], ['project', 'list'], ['worker', 'start'],
    ['transcript', 'watch'], ['pi', 'uninstall'], ['kimi', 'uninstall'],
  ]) {
    for (const flag of ['--help', '-h']) {
      it(`${command.join(' ')} ${flag} prints help without dispatching`, () => {
        const result = runCli([...command, flag]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Install Commands');
        expect(result.homeEntries).toEqual([]);
      });
    }
  }

  it('mcp --help prints help without launching the packaged stdio server', () => {
    const result = runCli(['mcp', '--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Install Commands');
    expect(result.stdout).not.toContain('MCP fixture started');
    expect(result.homeEntries).toEqual([]);
  });

  it('mcp without help still launches its packaged stdio server', () => {
    const result = runCli(['mcp']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('MCP fixture started');
  });

});
