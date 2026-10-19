#!/usr/bin/env node
// AMEM-81: the coverage floor gate. Copies the design of Eight.ly OS's
// scripts/coverage-check.sh (EOS-396).
//
// This file is the ONLY place the floors live. docs/coverage-gate.md explains
// them and deliberately does not repeat the numbers.
//
// A floor, not a target. Each floor sits 2-3 points under what CI measured when
// it was set, so ordinary churn does not fail a PR and a real loss does. Floors
// only ever go up: raise one when its area climbs, never lower one to get green.
// A floor that can never fail is a defect, so a floor of 0 or less is refused.
//
// The gate reads files; it never runs tests. CI's test steps write the coverage
// files and hand them here:
//
//   node scripts/coverage-check.cjs --lcov <lcov.info> [--lcov <lcov.info> ...] --python <coverage.json>
//   node scripts/coverage-check.cjs --self-test
//
// Three outcomes, three exit statuses (as in Eight.ly's gate, EOS-1880):
//   0  every floor measured and held                 a fact about the code
//   1  a measured number is BELOW ITS FLOOR          a fact about the code
//   2  CANNOT MEASURE, or the floors are not set     a fact about the build or this file
// CI fails on both 1 and 2; the words tell the reader what to fix.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { removeTree } = require('./safe-remove.cjs');

const EXIT_OK = 0;
const EXIT_BELOW_FLOOR = 1;
const EXIT_CANNOT_MEASURE = 2;

// Areas are path prefixes from the repo root. A file belongs to the area with
// the longest matching prefix, so src/services/sqlite/ is storage, not worker.
// Every TypeScript file under OVERALL_SCOPE lands in exactly one area.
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
  // site/ has no tests at all and its own workflow. It is reported so the gap
  // shows, and it has no floor: a floor on 0% can never fail.
  site: ['site/app/'],
};
const OVERALL_SCOPE = ['src/', 'integrations/openclaw/src/'];

// THE FLOORS. Percent of lines. Calibrated on CI run 39008408245 (17 Oct 2026),
// each 3 points under what it measured, rounded down to the half point. The
// measured number is in the comment so the next raise starts from a fact.
// null would mean not calibrated, which fails the gate (exit 2).
const FLOORS = {
  overall: 62.0, // measured 65.0
  areas: {
    worker: 74.0, // 77.3
    server: 47.0, // 49.6 (AMEM-89: baseline CI lcov + new non-Postgres tests; Postgres still excluded)
    hooks: 63.0, // 66.1
    cli: 36.5, // 39.1 (AMEM-88: saved CI lcov + real CLI/source-handler data tests)
    sdk: 92.5, // 95.5
    storage: 59.0, // 62.2
    integrations: 55.5, // 58.7
    viewer: 18.0, // 21.4 (Chrome-driven code is not in bun's report)
    mcp: 18.5, // 21.6
    shared: 79.5, // 82.8
  },
  // integrations/hermes/memindex (the Hermes provider), Python statements.
  python: 88.0, // 91.1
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
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const child = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...walk(root, child));
    else if (isSource(child)) out.push(child);
  }
  return out;
}

// Bun's lcov lists only the files some test loaded. A file no test ever loads
// would otherwise vanish from the denominator and make an area look better
// than it is, so it is counted here at 0% with an estimate of its executable
// lines: non-blank lines that are not comments, imports or bare braces.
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

// Per file: the set of executable lines (DA records) and which were hit, plus
// LF/LH as a fallback for a reporter that writes no DA lines.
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

// The suite runs in shards, and two shards can load the same file. A line is
// covered if ANY shard ran it, so DA records are unioned per line; adding LF/LH
// across shards would count the file twice.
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

// Floors are checked before anything is measured: a bad floors table is a
// fault in this file, and every run would report it.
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
  if ('site' in floors.areas) problems.push('site: has no tests, so a floor there can never be met or never fail. It is reported only.');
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

  // Totals per area: lcov lines for loaded files, estimates for the rest.
  const totals = {};
  for (const a of Object.keys(AREAS)) totals[a] = { found: 0, hit: 0, files: 0, unloaded: 0 };
  const overall = { found: 0, hit: 0, files: 0, unloaded: 0 };
  const inOverall = (f) => OVERALL_SCOPE.some((p) => f.startsWith(p)) && !f.startsWith('site/');
  // Each file once, under the area with its longest matching prefix.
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

  // Python.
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

  // The table.
  const rows = [];
  let below = 0;
  let unmeasured = 0;
  let uncalibrated = 0;
  const row = (scope, actual, floor, detail, floorApplies = true) => {
    let result;
    if (actual === null) { result = 'NO MEASUREMENT'; unmeasured++; } else if (!floorApplies) result = 'reported only';
    else if (floor === null) { result = 'NOT CALIBRATED'; uncalibrated++; } else if (actual + 1e-9 < floor) { result = 'BELOW FLOOR'; below++; } else result = 'ok';
    rows.push({ scope, actual, floor, result, detail });
  };
  row('OVERALL (TS)', overall.found ? pct(overall.hit, overall.found) : null, floors.overall, `${overall.hit}/${overall.found} lines, ${overall.files} files, ${overall.unloaded} never loaded`);
  for (const a of Object.keys(AREAS)) {
    const t = totals[a];
    // An area whose folders hold no source at all was renamed or deleted. A
    // floor on it can never fail, which reads exactly like a floor being met.
    const actual = t.files ? pct(t.hit, t.found) : null;
    row(a, actual, floors.areas[a] ?? null, `${t.hit}/${t.found} lines, ${t.files} files, ${t.unloaded} never loaded`, a !== 'site');
  }
  row('python (hermes)', python.pct, floors.python, `${python.statements} statements, ${python.files} files`);

  say(`${'scope'.padEnd(18)} ${'actual'.padStart(7)} ${'floor'.padStart(7)}   result          detail`);
  for (const r of rows) say(`${r.scope.padEnd(18)} ${fmt(r.actual).padStart(6)}% ${fmt(r.floor).padStart(6)}%   ${r.result.padEnd(15)} ${r.detail}`);

  note('### Coverage gate (AMEM-81)');
  note();
  note('Lines covered by `bun test tests` + `bun test integrations/openclaw` (TypeScript) and `unittest` (Python, integrations/hermes/memindex). A file no test loads counts at 0% with an estimated line count. Floors live in `scripts/coverage-check.cjs`.');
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

// --- self-test --------------------------------------------------------------
//
// Feeds the gate synthetic coverage files over a synthetic tree, using the REAL
// floors above, and requires each floor to fire by name. A floor that cannot be
// driven below is a floor that can never fail.

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem81-coverage-'));
  const fails = [];
  let cases = 0;
  try {
    const put = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmp, rel), text);
    };
    // One loaded file per area prefix, and one never-loaded file in site/.
    const files = [];
    for (const [area, prefixes] of Object.entries(AREAS)) {
      if (area === 'site') continue;
      prefixes.forEach((p, i) => { const f = `${p}f${i}.ts`; put(f, 'export const x = 1;\n'); files.push({ area, f }); });
    }
    put('site/app/page.tsx', 'const a = 1;\nconst b = 2;\n');

    // lcov with each file at a chosen percent (1000 lines, so tenths are exact).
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

    // Floors must be set for the per-floor cases to mean anything. Until they
    // are, the self-test fails too: an uncalibrated gate has not been proven.
    const unset = [FLOORS.overall, FLOORS.python, ...Object.values(FLOORS.areas)].filter((v) => v === null).length;
    if (unset) fails.push(`${unset} floor(s) are not calibrated, so they cannot be proven to fire`);

    // 1. Everything at 100%: pass.
    expect('a clean run', unset ? EXIT_CANNOT_MEASURE : EXIT_OK, runWith('clean', {}), unset ? ['NOT CALIBRATED'] : ['PASS']);

    // 2. Each area floor fires by name, alone.
    for (const [area, floor] of Object.entries(FLOORS.areas)) {
      if (floor === null) continue;
      const got = runWith(`area ${area}`, { areaPct: (a) => (a === area ? floor - 0.5 : 100) });
      expect(`area ${area} below its floor`, EXIT_BELOW_FLOOR, got, [`BELOW FLOOR: ${area}`], ['CANNOT MEASURE']);
    }

    // 3. The overall floor fires by name.
    if (FLOORS.overall !== null) {
      expect('overall below its floor', EXIT_BELOW_FLOOR, runWith('overall', { areaPct: () => FLOORS.overall - 0.5 }), ['OVERALL (TS)', 'BELOW FLOOR'], ['CANNOT MEASURE']);
    }

    // 4. The Python floor fires by name.
    if (FLOORS.python !== null) {
      expect('python below its floor', EXIT_BELOW_FLOOR, runWith('python', { py: FLOORS.python - 0.5 }), ['BELOW FLOOR: python (hermes)'], ['CANNOT MEASURE']);
    }

    // 5. Exactly at the floor holds (a floor is a minimum, not a strict bound).
    const atFloor = { overall: 50, areas: Object.fromEntries(Object.keys(FLOORS.areas).map((a) => [a, 50])), python: 50 };
    expect('exactly at every floor holds', EXIT_OK, runWith('at floor', { floors: atFloor, areaPct: () => 50, py: 50 }), ['PASS']);

    // 6. No lcov file: cannot measure, never "below floor".
    expect('no lcov file', EXIT_CANNOT_MEASURE, runWith('no lcov', { floors: atFloor, lcov: false }), ['CANNOT MEASURE'], ['BELOW FLOOR']);

    // 7. lcov that names nothing in scope (wrong folder): cannot measure.
    expect('lcov naming nothing in scope', EXIT_CANNOT_MEASURE, runWith('wrong scope', { floors: atFloor, extraLcov: 'SF:/elsewhere/x.ts\nLF:10\nLH:10\nend_of_record\n' }), ['CANNOT MEASURE'], ['BELOW FLOOR']);

    // 8. No Python coverage file: cannot measure.
    expect('no python file', EXIT_CANNOT_MEASURE, runWith('no py', { floors: atFloor, pyFile: false }), ['CANNOT MEASURE'], ['BELOW FLOOR']);

    // 9. A floor of 0 can never fail, so it is refused.
    expect('a zero floor is refused', EXIT_CANNOT_MEASURE, runWith('zero floor', { floors: { ...atFloor, python: 0 } }), ['can never fail']);

    // 10. A floor on site/ (no tests) is refused.
    expect('a floor on site is refused', EXIT_CANNOT_MEASURE, runWith('site floor', { floors: { ...atFloor, areas: { ...atFloor.areas, site: 5 } } }), ['site: has no tests']);

    // 11. A file no test loads counts against its area. site/ has one, and is
    //     reported at 0% with no floor.
    const got11 = runWith('site reported', { floors: atFloor });
    expect('an unloaded file is counted, site reported only', EXIT_OK, got11, ['| site | 0.0% | -% | reported only | 0/2 lines, 1 files, 1 never loaded |']);

    // 12. An area whose folders are gone is NO MEASUREMENT, not 0% and not a pass.
    fs.renameSync(path.join(tmp, 'src/sdk'), path.join(tmp, 'src/sdk-moved'));
    expect('a vanished area', EXIT_CANNOT_MEASURE, runWith('vanished', { floors: atFloor }), ['no number for: sdk'], ['BELOW FLOOR']);
    fs.renameSync(path.join(tmp, 'src/sdk-moved'), path.join(tmp, 'src/sdk'));

    // 13. Shards: two lcov files, each running half of every file's lines.
    //     The union is 100%; taking either half alone would read 50%.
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

    // 14. Every source file in the real tree belongs to exactly one area.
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
