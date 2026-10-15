import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { basename, dirname, join, relative, sep } from 'path';
import { assertRemovable, RefusedRemoveError } from '../../src/shared/safe-remove.js';

const home = homedir();
const repoRoot = join(import.meta.dir, '..', '..');
const srcRoot = join(repoRoot, 'src');
const scriptsRoot = join(repoRoot, 'scripts');
const twin = require('../../scripts/safe-remove.cjs') as { assertRemovable(target: string, within: string): string };

describe('removeTree refuses what must never go (AMEM-43)', () => {
  it('refuses the home folder, the root and every memory data folder', () => {
    expect(() => assertRemovable(home, sep)).toThrow(RefusedRemoveError);
    expect(() => assertRemovable(join(home, '.memindex'), home)).toThrow(RefusedRemoveError);
    expect(() => assertRemovable(join(home, '.claude-mem'), home)).toThrow(RefusedRemoveError);
    expect(() => assertRemovable(process.env.MEMINDEX_DATA_DIR!, tmpdir())).toThrow(RefusedRemoveError);
  });

  it('refuses a folder that holds a data folder', () => {
    expect(() => assertRemovable(home, join(home, '..'))).toThrow(RefusedRemoveError);
  });

  // Never a real folder like ~/Documents here: on macOS reading it waits on a privacy prompt and hangs the run.
  it('refuses anything outside the folder the caller named, including the folder itself', () => {
    expect(() => assertRemovable(join(home, 'amem43-not-a-real-folder'), join(home, '.claude'))).toThrow(/not inside/);
    expect(() => assertRemovable(join(home, '.claude', 'x', '..', '..', 'amem43-not-a-real-folder'), join(home, '.claude'))).toThrow(/not inside/);
    expect(() => assertRemovable(join(home, '.claude'), join(home, '.claude'))).toThrow(/not inside/);
  });

  it('sees through a symlinked ancestor to the protected folder behind it', () => {
    const dataDir = process.env.MEMINDEX_DATA_DIR!;
    const link = join(mkdtempSync(join(tmpdir(), 'amem43-link-')), 'harmless-looking');
    symlinkSync(dirname(dataDir), link);
    expect(() => assertRemovable(join(link, basename(dataDir)), link)).toThrow(RefusedRemoveError);
  });

  it('allows a tree strictly inside the named folder, including inside the data folder', () => {
    const cache = join(home, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.0.0');
    expect(assertRemovable(cache, join(home, '.claude', 'plugins', 'cache'))).toBe(cache);
    const chroma = join(process.env.MEMINDEX_DATA_DIR!, 'chroma');
    expect(assertRemovable(chroma, process.env.MEMINDEX_DATA_DIR!)).toBe(chroma);
  });
});

// Line numbers of every recursive delete: an rm-family call whose arguments say
// recursive: true (across lines too), or a shell `rm -r` handed to exec/spawn.
function recursiveDeletes(source: string): number[] {
  const lineOf = (index: number) => source.slice(0, index).split('\n').length;
  const calls = [...source.matchAll(/\b(rmSync|rmdirSync|rm|rmdir)\s*\((?:[^()]|\([^()]*\))*?recursive\s*:\s*true/g)];
  const shell = [...source.matchAll(/(exec|execSync|spawn|spawnSync|\$)\W[^\n]*\brm\s+-[a-zA-Z]*r/g)];
  return [...new Set([...calls, ...shell].map(m => lineOf(m.index ?? 0)))].sort((a, b) => a - b);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).filter(name => name !== 'node_modules').flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.(ts|tsx|js|cjs|mjs)$/.test(name) ? [path] : [];
  });
}

describe('the script twin refuses exactly what the product helper refuses', () => {
  const dataDir = process.env.MEMINDEX_DATA_DIR!;
  const cases: Array<[string, string]> = [
    [home, sep], [join(home, '.memindex'), home], [join(home, '.claude-mem'), home], [dataDir, tmpdir()],
    [home, join(home, '..')], [join(home, 'amem43-not-a-real-folder'), join(home, '.claude')],
    [join(home, '.claude'), join(home, '.claude')],
    [join(home, '.claude', 'plugins', 'cache', 'x'), join(home, '.claude', 'plugins', 'cache')],
    [join(dataDir, 'chroma'), dataDir],
  ];
  for (const [target, within] of cases) {
    it(`${target} within ${within}`, () => {
      const verdict = (fn: () => string) => { try { return fn(); } catch (error) { return `refused: ${(error as Error).message}`; } };
      expect(verdict(() => twin.assertRemovable(target, within))).toBe(verdict(() => assertRemovable(target, within)));
    });
  }
});

describe('no recursive delete outside the guarded helpers', () => {
  it('finds none in src or scripts', () => {
    const helpers = [join(srcRoot, 'shared', 'safe-remove.ts'), join(scriptsRoot, 'safe-remove.cjs')];
    const offenders = [...sourceFiles(srcRoot), ...sourceFiles(scriptsRoot)]
      .filter(file => !helpers.includes(file))
      .flatMap(file => recursiveDeletes(readFileSync(file, 'utf8')).map(n => `${relative(repoRoot, file)}:${n}`));
    expect(offenders).toEqual([]);
  });

  it('the scan sees a bare recursive delete, on one line or several (fired against the broken case)', () => {
    expect(recursiveDeletes('x\n    rmSync(target, { recursive: true, force: true });')).toEqual([2]);
    expect(recursiveDeletes('await fs.promises.rm(\n  join(a, b),\n  { force: true, recursive: true },\n);')).toEqual([1]);
    expect(recursiveDeletes("execSync(`rm -rf ${dir}`)")).toEqual([1]);
    expect(recursiveDeletes('mkdirSync(dir, { recursive: true });')).toEqual([]);
  });
});
