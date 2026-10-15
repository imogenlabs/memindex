import { afterAll, describe, expect, it } from 'bun:test';
import { execSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { tmpdir } from 'os';
import { blockedDeletes, markCreatedByRunForGuardTest } from './preload';

/**
 * AMEM-43. A test may delete only inside a temp dir or what the run itself made.
 * Fired against the broken case: each probe is a real path outside every temp root
 * that this process did not create (a child process makes it, so the preload never
 * sees it). If the guard were broken the probe, not anything real, is what goes.
 */
const repoRoot = join(import.meta.dir, '..');
const probes: string[] = [];

function realProbe(kind: 'dir' | 'file'): string {
  const path = join(repoRoot, `.amem43-delete-probe-${process.pid}-${probes.length}`);
  const made = kind === 'dir'
    ? spawnSync('mkdir', ['-p', join(path, 'inner')])
    : spawnSync('touch', [path]);
  expect(made.status).toBe(0);
  expect(fs.existsSync(path)).toBe(true);
  probes.push(path);
  return path;
}

function expectRefused(path: string, call: () => unknown): void {
  const before = blockedDeletes.length;
  expect(call).toThrow(/tried to delete a real path/);
  expect(fs.existsSync(path)).toBe(true);
  expect(blockedDeletes.length).toBe(before + 1);
  blockedDeletes.splice(before, 1); // this refusal was the point; keep the run green
}

function expectRefusedAnyway(call: () => unknown): void {
  const before = blockedDeletes.length;
  expect(call).toThrow(/tried to delete a real path/);
  expect(blockedDeletes.length).toBe(before + 1);
  blockedDeletes.splice(before, 1);
}

async function expectRefusedAsync(path: string, call: () => Promise<unknown>): Promise<void> {
  const before = blockedDeletes.length;
  await expect(call()).rejects.toThrow(/tried to delete a real path/);
  expect(fs.existsSync(path)).toBe(true);
  blockedDeletes.splice(before, 1);
}

afterAll(() => {
  for (const path of probes) {
    markCreatedByRunForGuardTest(path);
    rmSync(path, { recursive: true, force: true });
  }
});

describe('tests cannot delete a real path', () => {
  it('refuses a recursive rmSync of a real folder', () => {
    const dir = realProbe('dir');
    expectRefused(dir, () => rmSync(dir, { recursive: true, force: true }));
  });

  it('refuses rmdirSync, unlinkSync and renaming a real path away', () => {
    const dir = realProbe('dir');
    expectRefused(dir, () => fs.rmdirSync(dir, { recursive: true } as fs.RmDirOptions));
    const file = realProbe('file');
    expectRefused(file, () => fs.unlinkSync(file));
    expectRefused(file, () => fs.renameSync(file, join(tmpdir(), 'amem43-moved-away')));
  });

  it('refuses the promise and callback forms', async () => {
    const dir = realProbe('dir');
    await expectRefusedAsync(dir, () => fsPromises.rm(dir, { recursive: true, force: true }));
    await expectRefusedAsync(dir, () => fs.promises.rm(dir, { recursive: true, force: true }));
    const file = realProbe('file');
    await expectRefusedAsync(file, () => fsPromises.unlink(file));
    expectRefused(file, () => fs.rm(file, () => {}));
  });

  it('refuses rm handed to a child process, directly or through a shell', () => {
    const dir = realProbe('dir');
    expectRefused(dir, () => spawnSync('rm', ['-rf', dir]));
    expectRefused(dir, () => spawnSync('/bin/rm', ['-r', '-f', '--', dir]));
    expectRefused(dir, () => execSync(`echo hi && rm -rf "${dir}"`));
    expectRefused(dir, () => spawnSync('sh', ['-c', `rm -rf ${dir}/*`]));
    expectRefused(dir, () => spawnSync('find', [dir, '-delete']));
    expectRefused(dir, () => Bun.spawnSync(['rm', '-rf', dir]));
    expectRefused(dir, () => spawnSync('env', ['FOO=1', 'rm', '-rf', dir]));
    // Targets piped to xargs cannot be checked first, so a delete fed by xargs is refused.
    expectRefusedAnyway(() => execSync(`echo ${dir} | xargs rm -rf`));
    expectRefusedAnyway(() => execSync(`echo ${dir} | xargs -n 1 rm -rf`));
    expectRefusedAnyway(() => spawnSync('xargs', ['-n', '1', 'rm', '-rf'], { input: dir }));
    // Shell control syntax is not parsed; any path in a program that deletes must be safe.
    expectRefused(dir, () => execSync(`if true; then rm -rf "${dir}"; fi`));
    expectRefused(dir, () => spawnSync('bash', ['-lc', `for d in ${dir}; do rm -rf "$d"; done`]));
    expectRefusedAnyway(() => execSync('rm -rf "$(cat /dev/null)"'));
    expectRefused(dir, () => spawnSync('find', [dir, '-type', 'd', '-exec', 'rm', '-rf', '{}', '+']));
    // A glob whose spelled prefix does not exist still expands onto the real folder.
    expectRefused(dir, () => execSync(`rm -rf ${dir.slice(0, -3)}*`));
  });

  it('refuses a temp-looking path that leads through a symlink to a real folder', () => {
    const dir = realProbe('dir');
    const link = join(mkdtempSync(join(tmpdir(), 'amem43-link-')), 'looks-temp');
    fs.symlinkSync(dirname(dir), link);
    expectRefused(dir, () => rmSync(join(link, basename(dir)), { recursive: true, force: true }));
  });

  it('refuses Bun.file().delete() and Bun.$ rm on a real path', async () => {
    const file = realProbe('file');
    await expectRefusedAsync(file, () => Bun.file(file).delete());
    const dir = realProbe('dir');
    expectRefused(dir, () => Bun.$`rm -rf ${dir}`);
  });

  it('still lets a child delete inside a temp dir', () => {
    const temp = mkdtempSync(join(tmpdir(), 'amem43-child-ok-'));
    expect(spawnSync('rm', ['-rf', temp]).status).toBe(0);
    expect(fs.existsSync(temp)).toBe(false);
  });

  it('still allows deleting inside a temp dir and what the run created', () => {
    const temp = mkdtempSync(join(tmpdir(), 'amem43-ok-'));
    writeFileSync(join(temp, 'x'), 'x');
    rmSync(temp, { recursive: true, force: true });
    expect(fs.existsSync(temp)).toBe(false);

    const local = mkdtempSync(join(import.meta.dir, '.amem43-ok-'));
    writeFileSync(join(local, 'x'), 'x');
    rmSync(local, { recursive: true, force: true });
    expect(fs.existsSync(local)).toBe(false);
  });
});
