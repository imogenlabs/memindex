import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

// Runs the real preload in a child whose HOME is a disposable fake account.
function runGuarded(script: (home: string, scratch: string) => string): { stdout: string; stderr: string; home: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'home-guard-review-'));
  const home = join(root, 'account');
  const scratch = join(root, 'scratch');
  const checkout = join(root, 'checkout');
  for (const dir of [home, scratch, join(checkout, 'tests'), join(checkout, 'src/shared')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, 'settings'), 'account data');
  const preload = join(checkout, 'tests', 'preload.ts');
  writeFileSync(preload, readFileSync(join(import.meta.dir, '../preload.ts')));
  writeFileSync(join(checkout, 'src/shared/claude-fallback-readiness-override.ts'),
    readFileSync(join(import.meta.dir, '../../src/shared/claude-fallback-readiness-override.ts')));
  const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: scratch, TMP: scratch, TEMP: scratch,
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  delete env.MEMINDEX_TEST_FORBIDDEN_HOME;
  delete env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;
  delete env.MEMINDEX_DATA_DIR;
  delete env.AGENT_MEM_DATA_DIR;
  delete env.RUNNER_TEMP;
  delete env.RUNNER_TOOL_CACHE;
  const child = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { join } from 'node:path';
    await import(${JSON.stringify(preload)});
    ${script(home, scratch)}
    console.log('GUARD-OK');
  `], { cwd: scratch, env, stdout: 'pipe', stderr: 'pipe', timeout: 10_000 });
  return { stdout: child.stdout.toString(), stderr: child.stderr.toString(), home, root };
}

test('recursive mkdir refuses a traversal path before creating a folder in the home', () => {
  const run = runGuarded(home => `
    const target = ${JSON.stringify(home)} + '/new/../../outside';
    assert.throws(() => fs.mkdirSync(target, { recursive: true }), /test tried to write.*real home/);
    await assert.rejects(fs.promises.mkdir(target, { recursive: true }), /test tried to write.*real home/);
  `);
  try {
    expect(existsSync(join(run.home, 'new'))).toBe(false);
    expect(run.stdout, run.stderr).toContain('GUARD-OK');
  } finally { removeTree(run.root, tmpdir()); }
});

test('a finished close never forgets a newer open that reused its descriptor number', () => {
  const run = runGuarded((home, scratch) => `
    const homeFile = join(${JSON.stringify(home)}, 'settings');
    const probe = await fs.promises.open(join(${JSON.stringify(scratch)}, 'probe'), 'w');
    const proto = Object.getPrototypeOf(probe);
    await probe.close();
    const nativeClose = proto.close;
    let reopened = -1;
    // Reproduce the race: the number is free and reused before close's promise settles.
    proto.close = async function () { await nativeClose.call(this); reopened = fs.openSync(homeFile, 'r'); };
    const handle = await fs.promises.open(join(${JSON.stringify(scratch)}, 'file'), 'w');
    const fd = handle.fd;
    await handle.close();
    proto.close = nativeClose;
    assert.equal(reopened, fd, 'descriptor number was reused');
    assert.throws(() => fs.fchmodSync(reopened, 0o600), /test tried to write.*real home/);
  `);
  try {
    expect(run.stdout, run.stderr).toContain('GUARD-OK');
  } finally { removeTree(run.root, tmpdir()); }
});

test('a checkout inside HOME is writable when HOME is reached through a symlink (macOS /var)', () => {
  const real = mkdtempSync(join(tmpdir(), 'home-guard-link-'));
  const link = `${real}-alias`;
  symlinkSync(real, link);
  try {
    const home = join(link, 'account');
    const checkout = join(home, 'work', 'checkout');
    for (const dir of [join(checkout, 'tests'), join(checkout, 'src/shared'), join(home, '.claude')]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(checkout, 'tests', 'preload.ts'), readFileSync(join(import.meta.dir, '../preload.ts')));
    writeFileSync(join(checkout, 'src/shared/claude-fallback-readiness-override.ts'),
      readFileSync(join(import.meta.dir, '../../src/shared/claude-fallback-readiness-override.ts')));
    const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: join(link, 'tmp'), BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
    for (const name of ['MEMINDEX_TEST_FORBIDDEN_HOME', 'MEMINDEX_TEST_FORBIDDEN_DATA_DIR', 'MEMINDEX_DATA_DIR', 'AGENT_MEM_DATA_DIR', 'RUNNER_TEMP', 'RUNNER_TOOL_CACHE', 'TMP', 'TEMP']) delete env[name];
    mkdirSync(join(link, 'tmp'));
    const child = Bun.spawnSync([process.execPath, '-e', `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { join } from 'node:path';
      await import(${JSON.stringify(join(checkout, 'tests', 'preload.ts'))});
      fs.mkdirSync(join(${JSON.stringify(checkout)}, '.agents', 'deep'), { recursive: true });
      fs.writeFileSync(join(${JSON.stringify(checkout)}, '.agents', 'fixture'), 'allowed');
      assert.throws(() => fs.writeFileSync(join(${JSON.stringify(home)}, '.claude', 'settings'), 'changed'), /test tried to write.*real home/);
      console.log('GUARD-OK');
    `], { cwd: checkout, env, stdout: 'pipe', stderr: 'pipe', timeout: 10_000 });
    expect(child.stdout.toString(), child.stderr.toString()).toContain('GUARD-OK');
  } finally {
    removeTree(real, tmpdir());
    rmSync(link, { force: true });
  }
});

test('a rename onto an account config symlink is refused even when the link points outside the home', () => {
  const run = runGuarded((home, scratch) => `
    const outside = join(${JSON.stringify(scratch)}, '..', 'dotfiles-gitconfig');
    fs.writeFileSync(outside, 'linked settings');
    // The account's own link, made outside the guarded process.
    const link = join(${JSON.stringify(home)}, '.gitconfig');
    Bun.spawnSync(['ln', '-s', outside, link]);
    const temp = join(${JSON.stringify(scratch)}, 'gitconfig.tmp');
    fs.writeFileSync(temp, 'replaced');
    assert.throws(() => fs.renameSync(temp, link), /test tried to write.*real home/);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'linked settings');
  `);
  try {
    expect(run.stdout, run.stderr).toContain('GUARD-OK');
  } finally { removeTree(run.root, tmpdir()); }
});
