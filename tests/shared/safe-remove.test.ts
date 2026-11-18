import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { basename, dirname, join, relative, sep } from 'path';
import { assertRemovable, RefusedRemoveError } from '../../src/shared/safe-remove.js';

const home = homedir();
const repoRoot = join(import.meta.dir, '..', '..');
const srcRoot = join(repoRoot, 'src');
const scriptsRoot = join(repoRoot, 'scripts');
const twin = require('../../scripts/safe-remove.cjs') as { assertRemovable(target: string, within: string): string };

describe('removeTree refuses what must never go', () => {
  it('refuses the home folder, the root and every memory data folder', () => {
    expect(() => assertRemovable(home, sep)).toThrow(RefusedRemoveError);
    expect(() => assertRemovable(join(home, '.memindex'), home)).toThrow(RefusedRemoveError);
    expect(() => assertRemovable(process.env.MEMINDEX_DATA_DIR!, tmpdir())).toThrow(RefusedRemoveError);
  });

  it('refuses a folder that holds a data folder', () => {
    expect(() => assertRemovable(home, join(home, '..'))).toThrow(RefusedRemoveError);
  });

  it('refuses anything outside the folder the caller named, including the folder itself', () => {
    expect(() => assertRemovable(join(home, 'not-a-real-folder'), join(home, '.claude'))).toThrow(/not inside/);
    expect(() => assertRemovable(join(home, '.claude', 'x', '..', '..', 'not-a-real-folder'), join(home, '.claude'))).toThrow(/not inside/);
    expect(() => assertRemovable(join(home, '.claude'), join(home, '.claude'))).toThrow(/not inside/);
  });

  it('sees through a symlinked ancestor to the protected folder behind it', () => {
    const dataDir = process.env.MEMINDEX_DATA_DIR!;
    const link = join(mkdtempSync(join(tmpdir(), 'link-')), 'harmless-looking');
    symlinkSync(dirname(dataDir), link);
    expect(() => assertRemovable(join(link, basename(dataDir)), link)).toThrow(RefusedRemoveError);
  });

  it('accepts the physical spelling of a child beneath a symlinked temporary root', () => {
    const root = mkdtempSync(join(tmpdir(), 'remove-alias-'));
    const child = join(realpathSync(root), 'child');
    mkdirSync(child);
    expect(assertRemovable(child, root)).toBe(child);
    expect(twin.assertRemovable(child, root)).toBe(child);
    const aliasChild = join(root, 'child');
    expect(assertRemovable(aliasChild, realpathSync(root))).toBe(aliasChild);
    expect(twin.assertRemovable(aliasChild, realpathSync(root))).toBe(aliasChild);
  });

  it('protects a data folder named only in a settings file, in both helpers', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'home-'));
    const custom = join(mkdtempSync(join(tmpdir(), 'custom-')), 'my-memory');
    mkdirSync(join(fakeHome, '.memindex'), { recursive: true });
    writeFileSync(join(fakeHome, '.memindex', 'settings.json'), JSON.stringify({ env: { MEMINDEX_DATA_DIR: custom } }));
    const probe = [
      `const os = require('os'); if (os.homedir() !== ${JSON.stringify(fakeHome)}) { console.log('home not faked'); process.exit(3); }`,
      `const { assertRemovable } = require(${JSON.stringify(join(srcRoot, 'shared', 'safe-remove.ts'))});`,
      `const twin = require(${JSON.stringify(join(scriptsRoot, 'safe-remove.cjs'))});`,
      `const verdicts = [() => assertRemovable(${JSON.stringify(custom)}, os.tmpdir()), () => twin.assertRemovable(${JSON.stringify(custom)}, os.tmpdir()), () => twin.assertRemovable(${JSON.stringify(dirname(custom))}, os.tmpdir())]`,
      `  .map(fn => { try { fn(); return 'allowed'; } catch (e) { return /is or holds/.test(e.message) ? 'refused' : e.message; } });`,
      'console.log(JSON.stringify(verdicts));',
    ].join('\n');
    const env = { ...process.env, HOME: fakeHome };
    delete env.MEMINDEX_DATA_DIR;
    const result = Bun.spawnSync([process.execPath, '-e', probe], { env, cwd: repoRoot });
    expect(result.stdout.toString().trim()).toBe(JSON.stringify(['refused', 'refused', 'refused']));
  });

  it('allows a tree strictly inside the named folder, including inside the data folder', () => {
    const cache = join(home, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.0.0');
    expect(assertRemovable(cache, join(home, '.claude', 'plugins', 'cache'))).toBe(cache);
    const chroma = join(process.env.MEMINDEX_DATA_DIR!, 'chroma');
    expect(assertRemovable(chroma, process.env.MEMINDEX_DATA_DIR!)).toBe(chroma);
  });
});

function recursiveDeletes(rawSource: string): number[] {
  const source = rawSource
    .replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/gm, (_, lead: string) => lead);
  const lineOf = (index: number) => source.slice(0, index).split('\n').length;
  const hits: number[] = [];
  for (const match of source.matchAll(/\b(rmSync|rmdirSync|rm|rmdir)\s*\(/g)) {
    const start = (match.index ?? 0) + match[0].length;
    let depth = 1, end = start;
    while (end < source.length && depth > 0) {
      const ch = source[end++];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    const args = topLevelArgs(source.slice(start, end - 1));
    const options = (args[1] ?? '').trim();
    const provablyPlain = options === '' || (/^\{[^{}]*\}$/.test(options) && !/recursive|\.\.\./.test(options));
    if (!provablyPlain) hits.push(lineOf(match.index ?? 0));
  }
  const aliases = [
    /\b(rmSync|rmdirSync|rm|rmdir)\s+as\s+\w+/g,
    /\b(rmSync|rmdirSync|rm|rmdir)\s*:\s*[A-Za-z_$][\w$]*\s*[,}]/g,
    /=\s*(?:[\w$]+\.)*(rmSync|rmdirSync|rm|rmdir)\s*(?:;|,|\)|$)/gm,
    /\b(rmSync|rmdirSync|rm|rmdir)\s*\.\s*(bind|call|apply)\s*\(/g,
    /[(,]\s*(?:[\w$]+\.)+(rmSync|rmdirSync|rm|rmdir)\s*(?=[),])/g,
  ];
  for (const pattern of aliases) for (const match of source.matchAll(pattern)) hits.push(lineOf(match.index ?? 0));
  for (const match of source.matchAll(/\b\w*(exec|spawn|fork|run)\w*\s*\(|\$`/gi)) {
    const window = source.slice(match.index ?? 0, (match.index ?? 0) + 400);
    if (/(['"`])(\/(usr\/)?bin\/)?(rm|rmdir|shred|trash)\1|['"`][^'"`\n]*\brm\s+-/.test(window)) hits.push(lineOf(match.index ?? 0));
  }
  return [...new Set(hits)].sort((a, b) => a - b);
}

function topLevelArgs(text: string): string[] {
  const out = [''];
  let depth = 0;
  for (const ch of text) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) out.push('');
    else out[out.length - 1] += ch;
  }
  return out;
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
    [home, sep], [join(home, '.memindex'), home], [dataDir, tmpdir()],
    [home, join(home, '..')], [join(home, 'not-a-real-folder'), join(home, '.claude')],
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
    const offenders = [srcRoot, scriptsRoot].flatMap(dir => sourceFiles(dir))
      .filter(file => !helpers.includes(file))
      .flatMap(file => recursiveDeletes(readFileSync(file, 'utf8')).map(n => `${relative(repoRoot, file)}:${n}`));
    expect(offenders).toEqual([]);
  });

  it('the scan sees a bare recursive delete, on one line or several (fired against the broken case)', () => {
    expect(recursiveDeletes('x\n    rmSync(target, { recursive: true, force: true });')).toEqual([2]);
    expect(recursiveDeletes('await fs.promises.rm(\n  join(a, b),\n  { force: true, recursive: true },\n);')).toEqual([1]);
    expect(recursiveDeletes("execSync(`rm -rf ${dir}`)")).toEqual([1]);
    expect(recursiveDeletes("execFileSync('rm', ['-rf', target]);")).toEqual([1]);
    expect(recursiveDeletes("await execFileAsync('/bin/rm', ['-r', '-f', dir]);")).toEqual([1]);
    expect(recursiveDeletes("runCmd('rmdir', [dir]);")).toEqual([1]);
    expect(recursiveDeletes("import { rmSync as remove } from 'fs';\nremove(target, { recursive: true });")).toEqual([1]);
    expect(recursiveDeletes("const { rmSync: del } = require('fs');")).toEqual([1]);
    expect(recursiveDeletes("const del = fs.promises.rm;")).toEqual([1]);
    expect(recursiveDeletes("dirs.forEach(fs.rmSync);")).toEqual([1]);
    expect(recursiveDeletes("const { rmSync, existsSync } = require('fs');")).toEqual([]);
    expect(recursiveDeletes("runTasks([x]); // the user ran `rm -rf ~/.cache`\n/* rmSync(a, { recursive: true }) */")).toEqual([]);
    expect(recursiveDeletes("Bun.spawnSync(['rm', '-rf', dir]);")).toEqual([1]);
    expect(recursiveDeletes("spawn('git', ['rm', '--cached', file]);")).toEqual([1]);
    expect(recursiveDeletes('mkdirSync(dir, { recursive: true });')).toEqual([]);
    expect(recursiveDeletes('const opts = { recursive: true };\nrmSync(target, opts);')).toEqual([2]);
    expect(recursiveDeletes('rmSync(target, { ...base, force: true });')).toEqual([1]);
    expect(recursiveDeletes('rmSync(file, { force: true }); unlinkSync(other);')).toEqual([]);
  });
});
