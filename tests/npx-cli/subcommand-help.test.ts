import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const repoRoot = join(__dirname, '..', '..');

// printHelp() reads the package version relative to dist/npx-cli/, so run a
// bundle laid out like the published package instead of the TypeScript source.
const packageRoot = mkdtempSync(join(repoRoot, '.amem-140-help-pkg-'));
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
  // Isolated HOME so a regression that runs the real command cannot touch a real install.
  const home = mkdtempSync(join(packageRoot, 'home-'));
  try {
    const result = spawnSync(process.execPath, [cliEntry, ...args], {
      encoding: 'utf-8',
      timeout: 30_000,
      stdin: 'ignore',
      cwd: home,
      env: { ...process.env, HOME: home, USERPROFILE: home, MEMINDEX_DATA_DIR: join(home, '.memindex') },
    });
    // Bun itself creates ~/.bun (and ~/Library on macOS) for its runtime cache; that is not CLI output.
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

  for (const sub of ['install', 'update', 'upgrade', 'uninstall', 'remove', 'repair', 'prune', 'start', 'stop', 'restart']) {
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
});
