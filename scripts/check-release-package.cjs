#!/usr/bin/env node
// Release gate for the public npm package (AMEM-51).
//
// The source repository is private; what strangers get is the `npm pack`
// tarball. This reads that exact tarball (not the source tree, because `files`
// and .npmignore decide what ships) and fails when it carries:
//   - a file that must never ship (env files, keys, maintainer notes),
//   - something shaped like a credential,
//   - a path or host from the maintainer's own machines and network,
//   - the old product names, except the legacy identifiers and license
//     attributions listed below with the reason each one stays.
//
// Usage:
//   node scripts/check-release-package.cjs <memindex-x.y.z.tgz>
//   node scripts/check-release-package.cjs --self-test
//
// --self-test packs small fixtures that each break one rule and proves the gate
// fails on every one of them and passes a clean one. A gate that has never been
// seen to fail cannot be told apart from one that cannot fail.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { removeTree } = require('./safe-remove.cjs');

const FORBIDDEN_FILES = [
  [/(^|\/)\.env(\.[^/]*)?$/, 'environment file'],
  [/\.(pem|key|p12|pfx)$/i, 'key or certificate file'],
  [/(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/, 'SSH key'],
  [/(^|\/)\.npmrc$/, 'npm config (may hold a token)'],
  [/(^|\/)\.git(\/|$)/, 'git metadata'],
  [/(^|\/)\.claude\//, 'maintainer agent settings'],
  [/(^|\/)private\//, 'private directory'],
  [/^CLAUDE\.md$/, 'maintainer instructions'],
  [/\.log$/, 'log file'],
];

const SECRETS = [
  [/AKIA[0-9A-Z]{16}/, 'AWS access key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/, 'GitHub fine-grained token'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'npm token'],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, 'Anthropic API key'],
  [/\bsk-(proj-)?[A-Za-z0-9_-]{40,}/, 'OpenAI-style API key'],
  [/\bsk_live_[A-Za-z0-9]{20,}/, 'Stripe live key'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google API key'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key block'],
];

// The maintainer's own machines, accounts and network. Generic placeholders
// such as /Users/u in test fixtures are fine and are not listed.
const PRIVATE_PATHS = [
  [/\/Users\/(theclaw|michael|micha)\b/i, 'maintainer home directory'],
  [/\/Volumes\/Workspace\b/, 'maintainer workspace'],
  [/\bmjashley\b/i, 'maintainer account or domain'],
  [/\b192\.168\.1\.\d{1,3}\b/, 'maintainer LAN address'],
  [/\b100\.70\.213\.111\b/, 'maintainer tailnet address'],
  [/\.config\/(keen|forgejo|cloudflare)\b/, 'maintainer credential store'],
];

const OLD_NAMES = /thedotmack|claude[-_]?mem(?!ory)|\bcmem\b/gi;

// Legal attribution. Apache-2.0 section 4(d) requires a redistribution to carry
// the upstream NOTICE text, so these files keep the original name on purpose.
const ATTRIBUTION_FILES = [
  /^NOTICE$/,
  /^LICENSE$/,
  /(^|\/)NOTICE$/,
  /(^|\/)(THIRD-PARTY-)?LICENSE(\.txt)?$/,
  /^dist\/pi-extension\/CLAUDE-MEM-(LICENSE|NOTICE)\.txt$/,
];

const CODE_FILE = /\.(c?js|mjs|json|py|ts|sh)$/;

// A license banner inside a bundle (`/*! ... Apache-2.0 ... */`) is the same
// attribution, carried in the code file it covers.
const ATTRIBUTION_LINE = /Apache-2\.0/;

// Old-name identifiers that stay because changing them would break installs
// that already exist. Each match is widened to its surrounding identifier and
// must equal one of these exactly.
const LEGACY_IDENTIFIERS = [
  // Old environment and settings keys keep working; MEMINDEX_* wins.
  { token: /^\$?(?:[A-Za-z_$][\w$]*\.)*CLAUDE_MEM(?:_[A-Z0-9_]*)?(?::-)?$/, code: true },
  // Data directory and database of earlier installs, read by migration and
  // `memindex import` (AMEM-69).
  { token: /^\.claude-mem$/, code: true },
  { token: /^claude-mem\.db$/, code: true },
  // Context tag written by earlier versions, stripped from transcripts.
  { token: /^claude-mem-context$/, code: true },
  // On-disk per-project rules folder that existing users already have.
  { token: /^\.cmem-projects\/?$/, code: false },
  // Retired hosted service: recognised so it can be switched off, never called.
  { token: /^cmem\.ai$/, code: true },
  { token: /^cmem-observer$/, code: true },
  // Hash domain separators: changing them changes every stored document id.
  { token: /^cmem:mem-search:v2$/, code: true },
  { token: /^cmem-doc-id-v1$/, code: true },
  // Old MCP server name still recognised as a memory tool.
  { token: /^cmem$/, code: true },
  // Internal marker printed by the Windows credential shim and parsed back.
  { token: /^__CLAUDEMEM_CRED_SHIM_ERROR__$/, code: true },
  // File names of the attribution files above.
  { token: /^CLAUDE-MEM-(LICENSE|NOTICE)\.txt\.?$/, code: true },
];

const TOKEN_CHAR = /[A-Za-z0-9_.:/@$-]/;

function surroundingToken(text, start, end) {
  let a = start;
  let b = end;
  while (a > 0 && TOKEN_CHAR.test(text[a - 1])) a -= 1;
  while (b < text.length && TOKEN_CHAR.test(text[b])) b += 1;
  return text.slice(a, b);
}

function isLegacy(file, token) {
  const isCode = CODE_FILE.test(file);
  return LEGACY_IDENTIFIERS.some(({ token: pattern, code }) => (!code || isCode) && pattern.test(token));
}

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

function isText(buffer) {
  return !buffer.subarray(0, 8000).includes(0);
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function checkTarball(tarball) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'memindex-release-gate-'));
  try {
    const untar = spawnSync('tar', ['-xzf', tarball, '-C', work], { encoding: 'utf-8' });
    if (untar.status !== 0) return [`could not unpack ${tarball}: ${untar.stderr}`];
    const root = path.join(work, 'package');
    if (!fs.existsSync(root)) return [`${tarball} has no package/ directory`];

    const problems = [];
    const oldNameCounts = new Map();
    for (const file of walk(root)) {
      for (const [pattern, what] of FORBIDDEN_FILES) {
        if (pattern.test(file)) problems.push(`${file}: ${what} must not ship`);
      }
      const buffer = fs.readFileSync(path.join(root, file));
      if (!isText(buffer)) continue;
      const text = buffer.toString('utf-8');

      for (const [pattern, what] of [...SECRETS, ...PRIVATE_PATHS]) {
        const match = pattern.exec(text);
        if (match) problems.push(`${file}:${lineOf(text, match.index)}: ${what} (${match[0].slice(0, 12)}...)`);
      }

      if (ATTRIBUTION_FILES.some((pattern) => pattern.test(file))) continue;
      for (const match of text.matchAll(OLD_NAMES)) {
        const token = surroundingToken(text, match.index, match.index + match[0].length);
        const lineStart = text.lastIndexOf('\n', match.index) + 1;
        const lineEnd = text.indexOf('\n', match.index);
        const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
        if (isLegacy(file, token) || (CODE_FILE.test(file) && ATTRIBUTION_LINE.test(line) && /license/i.test(line))) {
          oldNameCounts.set(token, (oldNameCounts.get(token) ?? 0) + 1);
          continue;
        }
        problems.push(`${file}:${lineOf(text, match.index)}: old product name in "${token.slice(0, 80)}"`);
      }
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
    if (manifest.name !== 'memindex') problems.push(`package.json name is ${manifest.name}, expected memindex`);
    if (manifest.private) problems.push('package.json is marked private and cannot be published');
    for (const script of ['preinstall', 'install', 'postinstall']) {
      if (manifest.scripts?.[script]) problems.push(`package.json runs a ${script} script on the user's machine`);
    }

    const legacy = [...oldNameCounts.entries()].map(([token, count]) => `${token} x${count}`).join(', ');
    if (legacy) console.log(`Legacy identifiers kept for existing installs: ${legacy}`);
    return problems;
  } finally {
    removeTree(work, os.tmpdir());
  }
}

function packFixture(dir, files) {
  const pkg = path.join(dir, 'package');
  for (const [name, content] of Object.entries({ 'package.json': JSON.stringify({ name: 'memindex', version: '0.0.0' }), ...files })) {
    fs.mkdirSync(path.dirname(path.join(pkg, name)), { recursive: true });
    fs.writeFileSync(path.join(pkg, name), content);
  }
  const tarball = path.join(dir, 'fixture.tgz');
  const packed = spawnSync('tar', ['-czf', tarball, '-C', dir, 'package']);
  if (packed.status !== 0) throw new Error('could not pack fixture');
  return tarball;
}

function selfTest() {
  // Assembled at run time so this file does not trip a secret scanner itself.
  const fakeGithubToken = ['ghp', '_', 'A'.repeat(36)].join('');
  const cases = [
    { name: 'clean package', files: { 'README.md': 'MemIndex keeps memory.\n', 'NOTICE': 'Claude-Mem attribution\n', 'plugin/x.js': 'process.env.CLAUDE_MEM_DATA_DIR;\n' }, fails: false },
    { name: 'author handle in a skill', files: { 'plugin/skills/x/patterns.py': 'hello@thedotmack\n' }, fails: true },
    { name: 'old name in user-facing text', files: { 'README.md': 'Formerly claude-mem.\n' }, fails: true },
    { name: 'legacy identifier in prose', files: { 'README.md': 'Set CLAUDE_MEM_DATA_DIR.\n' }, fails: true },
    { name: 'credential', files: { 'plugin/config.js': `const t = "${fakeGithubToken}";\n` }, fails: true },
    { name: 'maintainer path', files: { 'dist/x.js': '"/Volumes/Workspace/repos/agent-mem"\n' }, fails: true },
    { name: 'env file', files: { 'plugin/.env': 'X=1\n' }, fails: true },
    { name: 'install script', files: { 'package.json': JSON.stringify({ name: 'memindex', version: '0.0.0', scripts: { postinstall: 'node x.js' } }) }, fails: true },
  ];
  let failed = 0;
  for (const testCase of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memindex-release-gate-fixture-'));
    try {
      const problems = checkTarball(packFixture(dir, testCase.files));
      const ok = testCase.fails ? problems.length > 0 : problems.length === 0;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${testCase.name}: ${problems.length ? problems.join('; ') : 'passes'}`);
      if (!ok) failed += 1;
    } finally {
      removeTree(dir, os.tmpdir());
    }
  }
  if (failed) {
    console.error(`Release gate self-test: ${failed} case(s) did not behave.`);
    process.exit(1);
  }
  console.log('Release gate self-test: every rule fired on its fixture and the clean package passed.');
}

function main() {
  const arg = process.argv[2];
  if (arg === '--self-test') return selfTest();
  if (!arg || !fs.existsSync(arg)) {
    console.error('Usage: node scripts/check-release-package.cjs <tarball> | --self-test');
    process.exit(2);
  }
  const problems = checkTarball(arg);
  if (problems.length) {
    console.error(`Release gate FAILED for ${path.basename(arg)}:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(`Release gate passed for ${path.basename(arg)}.`);
}

main();
