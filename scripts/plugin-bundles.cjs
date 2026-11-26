#!/usr/bin/env node

// The built files under plugin/ have one writer: the "plugin bundles" workflow, which rebuilds them
// from the merged source on main. A pull request carries source only, so two pull requests no longer
// conflict over generated output.
//
//   node scripts/plugin-bundles.cjs pr [base]   fail when the diff base..HEAD (default HEAD^1..HEAD) changes a built file
//   node scripts/plugin-bundles.cjs stale       after a build: fail when the committed built files differ from the build
//   node scripts/plugin-bundles.cjs other       after a build: fail when the committed manifests and lockfile differ from the build
//   node scripts/plugin-bundles.cjs paths       print the git pathspecs of the built files
//   node scripts/plugin-bundles.cjs --self-test

const { execFileSync } = require('child_process');

const MAPPED_SCRIPTS = ['worker-service', 'hook-runner', 'mcp-server', 'context-generator', 'transcript-watcher', 'context-read-worker', 'project-plan-move'];
const PLAIN_SCRIPTS = ['windows-hook-launcher', 'statusline', 'safe-remove'];

const PATHSPECS = [
  ...MAPPED_SCRIPTS.flatMap((name) => [`plugin/scripts/${name}.cjs`, `plugin/scripts/${name}.cjs.map`]),
  ...PLAIN_SCRIPTS.map((name) => `plugin/scripts/${name}.cjs`),
  'plugin/sqlite',
  'plugin/ui',
  'plugin/skills/how-it-works/onboarding-explainer.md',
];

function isBuiltFile(filePath) {
  return PATHSPECS.some((spec) => filePath === spec || filePath.startsWith(`${spec}/`));
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function prMessage(bad) {
  return [
    'This pull request changes built files under plugin/.',
    '',
    'Those files have one writer: after a merge to main the "plugin bundles" workflow rebuilds',
    'plugin/ from the merged source and commits it. A pull request that carries its own rebuild',
    'conflicts with every other open pull request the moment one of them merges.',
    '',
    'Undo the change to these files and push again. CI still builds and tests them from your source.',
    `Restore them with: git checkout origin/main -- ${bad.join(' ')}`,
    '',
    `${bad.length} built file(s) in this diff:`,
    ...bad.slice(0, 15).map((p) => `  ${p}`),
    ...(bad.length > 15 ? [`  ... and ${bad.length - 15} more`] : []),
  ].join('\n');
}

function checkPr(base) {
  const range = base ? `${base}...HEAD` : 'HEAD^1..HEAD';
  const changed = git(['diff', '--no-renames', '--name-only', range]).split('\n').filter(Boolean);
  const bad = changed.filter(isBuiltFile);
  if (bad.length === 0) {
    console.log('This pull request changes no built plugin files.');
    return 0;
  }
  console.error(`::error::${prMessage(bad).split('\n')[0]}`);
  console.error(prMessage(bad));
  return 1;
}

function dirty(args) {
  return git(['status', '--porcelain', '--', ...args]).split('\n').filter(Boolean);
}

function checkStale() {
  const changed = dirty(PATHSPECS);
  if (changed.length === 0) {
    console.log('The committed built plugin files match a fresh build.');
    return 0;
  }
  console.error('::error::The committed built plugin files differ from a fresh build of this commit.');
  console.error('The "plugin bundles" workflow commits them after each merge to main. If it has not run yet, wait for it;');
  console.error('if it failed, fix that run. Do not rebuild and commit them by hand.');
  console.error(changed.join('\n'));
  return 1;
}

function checkOther() {
  const changed = dirty(['plugin', ...PATHSPECS.map((spec) => `:(exclude)${spec}`)]);
  if (changed.length === 0) {
    console.log('The committed plugin manifests and lockfile match a fresh build.');
    return 0;
  }
  console.error("::error::plugin/ differs from a fresh build in files that a pull request commits (manifests, package.json, bun.lock).");
  console.error("Run 'npm run build' and commit these:");
  console.error(changed.join('\n'));
  return 1;
}

function selfTest() {
  const cases = [
    ['worker bundle', 'plugin/scripts/worker-service.cjs', true],
    ['hook bundle', 'plugin/scripts/hook-runner.cjs', true],
    ['hook source map', 'plugin/scripts/hook-runner.cjs.map', true],
    ['worker source map', 'plugin/scripts/worker-service.cjs.map', true],
    ['sqlite output', 'plugin/sqlite/observations/files.js', true],
    ['viewer bundle', 'plugin/ui/viewer-bundle.js', true],
    ['viewer font', 'plugin/ui/assets/fonts/monaspace-radon-var.woff2', true],
    ['copied explainer', 'plugin/skills/how-it-works/onboarding-explainer.md', true],
    ['hand-written runner', 'plugin/scripts/bun-runner.js', false],
    ['hand-written launcher', 'plugin/scripts/qoder-hook-launcher.cjs', false],
    ['hooks config', 'plugin/hooks/hooks.json', false],
    ['a skill', 'plugin/skills/mem-search/SKILL.md', false],
    ['plugin manifest', 'plugin/.claude-plugin/plugin.json', false],
    ['lockfile', 'plugin/bun.lock', false],
    ['source file', 'src/services/worker-service.ts', false],
    ['a name that only starts like a built directory', 'plugin/ui-notes.md', false],
    ['a script that only starts like a built bundle', 'plugin/scripts/worker-service.cjs.bak', false],
  ];
  let failed = 0;
  for (const [name, filePath, expected] of cases) {
    const actual = isBuiltFile(filePath);
    if (actual !== expected) {
      failed += 1;
      console.error(`FAIL ${name}: ${filePath} gave ${actual}, expected ${expected}`);
    }
  }
  const message = prMessage(['plugin/ui/viewer-bundle.js']);
  if (!message.includes('plugin bundles') || !message.includes('plugin/ui/viewer-bundle.js')) {
    failed += 1;
    console.error('FAIL the pull request message does not name the workflow and the file');
  }
  if (failed > 0) return 1;
  console.log(`plugin-bundles self-test: ${cases.length + 1} cases ok`);
  return 0;
}

const [command, argument] = process.argv.slice(2);
const commands = {
  pr: () => checkPr(argument),
  stale: checkStale,
  other: checkOther,
  paths: () => {
    console.log(PATHSPECS.join('\n'));
    return 0;
  },
  '--self-test': selfTest,
};

if (!commands[command]) {
  console.error('usage: plugin-bundles.cjs pr [base] | stale | other | paths | --self-test');
  process.exit(2);
}
process.exit(commands[command]());
