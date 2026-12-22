#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const {
  OLD_NAMES,
  TICKET_KEYS,
  ATTRIBUTION_FILES,
  ATTRIBUTION_LINE,
  CODE_FILE,
  SOURCE_PATHS,
  surroundingToken,
  WIRE_TOKENS,
} = require('./old-name-allowlist.cjs');

const ROOT = path.join(__dirname, '..');
const BUNDLE_FILE = /^plugin\/scripts\/.*\.cjs$/;

function isText(buffer) {
  return !buffer.subarray(0, 8192).includes(0);
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function skippedPath(file) {
  return ATTRIBUTION_FILES.some((pattern) => pattern.test(file)) || SOURCE_PATHS.some(({ path: pattern }) => pattern.test(file));
}

// Letters drawn from slashes and bars, or from block characters. No search can read them, so a name
// can hide there. One such line is chance (a table edge, a spinner); two in a row is a drawing.
const DRAWN_LINE = /[_|/\\]{2}[ _|/\\()`'.]{10,}[_|/\\]{2}/;
const BLOCK_CHARS = /[\u2580-\u259f\u2800-\u28ff]/g;
const DRAWING_CHARS = /[ _|/\\()`'.\u2580-\u259f\u2800-\u28ff]/g;
const ROW_BREAK = /\n|",\s*"|',\s*'|`,\s*`/;

// A long line counts only when it is nearly all drawing, or minified code would look like one.
function isDrawn(line) {
  if (!DRAWN_LINE.test(line) && (line.match(BLOCK_CHARS) ?? []).length <= 8) return false;
  return line.length < 400 || (line.match(DRAWING_CHARS) ?? []).length > line.length * 0.8;
}

function findDrawing(text) {
  let previous = false;
  let offset = 0;
  for (const line of text.split(ROW_BREAK)) {
    const drawn = isDrawn(line);
    if (drawn && previous) return Math.max(0, text.indexOf(line, offset));
    previous = drawn;
    offset += line.length;
  }
  return -1;
}

// Long runs anywhere, and short ones when they are a whole quoted string.
const PACKED = /[A-Za-z0-9+/]{200,}={0,2}|(?<=["'`])[A-Za-z0-9+/]{12,}={0,2}(?=["'`])/g;
const MAX_UNPACKED = 16 * 1024 * 1024;

function unpack(encoded) {
  const raw = Buffer.from(encoded, 'base64');
  for (const inflate of [zlib.inflateRawSync, zlib.inflateSync, zlib.gunzipSync, zlib.brotliDecompressSync]) {
    try {
      const text = inflate(raw, { maxOutputLength: MAX_UNPACKED }).toString('utf8');
      if (text.length > 64 && !/[\ufffd\0]/.test(text)) return { packed: true, text };
    } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') return { packed: true, text: '' };
      // Otherwise it is not packed this way.
    }
  }
  return { packed: false, text: raw.toString('utf8') };
}

function findHidden(file, text) {
  const hits = [];
  const drawing = findDrawing(text);
  if (drawing !== -1) hits.push({ path: file.path, line: lineOf(text, drawing), hidden: 'a drawing, which no search can read. Write it as plain words' });
  for (const match of text.matchAll(PACKED)) {
    const { packed, text: inside } = unpack(match[0]);
    if (packed) hits.push({ path: file.path, line: lineOf(text, match.index), hidden: 'compressed text, which no search can read. Store it as plain text' });
    else if (inside.search(OLD_NAMES) !== -1) hits.push({ path: file.path, line: lineOf(text, match.index), hidden: 'an old name inside encoded text' });
  }
  return hits;
}

function findHits(files) {
  const hits = [];
  for (const file of files) {
    if (!isText(file.buffer)) continue;
    const text = file.buffer.toString('utf8');
    const exempt = skippedPath(file.path);
    if (!exempt) hits.push(...findHidden(file, text));
    for (const match of exempt ? [] : text.matchAll(OLD_NAMES)) {
      const token = surroundingToken(text, match.index, match.index + match[0].length);
      if (WIRE_TOKENS.has(token)) continue;
      const lineStart = text.lastIndexOf('\n', match.index) + 1;
      const lineEnd = text.indexOf('\n', match.index);
      const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
      if (CODE_FILE.test(file.path) && ATTRIBUTION_LINE.test(line) && /license/i.test(line)) continue;
      hits.push({ path: file.path, line: lineOf(text, match.index), token });
    }
    for (const match of text.matchAll(TICKET_KEYS)) {
      // The minifier names variables like NH, so `end:xx-1` is arithmetic, not a ticket. In a built
      // bundle a real key sits inside text, right after a quote or a space.
      if (BUNDLE_FILE.test(file.path) && !/["'`\s]/.test(text[match.index - 1] ?? '')) continue;
      hits.push({ path: file.path, line: lineOf(text, match.index), token: match[0], ticket: true });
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
    .filter((rel) => {
      const full = path.join(ROOT, rel);
      return fs.existsSync(full) && fs.statSync(full).isFile();
    })
    .map((rel) => ({ path: rel, buffer: fs.readFileSync(path.join(ROOT, rel)) }));
}

function report(hits) {
  for (const h of hits) console.error(h.hidden ? `${h.path}:${h.line}: ${h.hidden}` : `${h.path}:${h.line}: ${h.ticket ? 'ticket key' : 'old name in'} "${h.token.slice(0, 100)}"`);
}

function selfTest() {
  const file = (p, text) => ({ path: p, buffer: Buffer.from(text) });
  const allowed = [
    file('README.md', 'MemIndex keeps memory for your coding agent.\n'),
    file('NOTICE', 'This product includes claude-mem by its original author.\n'),
    file('integrations/dsh/LICENSE', 'Copyright Bleed00\n'),
    file('config/service.toml', 'TOKEN_VERIFY_URL = ""\n'),
    file('docs/crypto.md', 'Hashes use SHA-256 and text is UTF-8 per ISO-8601.\n'),
    file('plugin/ui/font.woff2', '\0\0claude-mem\0'),
    file('plugin/scripts/worker-service.cjs', 'createReadStream(p,{start:0,end:N' + 'H-1})'),
  ];
  const planted = [
    ['config/service.toml', 'TOKEN_VERIFY_URL = "https://cmem.ai/api/pro/sync/verify"'],
    ['config/worker.jsonc', '"INTERNAL_PROJECTOR_URL": "https://cmem.ai/api/internal/sync/project"'],
    ['docs/api.md', 'claude mcp add claude-mem -- node server.js'],
    ['docs/api.md', 'Set CLAUDE_MEM_AUTH_MODE=api-key.'],
    ['src/auth/example.ts', "error: 'Sign in at cmem.ai to continue'"],
    ['src/health/example.ts', "title: 'cmem.ai control plane down'"],
    ['docs/maintenance.md', 'See https://github.com/thedotmack/claude-mem/pull/1.'],
    ['src/cli/banner.ts', "console.log('Welcome to cmem');"],
    ['src/shared/hosting.ts', "const HOST = 'cmem.ai';"],
    ['README.md', 'Point the service at https://sync.cmem.ai/v2'],
    ['plugin/skills/x/SKILL.md', 'Install claude-mem first.'],
    ['src/shared/projects.ts', "return 'cmem_work_' + slug;"],
    ['src/shared/paths.ts', "const legacy = join(home, '.claude-mem');"],
    ['tests/import.test.ts', "writeFileSync(join(home, 'claude-mem.db'), '');"],
    ['src/shared/shim.ts', "const MARK = '__CLAUDEMEM_CRED_SHIM_ERROR__';"],
    ['docs/credits.md', 'Written by Alex Newman.'],
    ['docs/credits.md', 'Thanks to alexnewman for the original.'],
    ['integrations/dsh/lib/index.js', 'Derived from Bleed00/dsh-claude-mem'],
    ['src/services/import/source-location.ts', "export const DB = 'claude-mem.db'; join(homedir(), '.claude-mem');"],
    ['plugin/scripts/worker-service.cjs', 'const DB="claude-mem.db",DIR=".claude-mem";'],
    ['src/shared/example.ts', 'const retries = 3; // see AMEM-' + '12'],
    ['plugin/scripts/worker-service.cjs', 'throw new Error("see AMEM-' + '12")'],
    ['NOTICE', 'Upstream notes, see EOS-' + '3'],
    ['.github/workflows/ci.yml', '      - name: EOS-' + '7 regression guard'],
  ];
  const words = 'plain words that say nothing about any name at all, repeated for length. '.repeat(12);
  // Random bytes do not compress, so the encoded text stays long enough to be looked at.
  const noise = require('crypto').randomBytes(400).toString('hex');
  allowed.push(
    file('docs/table.md', '| a | b |\n|---|---|\n| c | d |\n'),
    file('src/spin.ts', 'const frames = ["\u280b", "\u2819", "\u2839", "\u2838", "\u283c", "\u2834", "\u2826", "\u2827", "\u2807", "\u280f"];\n'),
    file('src/key.ts', `const KEY = "${Buffer.from(words).toString('base64')}";\n`),
  );
  planted.push(
    // The welcome screen that shipped with the old project's name drawn on it.
    ['src/npx-cli/banner.ts', [
      '  "  ___| | __ _ _   _  __| | ___       _ __ ___   ___ _ __ ___  ",',
      '  " / __| |/ _` | | | |/ _` |/ _ \\\\_____| \'_ ` _ \\\\ / _ \\\\ \'_ ` _ \\\\ ",',
      '  "| (__| | (_| | |_| | (_| |  __/_____| | | | | |  __/ | | | | |",',
    ].join('\n')],
    ['dist/index.js', 'var W=["  ___| | __ _ _   _  __| | ___  ","| (__| | (_| | |_| | (_| |  __/__| | |"];'],
    ['src/logo.js', "var W=['  ___| | __ _ _   _  __| | ___  ','| (__| | (_| | |_| | (_| |  __/__| | |'];"],
    ['docs/wide.txt', `${'___| | __ _ _   _  __| | '.repeat(20)}\n${'| (__| | (_| | |_| | (_| |'.repeat(20)}\n`],
    ['src/note.ts', `const NOTE = "${Buffer.from('claude-mem').toString('base64')}";`],
    ['src/note.ts', `const NOTE = '${zlib.deflateRawSync('claude-mem '.repeat(100)).toString('base64')}';`],
    ['src/note.ts', `const NOTE = '${zlib.gzipSync('claude-mem '.repeat(100)).toString('base64')}';`],
    ['src/bomb.ts', `const B = "${zlib.gzipSync(Buffer.alloc(17 * 1024 * 1024)).toString('base64')}";`],
    ['docs/logo.txt', '\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\n\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\n'],
    ['src/frames.ts', `export const DATA = "${zlib.deflateRawSync(noise).toString('base64')}";`],
    ['src/frames.ts', `export const DATA = "${zlib.gzipSync(noise).toString('base64')}";`],
    ['src/note.ts', `const NOTE = "${Buffer.from(words + 'claude-mem').toString('base64')}";`],
  );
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
  console.log(`self-test: ${planted.length} planted old names and hidden texts caught, ${allowed.length} allowed fixtures pass`);
}

function main() {
  if (process.argv[2] === '--self-test') return selfTest();
  const files = repoFiles();
  const hits = findHits(files);
  if (hits.length) {
    report(hits);
    console.error(`\n${hits.length} old name(s) or ticket key(s) found. Name MemIndex instead of the old project, keep ticket numbers out of the repository, and never draw or pack text.`);
    process.exit(1);
  }
  console.log(`old names: ${files.length} files clean outside the allowlist`);
}

main();
