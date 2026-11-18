import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const repoRoot = join(__dirname, '..', '..');

const packageRoot = mkdtempSync(join(repoRoot, '.tmp-help-pkg-'));
const cliEntry = join(packageRoot, 'dist', 'npx-cli', 'index.js');

beforeAll(() => {
  mkdirSync(join(packageRoot, 'dist', 'npx-cli'), { recursive: true });
  copyFileSync(join(repoRoot, 'package.json'), join(packageRoot, 'package.json'));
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
  const env = {
    ...process.env, HOME: home, USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    MEMINDEX_DATA_DIR: join(home, '.memindex'), MEMINDEX_WORKER_PORT: '1',
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
  };
  delete env.MEMINDEX_WORKER_SCRIPT_PATH;
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.KIMI_CODE_HOME;
  delete env.PI_CODING_AGENT_DIR;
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
});
