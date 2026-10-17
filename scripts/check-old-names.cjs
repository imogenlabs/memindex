#!/usr/bin/env node
// Old-name gate for the source tree.
//
// Fails when a file in the repository names the old product (claude-mem, cmem,
// the old author's GitHub handle, the retired cmem.ai service) anywhere the one
// allowlist, scripts/old-name-allowlist.cjs, does not give a reason for. New
// text names MemIndex; an old name that has to stay goes into that file with
// its reason.
//
// Usage:
//   node scripts/check-old-names.cjs
//   node scripts/check-old-names.cjs --self-test
//
// --self-test runs in-memory fixtures that each plant one old name and proves
// the gate fails on every one and passes the allowed ones. A gate that has
// never been seen to fail cannot be told apart from one that cannot fail.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const {
  OLD_NAMES,
  ATTRIBUTION_FILES,
  ATTRIBUTION_LINE,
  CODE_FILE,
  LEGACY_IDENTIFIERS,
  SOURCE_PATHS,
  SOURCE_TOKENS,
  surroundingToken,
  isLegacy,
} = require('./old-name-allowlist.cjs');

const ROOT = path.join(__dirname, '..');

function isText(buffer) {
  return !buffer.subarray(0, 8192).includes(0);
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function skippedPath(file) {
  return ATTRIBUTION_FILES.some((pattern) => pattern.test(file)) || SOURCE_PATHS.some(({ path: pattern }) => pattern.test(file));
}

function allowedToken(file, token) {
  const legacy = LEGACY_IDENTIFIERS.some(({ token: pattern, sourceFiles }) => pattern.test(token) && (!sourceFiles || sourceFiles.test(file)));
  if (legacy && isLegacy(file, token)) return true;
  return SOURCE_TOKENS.some(({ token: pattern, files }) => pattern.test(token) && (!files || files.test(file)));
}

/** files: [{ path, buffer }] → [{ path, line, token }] */
function findHits(files) {
  const hits = [];
  for (const file of files) {
    if (skippedPath(file.path) || !isText(file.buffer)) continue;
    const text = file.buffer.toString('utf8');
    for (const match of text.matchAll(OLD_NAMES)) {
      const token = surroundingToken(text, match.index, match.index + match[0].length);
      if (allowedToken(file.path, token)) continue;
      const lineStart = text.lastIndexOf('\n', match.index) + 1;
      const lineEnd = text.indexOf('\n', match.index);
      const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
      if (CODE_FILE.test(file.path) && ATTRIBUTION_LINE.test(line) && /license/i.test(line)) continue;
      hits.push({ path: file.path, line: lineOf(text, match.index), token });
    }
  }
  return hits;
}

function repoFiles() {
  const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'buffer',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr.toString()}`);
  return result.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .filter((rel) => !skippedPath(rel))
    .filter((rel) => {
      const full = path.join(ROOT, rel);
      return fs.existsSync(full) && fs.statSync(full).isFile();
    })
    .map((rel) => ({ path: rel, buffer: fs.readFileSync(path.join(ROOT, rel)) }));
}

function report(hits) {
  for (const h of hits) console.error(`${h.path}:${h.line}: old name in "${h.token.slice(0, 100)}"`);
}

function selfTest() {
  const file = (p, text) => ({ path: p, buffer: Buffer.from(text) });
  const allowed = [
    file('README.md', 'MemIndex keeps memory for your coding agent.\n'),
    file('src/shared/paths.ts', "const legacy = process.env.CLAUDE_MEM_DATA_DIR ?? join(home, '.claude-mem');\n"),
    file('src/shared/retired-hosted-memory.ts', "if (host === 'cmem.ai') return 'retired';\n"),
    file('NOTICE', 'This product includes claude-mem by its original author.\n'),
    file('CHANGELOG.md', '## 12.0.0 - claude-mem release\n'),
    file('tests/import.test.ts', "writeFileSync(join(home, '.claude-mem', 'claude-mem.db'), '');\n"),
    file('services/sync-api/fly.toml', 'TOKEN_VERIFY_URL = ""\n'),
    file('plugin/ui/font.woff2', '\0\0claude-mem\0'),
  ];
  const planted = [
    ['services/sync-api/fly.toml', 'TOKEN_VERIFY_URL = "https://cmem.ai/api/pro/sync/verify"'],
    ['workers/sync-hub/wrangler.jsonc', '"INTERNAL_PROJECTOR_URL": "https://cmem.ai/api/internal/sync/project"'],
    ['docs/api.md', 'claude mcp add claude-mem -- node server.js'],
    ['docs/api.md', 'Set CLAUDE_MEM_AUTH_MODE=api-key.'],
    ['services/sync-api/src/auth.ts', "error: 'Sign in at cmem.ai to continue'"],
    ['workers/sync-hub/src/probe.ts', "title: 'cmem.ai control plane down'"],
    ['workers/sync-hub/PLAN.md', 'See https://github.com/thedotmack/claude-mem/pull/1.'],
    ['src/cli/banner.ts', "console.log('Welcome to cmem');"],
    ['src/shared/hosting.ts', "const HOST = 'cmem.ai';"],
    ['README.md', 'Point the hub at https://sync.cmem.ai/v2'],
    ['plugin/skills/x/SKILL.md', 'Install claude-mem first.'],
  ];
  let failures = 0;
  const allowedHits = findHits(allowed);
  if (allowedHits.length) {
    console.error('self-test: allowed fixtures were flagged:');
    report(allowedHits);
    failures++;
  }
  for (const [p, text] of planted) {
    if (findHits([...allowed, file(p, text)]).length === 0) {
      console.error(`self-test: planted ${JSON.stringify(text)} in ${p} was not caught`);
      failures++;
    }
  }
  if (failures) process.exit(1);
  console.log(`self-test: ${planted.length} planted old names caught, ${allowed.length} allowed fixtures pass`);
}

function main() {
  if (process.argv[2] === '--self-test') return selfTest();
  const files = repoFiles();
  const hits = findHits(files);
  if (hits.length) {
    report(hits);
    console.error(`\n${hits.length} old name(s) outside scripts/old-name-allowlist.cjs. Name MemIndex instead, or add the identifier there with the reason it has to stay.`);
    process.exit(1);
  }
  console.log(`old names: ${files.length} files clean outside the allowlist`);
}

main();
