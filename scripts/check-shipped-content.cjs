#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const EXTRA_SHIPPED = ['plugin', 'integrations/cowork', 'integrations/cursor', 'integrations/grok-bot', 'integrations/openclaw'];

const FORBIDDEN = [
  [/Bleed00|dsh-claude-mem/i, "the retired DeepSeek add-on attribution outside retained legal files"],
  [/\balex(?![a-z])/i, "the old project's author's name"],
  [/alexnewman/i, "the old project's author's account"],
  [/frustration[ -]arc/i, "the old author's personal study of his own messages"],
  [/\bBarb\b|\baj@|aicollective\.com/i, "the old author's private contacts"],
  [/\b(?:Orifice|LFG)\b/, "the old project's agent names"],
  [/521e962d-2ec3-4488-bfbc-54d5209ce118|95601360-61f7-4fd9-bb3a-2c976b2b85c0/i, "the old project's agent ids"],
  [/~\/agent-data\b|\/workspace\/(?:plans|frustration-arc|timing-report-brief|weekly-cost-workflow)\b|HUMAN-GATES-PLAIN-ENGLISH/, "a path on the old author's machines"],
];

const ATTRIBUTION_FILE = /(^|\/)(NOTICE|LICENSE|THIRD-PARTY-LICENSE)(\.txt)?$|(^|\/)UPSTREAM-(LICENSE|NOTICE)\.txt$/;

function isText(buffer) {
  return !buffer.subarray(0, 8192).includes(0);
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function findHits(files) {
  const hits = [];
  for (const file of files) {
    if (ATTRIBUTION_FILE.test(file.path) || !isText(file.buffer)) continue;
    const text = file.buffer.toString('utf8');
    for (const [pattern, reason] of FORBIDDEN) {
      const m = pattern.exec(text);
      if (m) hits.push({ path: file.path, line: lineOf(text, m.index), reason, match: m[0] });
    }
  }
  return hits;
}

function npmPackedFiles() {
  const result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`npm pack --dry-run failed: ${result.stderr}`);
  return JSON.parse(result.stdout)[0].files.map((f) => f.path);
}

function gitFiles(roots) {
  const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...roots], {
    cwd: ROOT,
    encoding: 'buffer',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr.toString()}`);
  return result.stdout.toString('utf8').split('\0').filter(Boolean);
}

function shippedFiles() {
  const all = [...new Set([...npmPackedFiles(), ...gitFiles(EXTRA_SHIPPED)])];
  return all
    .filter((rel) => fs.existsSync(path.join(ROOT, rel)) && fs.statSync(path.join(ROOT, rel)).isFile())
    .map((rel) => ({ path: rel, buffer: fs.readFileSync(path.join(ROOT, rel)) }));
}

function report(hits) {
  for (const h of hits) console.error(`${h.path}:${h.line}: ${h.reason} (${JSON.stringify(h.match)})`);
}

function selfTest() {
  const file = (p, text) => ({ path: p, buffer: Buffer.from(text) });
  const clean = [
    file('plugin/skills/agent-cost-report/SKILL.md', 'A cost report for the user. Alexander and Alexa are other names.\n'),
    file('plugin/scripts/worker-service.cjs', 'let AJ=1;const p=join(cwd,"agent-data");\n'),
    file('NOTICE', 'Copyright Alex Newman\n'),
    file('integrations/dsh/NOTICE', 'Historical Bleed00 attribution retained pending private archival.\n'),
    file('plugin/ui/font.woff', '\0\0Alex\0'),
  ];
  const planted = [
    ['integrations/dsh/lib/index.js', 'Derived from Bleed00/dsh-claude-mem'],
    ['plugin/skills/x/SKILL.md', 'Ask Alex before you deploy.'],
    ['integrations/cowork/skills/x/run.py', 'reviewed_by == "alex"'],
    ['plugin/x.md', 'see /Users/alexnewman/notes'],
    ['integrations/openclaw/x.py', 'pattern from the Frustration Arc study'],
    ['plugin/rules.json', '{"name": "CS email always as Barb"}'],
    ['integrations/cursor/x.py', 'send to aj@example.com'],
    ['integrations/grok-bot/x.md', 'writes the LFG log'],
    ['plugin/x.ts', "const ID = '521e962d-2ec3-4488-bfbc-54d5209ce118';"],
    ['plugin/x.py', 'HOUSE = os.path.expanduser("~/agent-data/workflows")'],
    ['plugin/x.py', 'copied from /workspace/weekly-cost-workflow/report.py'],
  ];
  let failures = 0;
  const cleanHits = findHits(clean);
  if (cleanHits.length) {
    console.error('self-test: the clean fixture set was flagged:');
    report(cleanHits);
    failures++;
  }
  for (const [p, text] of planted) {
    const hits = findHits([...clean, file(p, text)]);
    if (hits.length === 0) {
      console.error(`self-test: planted ${JSON.stringify(text)} in ${p} was not caught`);
      failures++;
    }
  }
  const covered = new Set(planted.flatMap(([p, text]) => findHits([file(p, text)]).map((h) => h.reason)));
  for (const [, reason] of FORBIDDEN) {
    if (!covered.has(reason)) {
      console.error(`self-test: no planted fixture exercises "${reason}"`);
      failures++;
    }
  }
  const found = new Set(shippedFiles().map((f) => f.path));
  for (const must of ['package.json', 'plugin/plugin.json', 'plugin/hooks.json', 'plugin/mcp_config.json', 'plugin/skills/mem-search/SKILL.md', 'integrations/cowork/hooks/hooks.json', 'integrations/cursor/skills/agent-cost-report/SKILL.md']) {
    if (!found.has(must)) {
      console.error(`self-test: file discovery missed ${must}`);
      failures++;
    }
  }
  for (const built of ['dist', 'integrations/dsh/lib']) {
    if (fs.existsSync(path.join(ROOT, built)) && ![...found].some((f) => f.startsWith(`${built}/`))) {
      console.error(`self-test: ${built}/ exists but file discovery read none of it`);
      failures++;
    }
  }
  if (failures) process.exit(1);
  console.log(`self-test: ${planted.length} planted hits caught, clean set passes, ${FORBIDDEN.length} rules exercised`);
}

function main() {
  if (process.argv[2] === '--self-test') return selfTest();
  const files = shippedFiles();
  const hits = findHits(files);
  if (hits.length) {
    report(hits);
    console.error(`\n${hits.length} forbidden string(s) in shipped files. Make the text generic, or stop shipping the file.`);
    process.exit(1);
  }
  console.log(`shipped content clean: ${files.length} files (the npm package plus ${EXTRA_SHIPPED.join(', ')})`);
}

main();
