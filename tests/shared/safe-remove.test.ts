import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'fs';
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

  it('protects a data folder named only in a settings file, in both helpers', () => {
    // os.homedir() is read once at startup, so the fake home goes to a fresh child.
    const fakeHome = mkdtempSync(join(tmpdir(), 'amem43-home-'));
    const custom = join(mkdtempSync(join(tmpdir(), 'amem43-custom-')), 'my-memory');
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

// Line numbers of every delete that might be recursive. Only an rm-family call
// with no options, or a literal options object that does not mention `recursive`,
// is provably non-recursive; options passed any other way (a variable, a spread)
// count as recursive. Plus a shell `rm -r` handed to exec/spawn.
function recursiveDeletes(rawSource: string): number[] {
  // Comments are blanked (newlines kept, so line numbers hold): prose that
  // mentions `rm -rf` is not a delete.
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
  // An rm-family function under another name cannot be followed by this scan, so
  // renaming or passing it around is itself an offence.
  const aliases = [
    /\b(rmSync|rmdirSync|rm|rmdir)\s+as\s+\w+/g,                       // import { rmSync as x }
    /\b(rmSync|rmdirSync|rm|rmdir)\s*:\s*[A-Za-z_$][\w$]*\s*[,}]/g,   // const { rmSync: x } =
    /=\s*(?:[\w$]+\.)*(rmSync|rmdirSync|rm|rmdir)\s*(?:;|,|\)|$)/gm,   // const x = fs.rmSync
    /\b(rmSync|rmdirSync|rm|rmdir)\s*\.\s*(bind|call|apply)\s*\(/g,  // rmSync.bind(...)
    /[(,]\s*(?:[\w$]+\.)+(rmSync|rmdirSync|rm|rmdir)\s*(?=[),])/g,     // list.forEach(fs.rmSync)
  ];
  for (const pattern of aliases) for (const match of source.matchAll(pattern)) hits.push(lineOf(match.index ?? 0));
  // Any child-process API handed rm/rmdir/shred/trash as the command, or a shell
  // string running `rm -...`, counts, whatever the arguments look like.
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
  it('finds none in src, scripts or the site', () => {
    const helpers = [join(srcRoot, 'shared', 'safe-remove.ts'), join(scriptsRoot, 'safe-remove.cjs')];
    const siteRoots = [join(repoRoot, 'site', 'app'), join(repoRoot, 'site', 'scripts')];
    const offenders = [srcRoot, scriptsRoot, ...siteRoots].flatMap(dir => sourceFiles(dir))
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
    expect(recursiveDeletes("spawn('git', ['rm', '--cached', file]);")).toEqual([1]); // conservative on purpose
    expect(recursiveDeletes('mkdirSync(dir, { recursive: true });')).toEqual([]);
    expect(recursiveDeletes('const opts = { recursive: true };\nrmSync(target, opts);')).toEqual([2]);
    expect(recursiveDeletes('rmSync(target, { ...base, force: true });')).toEqual([1]);
    expect(recursiveDeletes('rmSync(file, { force: true }); unlinkSync(other);')).toEqual([]);
  });
});
