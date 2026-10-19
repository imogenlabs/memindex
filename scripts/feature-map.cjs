#!/usr/bin/env node
// AMEM-81: the feature map. Lists every HTTP route (worker and server), CLI
// command, hook event, MCP tool, installer and user setting, read from the code
// that registers them, and says whether at least one test names it.
//
// "A test names it" is the rule, and it is a heuristic: a test file contains the
// route path, the quoted command or tool name, the installer's module name or
// the setting key (rules per kind below). It says a test points at the feature,
// not that every branch of it runs. Line coverage is coverage-check.cjs's job.
//
// The gate: a feature no test names must be listed in feature-map-allowlist.json.
// A NEW untested feature fails CI. The allowlist may only shrink: an entry that
// is now tested or no longer exists fails until it is removed, and with
// --base-allowlist an entry the base branch did not have fails too.
//
// Usage:
//   node scripts/feature-map.cjs [--base-allowlist <file>]   gate + map
//   node scripts/feature-map.cjs --list-untested             print untested ids
//   node scripts/feature-map.cjs --self-test
//
// Reads files only. Safe to run anywhere; it runs no tests.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { removeTree } = require('./safe-remove.cjs');

const ALLOWLIST = 'scripts/feature-map-allowlist.json';

function read(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function walk(root, rel, keep) {
  const out = [];
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const child = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...walk(root, child, keep));
    else if (keep(child)) out.push(child);
  }
  return out;
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// --- enumeration -----------------------------------------------------------

// Express registrations: app.get('/x', ...), router.post(\n  '/x', ...).
// The path may sit on the next line (SessionRoutes.ts does that six times), so
// whitespace is allowed before the literal. Calls whose first argument is not a
// literal are counted, not skipped: they are routes the map cannot see.
function routes(root, dir, kind) {
  const found = [];
  const unreadable = [];
  for (const file of walk(root, dir, (f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))) {
    const text = read(root, file);
    for (const m of text.matchAll(/\b(?:app|router)\.(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`]*)\2/g)) {
      found.push({ kind, id: `${kind} ${m[1].toUpperCase()} ${m[3]}`, name: `${m[1].toUpperCase()} ${m[3]}`, file, line: lineOf(text, m.index), probe: { type: 'route', path: m[3] } });
    }
    for (const m of text.matchAll(/\b(?:app|router)\.(get|post|put|patch|delete|all)\(\s*(?!['"`\s])/g)) {
      unreadable.push(`${file}:${lineOf(text, m.index)}`);
    }
  }
  return { found, unreadable };
}

// CLI commands: the case labels of the switch in main(). Labels that fall
// through to one body are one command with aliases; flags are aliases only.
function cliCommands(root) {
  const file = 'src/npx-cli/index.ts';
  const text = read(root, file);
  const start = text.indexOf('switch (command)');
  if (start < 0) throw new Error(`${file}: no "switch (command)" found`);
  const body = text.slice(start);
  const out = [];
  let group = [];
  let groupLine = 0;
  for (const m of body.matchAll(/case\s+'([^']*)'\s*:\s*(\{)?/g)) {
    if (!group.length) groupLine = lineOf(text, start + m.index);
    group.push(m[1]);
    if (m[2]) {
      const words = group.filter((w) => w && !w.startsWith('-'));
      const name = words[0] || group.find((w) => w) || '(no command)';
      out.push({ kind: 'cli', id: `cli ${name}`, name: group.filter((w) => w).join(' | ') || name, file, line: groupLine, probe: { type: 'cli', words } });
      group = [];
    }
  }
  return out;
}

function hooks(root) {
  const file = 'src/cli/handlers/index.ts';
  const text = read(root, file);
  const m = text.match(/const handlers\s*:[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (!m) throw new Error(`${file}: no "const handlers" record found`);
  const out = [];
  for (const e of m[1].matchAll(/'([a-z-]+)'\s*:\s*(\w+)/g)) {
    const imp = text.match(new RegExp(`import\\s*\\{[^}]*\\b${e[2]}\\b[^}]*\\}\\s*from\\s*'\\./([\\w-]+)\\.js'`));
    out.push({ kind: 'hook', id: `hook ${e[1]}`, name: e[1], file, line: lineOf(text, m.index + m[0].indexOf(e[0])), probe: { type: 'hook', event: e[1], module: imp ? imp[1] : null } });
  }
  return out;
}

// MCP tools: a `name: '...'` directly followed by `description:`. The server's
// own { name, version } info object does not match.
function mcpTools(root) {
  const out = [];
  for (const file of ['src/servers/mcp-server.ts', ...walk(root, 'src/server/mcp', (f) => f.endsWith('.ts'))]) {
    if (!fs.existsSync(path.join(root, file))) continue;
    const text = read(root, file);
    for (const m of text.matchAll(/name:\s*'([a-z_]+)',\s*description:/g)) {
      const where = file.startsWith('src/server/') ? 'server' : 'worker';
      out.push({ kind: 'mcp', id: `mcp ${where} ${m[1]}`, name: `${m[1]} (${where})`, file, line: lineOf(text, m.index), probe: { type: 'mcp', name: m[1] } });
    }
  }
  return out;
}

function installers(root) {
  return walk(root, 'src/services/integrations', (f) => /Installer\.ts$/.test(f)).map((file) => {
    const base = path.basename(file, '.ts');
    return { kind: 'installer', id: `installer ${base}`, name: base, file, line: 1, probe: { type: 'text', text: base } };
  });
}

function settings(root) {
  const file = 'src/shared/SettingsDefaultsManager.ts';
  const text = read(root, file);
  const m = text.match(/export interface SettingsDefaults\s*\{([\s\S]*?)\n\}/);
  if (!m) throw new Error(`${file}: no "export interface SettingsDefaults" found`);
  const out = [];
  for (const k of m[1].matchAll(/^\s+([A-Z][A-Z0-9_]+)\??\s*:/gm)) {
    out.push({ kind: 'setting', id: `setting ${k[1]}`, name: k[1], file, line: lineOf(text, m.index + k.index), probe: { type: 'text', text: k[1] } });
  }
  return out;
}

function enumerate(root) {
  const worker = routes(root, 'src/services', 'worker-route');
  const server = routes(root, 'src/server', 'server-route');
  const features = [...worker.found, ...server.found, ...cliCommands(root), ...hooks(root), ...mcpTools(root), ...installers(root), ...settings(root)];
  // One feature per id: a path registered twice (two runtimes share a handler
  // file) is still one feature.
  const seen = new Map();
  for (const f of features) if (!seen.has(f.id)) seen.set(f.id, f);
  return { features: [...seen.values()], unreadable: [...worker.unreadable, ...server.unreadable] };
}

// --- "a test names it" -----------------------------------------------------

function testCorpus(root) {
  const isTest = (f) => /\.(ts|tsx|js|mjs|cjs|py|sh)$/.test(f);
  const files = [...walk(root, 'tests', isTest), ...walk(root, 'integrations/openclaw/src', (f) => /\.test\.ts$/.test(f))];
  return files.map((f) => ({ file: f, text: read(root, f) }));
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const quoted = (word) => new RegExp(`['"\`]${esc(word)}['"\`]`);

function routeRegex(p) {
  const parts = p.split('/').map((seg) => {
    if (seg.startsWith(':')) return "[^/'\"`\\s?]+";
    if (seg.startsWith('*')) return '.*';
    return esc(seg);
  });
  // The path must end where a quote, query, template or whitespace starts, so
  // /api/export does not count as a test of /api/exports.
  return new RegExp(`${parts.join('/')}(?=['"\`?#\\s$]|$)`);
}

function isNamed(feature, corpus) {
  const p = feature.probe;
  switch (p.type) {
    case 'route': {
      const re = routeRegex(p.path);
      return corpus.some((t) => re.test(t.text));
    }
    case 'cli':
      return corpus.some((t) => t.text.includes('npx-cli') && p.words.some((w) => quoted(w).test(t.text)));
    case 'hook':
      return corpus.some((t) =>
        (p.module && new RegExp(`cli/handlers/${esc(p.module)}(\\.js|\\.ts)?['"\`]`).test(t.text)) ||
        (/cli\/handlers|hook-command/.test(t.text) && quoted(p.event).test(t.text)));
    case 'mcp':
      return corpus.some((t) => /mcp/i.test(t.text) && quoted(p.name).test(t.text));
    case 'text':
      return corpus.some((t) => t.text.includes(p.text));
    default:
      throw new Error(`unknown probe ${p.type}`);
  }
}

// --- gate ------------------------------------------------------------------

const KIND_LABEL = {
  'worker-route': 'Worker HTTP routes',
  'server-route': 'Server HTTP routes',
  cli: 'CLI commands',
  hook: 'Hook events',
  mcp: 'MCP tools',
  installer: 'Installers / integrations',
  setting: 'User settings',
};

function pct(a, b) {
  return b ? ((100 * a) / b).toFixed(1) : '0.0';
}

function run({ root, allowlist, baseAllowlist, summary }) {
  const lines = [];
  const say = (s = '') => lines.push(s);
  let code = 0;

  const { features, unreadable } = enumerate(root);
  const corpus = testCorpus(root);
  for (const f of features) f.tested = isNamed(f, corpus);

  const byKind = {};
  for (const f of features) (byKind[f.kind] ||= []).push(f);
  const tested = features.filter((f) => f.tested).length;

  say('### Feature map (AMEM-81)');
  say();
  say(`**${features.length} features, ${tested} named by a test (${pct(tested, features.length)}%).**`);
  say();
  say('| kind | features | named by a test | % |');
  say('|---|---:|---:|---:|');
  for (const kind of Object.keys(KIND_LABEL)) {
    const list = byKind[kind] || [];
    const t = list.filter((f) => f.tested).length;
    say(`| ${KIND_LABEL[kind]} | ${list.length} | ${t} | ${pct(t, list.length)}% |`);
  }
  say();

  const problems = [];
  for (const kind of Object.keys(KIND_LABEL)) {
    if (!(byKind[kind] || []).length) problems.push(`found no ${KIND_LABEL[kind]} at all. The reader for them is broken (a file moved or its shape changed), so nothing about them is being checked.`);
  }
  if (unreadable.length) {
    problems.push(`${unreadable.length} route registration(s) do not start with a string literal, so the map cannot name them: ${unreadable.join(', ')}. Register the route with a literal path.`);
  }

  const allowed = new Set(allowlist);
  const ids = new Map(features.map((f) => [f.id, f]));
  const fresh = features.filter((f) => !f.tested && !allowed.has(f.id));
  for (const f of fresh) problems.push(`NEW FEATURE WITH NO TEST: ${f.id} (${f.file}:${f.line}). Add a test that exercises it.`);
  for (const id of allowlist) {
    const f = ids.get(id);
    if (!f) problems.push(`ALLOWLIST ENTRY FOR A FEATURE THAT NO LONGER EXISTS: ${id}. Remove it from ${ALLOWLIST}.`);
    else if (f.tested) problems.push(`ALLOWLIST ENTRY IS NOW TESTED: ${id}. Remove it from ${ALLOWLIST} (the list only shrinks).`);
  }
  if (baseAllowlist) {
    const base = new Set(baseAllowlist);
    for (const id of allowlist) if (!base.has(id)) problems.push(`ALLOWLIST GREW: ${id} is not in the base branch's list. The allowlist may only shrink; write a test instead.`);
  }

  say(`Allowlist: ${allowlist.length} untested features carried from before the gate.`);
  say();
  say('<details><summary>Every feature</summary>');
  say();
  say('| feature | where | named by a test |');
  say('|---|---|---|');
  for (const f of [...features].sort((a, b) => a.id.localeCompare(b.id))) {
    say(`| \`${f.id}\` | ${f.file}:${f.line} | ${f.tested ? 'yes' : 'no'} |`);
  }
  say();
  say('</details>');
  say();

  if (problems.length) {
    code = 1;
    say('**FAIL: the feature map gate found problems.**');
    say();
    for (const p of problems) say(`- ${p}`);
  } else {
    say('**PASS: every feature is named by a test or carried on the allowlist.**');
  }

  const text = lines.join('\n') + '\n';
  if (summary) fs.appendFileSync(summary, text);
  return { code, text, features };
}

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// --- self-test -------------------------------------------------------------

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem81-featuremap-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), text);
  };
  put('src/services/worker/http/routes/A.ts', "app.get('/api/a', h);\napp.post(\n  '/api/b/:id', h);\n");
  put('src/server/routes/B.ts', "app.get('/v1/c', h);\napp.all('/api/auth/*splat', h);\n");
  put('src/npx-cli/index.ts', "switch (command) {\n  case 'install': {\n  }\n  case 'update':\n  case 'upgrade': {\n  }\n}\n");
  put('src/cli/handlers/index.ts', "import { ctx } from './context.js';\nconst handlers: Record<E, H> = {\n  'context': ctx\n};\n");
  put('src/servers/mcp-server.ts', "const tools = [{\n  name: 'mem_search',\n  description: 'x' }];\nnew Server({ name: 'memindex', version });\n");
  put('src/services/integrations/FooInstaller.ts', 'export class FooInstaller {}\n');
  put('src/shared/SettingsDefaultsManager.ts', 'export interface SettingsDefaults {\n  MEMINDEX_A: string;\n  MEMINDEX_B: string;\n}\n');
  // Tests name everything except: GET /v1/c, cli update, setting MEMINDEX_B.
  put('tests/all.test.ts', [
    "fetch(`${base}/api/a`); fetch(`${base}/api/b/${id}`); fetch('/api/auth/sign-in');",
    "import '../src/npx-cli/index'; run(['install']);",
    "import { ctx } from '../src/cli/handlers/context.js';",
    "// mcp: call('mem_search')",
    "import { FooInstaller } from '../src/services/integrations/FooInstaller';",
    'process.env.MEMINDEX_A = "1"; fetch("/api/exports");',
  ].join('\n'));

  const untested = ['server-route GET /v1/c', 'cli update', 'setting MEMINDEX_B'];
  let cases = 0;
  const fails = [];
  const expect = (label, want, got, mustSay = [], mustNotSay = []) => {
    cases++;
    if (got.code !== want) fails.push(`${label}: wanted exit ${want}, got ${got.code}\n${got.text}`);
    for (const s of mustSay) if (!got.text.includes(s)) fails.push(`${label}: output should say "${s}"`);
    for (const s of mustNotSay) if (got.text.includes(s)) fails.push(`${label}: output must not say "${s}"`);
  };

  // 1. Enumeration: every kind found, the multi-line route included, the
  //    server-info name excluded, aliases folded into one command.
  const { features, unreadable } = enumerate(tmp);
  cases++;
  const ids = features.map((f) => f.id).sort();
  const want = ['cli install', 'cli update', 'hook context', 'installer FooInstaller', 'mcp worker mem_search', 'server-route ALL /api/auth/*splat', 'server-route GET /v1/c', 'setting MEMINDEX_A', 'setting MEMINDEX_B', 'worker-route GET /api/a', 'worker-route POST /api/b/:id'];
  if (JSON.stringify(ids) !== JSON.stringify(want) || unreadable.length) fails.push(`enumeration: got ${JSON.stringify(ids)} unreadable=${unreadable}`);

  // 2. Clean: the untested three are on the allowlist.
  expect('allowlisted untested features pass', 0, run({ root: tmp, allowlist: untested }), ['PASS', '11 features, 8 named by a test (72.7%)']);

  // 3. A NEW untested feature fails, by name.
  expect('a new untested feature fails', 1, run({ root: tmp, allowlist: untested.slice(1) }), ['NEW FEATURE WITH NO TEST: server-route GET /v1/c']);

  // 4. A tested feature left on the allowlist fails (the list only shrinks).
  expect('a stale allowlist entry fails', 1, run({ root: tmp, allowlist: [...untested, 'setting MEMINDEX_A'] }), ['ALLOWLIST ENTRY IS NOW TESTED: setting MEMINDEX_A']);

  // 5. An entry for a feature that is gone fails.
  expect('an entry for a deleted feature fails', 1, run({ root: tmp, allowlist: [...untested, 'cli gone'] }), ['NO LONGER EXISTS: cli gone']);

  // 6. Growing the allowlist against the base branch fails.
  expect('a grown allowlist fails', 1, run({ root: tmp, allowlist: untested, baseAllowlist: untested.slice(1) }), ['ALLOWLIST GREW: server-route GET /v1/c']);

  // 7. A route registered without a literal path is reported, never skipped.
  put('src/server/routes/C.ts', 'app.get(PATH, h);\n');
  expect('an unreadable route registration fails', 1, run({ root: tmp, allowlist: untested }), ['do not start with a string literal', 'src/server/routes/C.ts:1']);
  fs.unlinkSync(path.join(tmp, 'src/server/routes/C.ts'));

  // 8. A reader that finds nothing is a broken reader, not an empty product.
  fs.writeFileSync(path.join(tmp, 'src/services/integrations/FooInstaller.ts'), '');
  fs.renameSync(path.join(tmp, 'src/services/integrations/FooInstaller.ts'), path.join(tmp, 'src/services/integrations/Foo.ts'));
  expect('a kind with zero features fails', 1, run({ root: tmp, allowlist: untested.filter((x) => !x.startsWith('installer')) }), ['found no Installers / integrations at all']);

  // 9. The real tree enumerates and every kind is non-empty.
  cases++;
  const real = enumerate(path.join(__dirname, '..'));
  const kinds = new Set(real.features.map((f) => f.kind));
  if (Object.keys(KIND_LABEL).some((k) => !kinds.has(k))) fails.push(`real tree: missing kinds; found ${[...kinds].join(', ')}`);

  const expected = 9;
  if (cases !== expected) fails.push(`${cases} cases ran, expected ${expected}`);
  removeTree(tmp, os.tmpdir());
  if (fails.length) {
    for (const f of fails) console.error(`feature-map self-test: ${f}`);
    return 1;
  }
  console.log(`feature-map: self-test passed (${cases} cases)`);
  return 0;
}

// --- main ------------------------------------------------------------------

function main(argv) {
  if (argv.includes('--self-test')) return selfTest();
  const root = path.join(__dirname, '..');
  if (argv.includes('--list-untested')) {
    const { features } = enumerate(root);
    const corpus = testCorpus(root);
    const ids = features.filter((f) => !isNamed(f, corpus)).map((f) => f.id).sort();
    process.stdout.write(JSON.stringify(ids, null, 2) + '\n');
    return 0;
  }
  const at = argv.indexOf('--base-allowlist');
  const baseAllowlist = at >= 0 ? loadJson(argv[at + 1]) : null;
  const result = run({ root, allowlist: loadJson(path.join(root, ALLOWLIST)), baseAllowlist, summary: process.env.GITHUB_STEP_SUMMARY || null });
  process.stdout.write(result.text);
  return result.code;
}

process.exitCode = main(process.argv.slice(2));
