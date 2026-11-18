#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { removeTree } = require('./safe-remove.cjs');

const EXIT_OK = 0;
const EXIT_BELOW_FLOOR = 1;
const EXIT_CANNOT_MEASURE = 2;

const AREAS = {
  worker: ['src/services/', 'src/supervisor/'],
  server: ['src/server/'],
  hooks: ['src/cli/', 'src/hooks/'],
  cli: ['src/npx-cli/'],
  sdk: ['src/sdk/'],
  storage: ['src/storage/', 'src/services/sqlite/'],
  integrations: ['src/integrations/', 'src/services/integrations/', 'src/services/install/', 'integrations/openclaw/src/'],
  viewer: ['src/ui/'],
  mcp: ['src/servers/'],
  shared: ['src/shared/', 'src/utils/', 'src/core/', 'src/types/', 'src/build/'],
};
const OVERALL_SCOPE = ['src/', 'integrations/openclaw/src/'];

const FLOORS = {
  overall: 62.0,
  areas: {
    worker: 74.0,
    server: 47.0,
    hooks: 63.0,
    cli: 36.5,
    sdk: 92.5,
    storage: 59.0,
    integrations: 55.5,
    viewer: 55.0,
    mcp: 88.0,
    shared: 79.5,
  },
  python: 88.0,
};

const SOURCE_RE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const isSource = (f) => SOURCE_RE.test(f) && !/\.d\.[mc]?ts$/.test(f) && !/\.(test|spec)\.[a-z]+$/.test(f);

function areaOf(file) {
  let best = null;
  let len = -1;
  for (const [area, prefixes] of Object.entries(AREAS)) {
    for (const p of prefixes) if (file.startsWith(p) && p.length > len) { best = area; len = p.length; }
  }
  return best;
}

function walk(root, rel) {
  const out = [];
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    // src/vendor holds unmodified third-party copies (json5), measured upstream like node_modules.
    if (entry.name === 'node_modules' || rel === 'src' && entry.name === 'vendor' || entry.name.startsWith('.')) continue;
    const child = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...walk(root, child));
    else if (isSource(child)) out.push(child);
  }
  return out;
}

function estimateLines(text) {
  let n = 0;
  let inBlock = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (inBlock) { if (line.includes('*/')) inBlock = false; continue; }
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('/*')) { if (!line.includes('*/')) inBlock = true; continue; }
    if (/^(import|export\s+type|type\s|interface\s)/.test(line)) continue;
    if (/^[\]})>;,]+$/.test(line)) continue;
    n++;
  }
  return n;
}

function parseLcov(text, root) {
  const files = new Map();
  const r = root.replace(/\\/g, '/').replace(/\/$/, '') + '/';
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      let f = line.slice(3).replace(/\\/g, '/');
      if (f.startsWith(r)) f = f.slice(r.length);
      if (f.startsWith('./')) f = f.slice(2);
      cur = { lines: new Map(), found: 0, hit: 0 };
      files.set(f, cur);
    } else if (cur && line.startsWith('DA:')) {
      const [n, count] = line.slice(3).split(',');
      cur.lines.set(n, (cur.lines.get(n) || 0) + (Number(count) || 0));
    } else if (cur && line.startsWith('LF:')) cur.found = Number(line.slice(3)) || 0;
    else if (cur && line.startsWith('LH:')) cur.hit = Number(line.slice(3)) || 0;
    else if (line === 'end_of_record') cur = null;
  }
  return files;
}

function mergeLcov(paths, root) {
  const merged = new Map();
  for (const p of paths) {
    for (const [f, c] of parseLcov(fs.readFileSync(p, 'utf8'), root)) {
      const prev = merged.get(f);
      if (!prev) { merged.set(f, c); continue; }
      for (const [n, count] of c.lines) prev.lines.set(n, (prev.lines.get(n) || 0) + count);
      if (c.hit > prev.hit) { prev.hit = c.hit; prev.found = c.found; }
    }
  }
  const out = new Map();
  for (const [f, c] of merged) {
    if (c.lines.size) {
      let hit = 0;
      for (const count of c.lines.values()) if (count > 0) hit++;
      out.set(f, { found: c.lines.size, hit });
    } else out.set(f, { found: c.found, hit: c.hit });
  }
  return out;
}

const fmt = (n) => (n === null || n === undefined ? '-' : n.toFixed(1));
const pct = (hit, found) => (found ? (100 * hit) / found : 0);

function floorProblems(floors) {
  const problems = [];
  const check = (name, v) => {
    if (v === null) return;
    if (typeof v !== 'number' || !Number.isFinite(v)) problems.push(`${name}: floor ${JSON.stringify(v)} is not a number`);
    else if (v <= 0) problems.push(`${name}: floor ${v} can never fail, which is a defect. Remove the floor or set a real one.`);
    else if (v > 100) problems.push(`${name}: floor ${v} is above 100`);
  };
  check('overall', floors.overall);
  check('python', floors.python);
  for (const [a, v] of Object.entries(floors.areas)) {
    if (!AREAS[a]) problems.push(`${a}: has a floor but is not an area`);
    check(a, v);
  }
  return problems;
}

function gate({ root, lcovPaths, pythonPath, floors, summaryPath }) {
  const out = [];
  const md = [];
  const say = (s = '') => out.push(s);
  const note = (s = '') => md.push(s);
  const finish = (code) => {
    if (summaryPath) fs.appendFileSync(summaryPath, md.join('\n') + '\n');
    return { code, text: out.join('\n') + '\n' + md.join('\n') + '\n' };
  };
  const cannot = (what, fix) => {
    say(`CANNOT MEASURE: ${what}`);
    say(`  No coverage number was produced, so this says nothing about coverage. It is not a floor breach and not a pass. ${fix}`);
    note('### Coverage gate: CANNOT MEASURE');
    note();
    note(`${what}`);
    note();
    note(`This is **not** a coverage regression. ${fix}`);
    return finish(EXIT_CANNOT_MEASURE);
  };

  const bad = floorProblems(floors);
  if (bad.length) return cannot(`the floors in scripts/coverage-check.cjs are wrong: ${bad.join('; ')}`, 'Fix the FLOORS table.');

  if (!lcovPaths.length) return cannot('no --lcov file was given.', 'Pass the lcov.info written by `bun test --coverage --coverage-reporter=lcov`.');
  for (const p of lcovPaths) {
    if (!fs.existsSync(p) || !fs.statSync(p).size) return cannot(`the lcov file ${p} is missing or empty.`, 'The test step did not write coverage; read its log.');
  }
  const lcov = mergeLcov(lcovPaths, root);

  const totals = {};
  for (const a of Object.keys(AREAS)) totals[a] = { found: 0, hit: 0, files: 0, unloaded: 0 };
  const overall = { found: 0, hit: 0, files: 0, unloaded: 0 };
  const inOverall = (f) => OVERALL_SCOPE.some((p) => f.startsWith(p));
  const all = new Set(Object.values(AREAS).flat().flatMap((p) => walk(root, p.replace(/\/$/, ''))));
  let inScope = 0;
  for (const file of all) {
    const t = totals[areaOf(file)];
    const c = lcov.get(file);
    let found = 0;
    let hit = 0;
    if (c) {
      found = c.found;
      hit = c.hit;
      inScope++;
    } else {
      found = estimateLines(fs.readFileSync(path.join(root, file), 'utf8'));
      t.unloaded++;
      if (inOverall(file)) overall.unloaded++;
    }
    t.found += found;
    t.hit += hit;
    t.files++;
    if (inOverall(file)) {
      overall.found += found;
      overall.hit += hit;
      overall.files++;
    }
  }
  if (!inScope) return cannot(`the lcov file(s) name no file under ${OVERALL_SCOPE.join(', ')}.`, 'Coverage ran from the wrong folder, or the lcov paths are not repo-relative.');

  let python = null;
  if (!pythonPath) return cannot('no --python coverage file was given.', 'Pass the JSON written by `coverage json` for integrations/hermes/memindex.');
  if (!fs.existsSync(pythonPath)) return cannot(`the Python coverage file ${pythonPath} is missing.`, 'The Hermes test step did not write coverage; read its log.');
  try {
    const j = JSON.parse(fs.readFileSync(pythonPath, 'utf8'));
    if (!j.files || !Object.keys(j.files).length || !j.totals || !j.totals.num_statements) {
      return cannot(`the Python coverage file ${pythonPath} lists no measured files.`, 'Check `--source` in the Hermes coverage step: it must match the path the tests import.');
    }
    python = { pct: j.totals.percent_covered, statements: j.totals.num_statements, files: Object.keys(j.files).length };
  } catch (e) {
    return cannot(`the Python coverage file ${pythonPath} is not readable JSON (${e.message}).`, 'Re-run `coverage json`.');
  }

  const rows = [];
  let below = 0;
  let unmeasured = 0;
  let uncalibrated = 0;
  const row = (scope, actual, floor, detail) => {
    let result;
    if (actual === null) { result = 'NO MEASUREMENT'; unmeasured++; }
    else if (floor === null) { result = 'NOT CALIBRATED'; uncalibrated++; } else if (actual + 1e-9 < floor) { result = 'BELOW FLOOR'; below++; } else result = 'ok';
    rows.push({ scope, actual, floor, result, detail });
  };
  row('OVERALL (TS)', overall.found ? pct(overall.hit, overall.found) : null, floors.overall, `${overall.hit}/${overall.found} lines, ${overall.files} files, ${overall.unloaded} never loaded`);
  for (const a of Object.keys(AREAS)) {
    const t = totals[a];
    const actual = t.files ? pct(t.hit, t.found) : null;
    row(a, actual, floors.areas[a] ?? null, `${t.hit}/${t.found} lines, ${t.files} files, ${t.unloaded} never loaded`);
  }
  row('python (hermes)', python.pct, floors.python, `${python.statements} statements, ${python.files} files`);

  say(`${'scope'.padEnd(18)} ${'actual'.padStart(7)} ${'floor'.padStart(7)}   result          detail`);
  for (const r of rows) say(`${r.scope.padEnd(18)} ${fmt(r.actual).padStart(6)}% ${fmt(r.floor).padStart(6)}%   ${r.result.padEnd(15)} ${r.detail}`);

  note('### Coverage gate');
  note();
  note('Lines covered by `bun test tests` + `bun test openclaw` (TypeScript) and `unittest` (Python, integrations/hermes/memindex). A file no test loads counts at 0% with an estimated line count. Floors live in `scripts/coverage-check.cjs`.');
  note();
  note('| scope | actual | floor | result | detail |');
  note('|---|---:|---:|---|---|');
  for (const r of rows) note(`| ${r.scope} | ${fmt(r.actual)}% | ${fmt(r.floor)}% | ${r.result} | ${r.detail} |`);
  note();

  if (below) {
    const names = rows.filter((r) => r.result === 'BELOW FLOOR').map((r) => r.scope).join(', ');
    say(`FAIL: BELOW FLOOR: ${names}`);
    note(`**FAIL: coverage dropped below a floor (${names}).** Add tests. Floors are never lowered to get green.`);
    if (unmeasured) note(`(${unmeasured} scope(s) had NO MEASUREMENT as well; that is a separate problem.)`);
    return finish(EXIT_BELOW_FLOOR);
  }
  if (unmeasured) {
    const names = rows.filter((r) => r.result === 'NO MEASUREMENT').map((r) => r.scope).join(', ');
    return cannot(`no number for: ${names}. Their folders hold no source files.`, 'An area was renamed or deleted; fix AREAS in scripts/coverage-check.cjs.');
  }
  if (uncalibrated) {
    const names = rows.filter((r) => r.result === 'NOT CALIBRATED').map((r) => r.scope).join(', ');
    say(`NOT CALIBRATED: ${names}`);
    note(`**NOT CALIBRATED: ${names} have no floor yet.** Set each 2-3 points under the number above, in scripts/coverage-check.cjs.`);
    return finish(EXIT_CANNOT_MEASURE);
  }
  say('PASS: every coverage floor held.');
  note('**PASS: every coverage floor held.**');
  return finish(EXIT_OK);
}

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-'));
  const fails = [];
  let cases = 0;
  try {
    const put = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmp, rel), text);
    };
    const files = [];
    for (const [area, prefixes] of Object.entries(AREAS)) {
      prefixes.forEach((p, i) => { const f = `${p}f${i}.ts`; put(f, 'export const x = 1;\n'); files.push({ area, f }); });
    }

    const lcovFor = (pctOf) => files.map(({ area, f }) => {
      const found = 1000;
      const hit = Math.round(pctOf(area) * 10);
      return `SF:${path.join(tmp, f)}\nLF:${found}\nLH:${hit}\nend_of_record`;
    }).join('\n') + '\n';
    const pyFor = (p) => JSON.stringify({ files: { 'integrations/hermes/memindex/client.py': {} }, totals: { percent_covered: p, num_statements: 200 } });

    const runWith = (label, { floors = FLOORS, areaPct = () => 100, py = 100, lcov = true, pyFile = true, extraLcov = null }) => {
      const lcovPath = path.join(tmp, `${label.replace(/\W+/g, '-')}.info`);
      fs.writeFileSync(lcovPath, extraLcov ?? lcovFor(areaPct));
      const pyPath = path.join(tmp, `${label.replace(/\W+/g, '-')}.json`);
      fs.writeFileSync(pyPath, pyFor(py));
      return gate({ root: tmp, lcovPaths: lcov ? [lcovPath] : [], pythonPath: pyFile ? pyPath : path.join(tmp, 'missing.json'), floors, summaryPath: null });
    };
    const expect = (label, want, got, mustSay = [], mustNotSay = []) => {
      cases++;
      if (got.code !== want) fails.push(`${label}: wanted exit ${want}, got ${got.code}\n${got.text}`);
      for (const s of mustSay) if (!got.text.includes(s)) fails.push(`${label}: output should say "${s}"`);
      for (const s of mustNotSay) if (got.text.includes(s)) fails.push(`${label}: output must not say "${s}"`);
    };

    const unset = [FLOORS.overall, FLOORS.python, ...Object.values(FLOORS.areas)].filter((v) => v === null).length;
    if (unset) fails.push(`${unset} floor(s) are not calibrated, so they cannot be proven to fire`);

    expect('a clean run', unset ? EXIT_CANNOT_MEASURE : EXIT_OK, runWith('clean', {}), unset ? ['NOT CALIBRATED'] : ['PASS']);

    for (const [area, floor] of Object.entries(FLOORS.areas)) {
      if (floor === null) continue;
      const got = runWith(`area ${area}`, { areaPct: (a) => (a === area ? floor - 0.5 : 100) });
      expect(`area ${area} below its floor`, EXIT_BELOW_FLOOR, got, [`BELOW FLOOR: ${area}`], ['CANNOT MEASURE']);
    }

    if (FLOORS.overall !== null) {
      expect('overall below its floor', EXIT_BELOW_FLOOR, runWith('overall', { areaPct: () => FLOORS.overall - 0.5 }), ['OVERALL (TS)', 'BELOW FLOOR'], ['CANNOT MEASURE']);
    }

    if (FLOORS.python !== null) {
      expect('python below its floor', EXIT_BELOW_FLOOR, runWith('python', { py: FLOORS.python - 0.5 }), ['BELOW FLOOR: python (hermes)'], ['CANNOT MEASURE']);
    }

    const atFloor = { overall: 50, areas: Object.fromEntries(Object.keys(FLOORS.areas).map((a) => [a, 50])), python: 50 };
    expect('exactly at every floor holds', EXIT_OK, runWith('at floor', { floors: atFloor, areaPct: () => 50, py: 50 }), ['PASS']);

    expect('no lcov file', EXIT_CANNOT_MEASURE, runWith('no lcov', { floors: atFloor, lcov: false }), ['CANNOT MEASURE'], ['BELOW FLOOR']);

    expect('lcov naming nothing in scope', EXIT_CANNOT_MEASURE, runWith('wrong scope', { floors: atFloor, extraLcov: 'SF:/elsewhere/x.ts\nLF:10\nLH:10\nend_of_record\n' }), ['CANNOT MEASURE'], ['BELOW FLOOR']);

    expect('no python file', EXIT_CANNOT_MEASURE, runWith('no py', { floors: atFloor, pyFile: false }), ['CANNOT MEASURE'], ['BELOW FLOOR']);

    expect('a zero floor is refused', EXIT_CANNOT_MEASURE, runWith('zero floor', { floors: { ...atFloor, python: 0 } }), ['can never fail']);

    expect('a floor on an unknown area is refused', EXIT_CANNOT_MEASURE, runWith('unknown floor', { floors: { ...atFloor, areas: { ...atFloor.areas, unknown: 5 } } }), ['unknown: has a floor but is not an area']);

    put('src/sdk/unloaded.ts', 'const a = 1;\nconst b = 2;\n');
    const got11 = runWith('unloaded file', { floors: atFloor });
    expect('an unloaded file is counted', EXIT_OK, got11, ['| sdk | 99.8% | 50.0% | ok | 1000/1002 lines, 2 files, 1 never loaded |']);

    fs.renameSync(path.join(tmp, 'src/sdk'), path.join(tmp, 'src/sdk-moved'));
    expect('a vanished area', EXIT_CANNOT_MEASURE, runWith('vanished', { floors: atFloor }), ['no number for: sdk'], ['BELOW FLOOR']);
    fs.renameSync(path.join(tmp, 'src/sdk-moved'), path.join(tmp, 'src/sdk'));

    const shard = (first) => files.map(({ f }) => {
      const da = [];
      for (let n = 1; n <= 1000; n++) da.push(`DA:${n},${(n <= 500) === first ? 1 : 0}`);
      return `SF:${f}\n${da.join('\n')}\nLF:1000\nLH:500\nend_of_record`;
    }).join('\n') + '\n';
    const shardA = path.join(tmp, 'shard-a.info');
    const shardB = path.join(tmp, 'shard-b.info');
    fs.writeFileSync(shardA, shard(true));
    fs.writeFileSync(shardB, shard(false));
    const pyOk = path.join(tmp, 'py-ok.json');
    fs.writeFileSync(pyOk, pyFor(100));
    const high = { overall: 90, areas: Object.fromEntries(Object.keys(FLOORS.areas).map((a) => [a, 90])), python: 90 };
    expect('shards union per line', EXIT_OK, gate({ root: tmp, lcovPaths: [shardA, shardB], pythonPath: pyOk, floors: high, summaryPath: null }), ['PASS']);

    cases++;
    const real = path.join(__dirname, '..');
    const orphans = OVERALL_SCOPE.flatMap((s) => walk(real, s.replace(/\/$/, ''))).filter((f) => !areaOf(f));
    if (orphans.length) fails.push(`files in no area: ${orphans.slice(0, 10).join(', ')}${orphans.length > 10 ? ' ...' : ''}`);

    const expected = 11 + Object.values(FLOORS.areas).filter((v) => v !== null).length + (FLOORS.overall !== null ? 1 : 0) + (FLOORS.python !== null ? 1 : 0);
    if (cases !== expected) fails.push(`${cases} cases ran, expected ${expected}; one was skipped or dropped`);
  } finally {
    removeTree(tmp, os.tmpdir());
  }
  if (fails.length) {
    for (const f of fails) console.error(`coverage-check self-test: ${f}`);
    return 1;
  }
  console.log(`coverage-check: self-test passed (${cases} cases; every floor fired by name)`);
  return 0;
}

function main(argv) {
  if (argv.includes('--self-test')) return selfTest();
  const lcovPaths = [];
  let pythonPath = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--lcov') lcovPaths.push(argv[++i]);
    else if (argv[i] === '--python') pythonPath = argv[++i];
    else { console.error(`unknown argument ${argv[i]}`); return EXIT_CANNOT_MEASURE; }
  }
  const r = gate({ root: path.join(__dirname, '..'), lcovPaths, pythonPath, floors: FLOORS, summaryPath: process.env.GITHUB_STEP_SUMMARY || null });
  process.stdout.write(r.text);
  return r.code;
}

process.exitCode = main(process.argv.slice(2));
