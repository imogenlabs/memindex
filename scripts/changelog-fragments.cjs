#!/usr/bin/env node

// Unreleased changelog entries are one small file each under changes/, so two pull requests never edit
// the same lines of CHANGELOG.md. The release step assembles them into CHANGELOG.md and removes them.
//
// A fragment is changes/<slug>.<kind>.md, for example changes/savings-tab.added.md. The file holds the
// entry as it should read in the changelog, without the leading "- ". The kind is one of
// added, changed, deprecated, removed, fixed, security.
//
//   node scripts/changelog-fragments.cjs check              every fragment is named and written correctly
//   node scripts/changelog-fragments.cjs pr [base]          a pull request does not edit CHANGELOG.md (a release one may)
//   node scripts/changelog-fragments.cjs empty              fail when fragments are still waiting for a release
//   node scripts/changelog-fragments.cjs release <version> "<title>"   write the "## [<version>]" section and remove the fragments
//   node scripts/changelog-fragments.cjs --self-test

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const KINDS = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'];
const HEADING = (kind) => `### ${kind[0].toUpperCase()}${kind.slice(1)}`;

function parseName(fileName) {
  const match = /^([a-z0-9][a-z0-9-]*)\.(added|changed|deprecated|removed|fixed|security)\.md$/.exec(fileName);
  return match ? { slug: match[1], kind: match[2] } : null;
}

function problemsWith(fileName, text) {
  if (!parseName(fileName)) {
    return `${fileName}: name it <slug>.<kind>.md with a lowercase slug and a kind of ${KINDS.join(', ')}`;
  }
  if (!text.trim()) return `${fileName}: the file is empty`;
  if (/^\s*([-*]|#)/.test(text)) return `${fileName}: write the entry text only, without a leading "- " or a heading`;
  return null;
}

function readFragments(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name !== 'README.md' && !name.startsWith('.'))
    .sort()
    .map((name) => ({ name, text: fs.readFileSync(path.join(dir, name), 'utf-8') }));
}

function bulletFor(text) {
  const [first, ...rest] = text.trim().split('\n');
  return [`- ${first}`, ...rest.map((line) => (line ? `  ${line}` : ''))].join('\n');
}

function splitSections(body) {
  const sections = [];
  let current = { heading: null, lines: [] };
  for (const line of body.split('\n')) {
    if (line.startsWith('### ')) {
      sections.push(current);
      current = { heading: line.trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);
  return sections;
}

function assemble(changelog, version, title, fragments) {
  const lines = changelog.split('\n');
  const start = lines.findIndex((line) => line.startsWith('## [Unreleased]'));
  if (start === -1) throw new Error('CHANGELOG.md has no "## [Unreleased]" heading');
  let end = lines.findIndex((line, index) => index > start && line.startsWith('## ['));
  if (end === -1) end = lines.length;

  const sections = splitSections(lines.slice(start + 1, end).join('\n'));
  const intro = sections.shift();
  const merged = new Map();
  for (const section of sections) {
    const text = section.lines.join('\n').trim();
    merged.set(section.heading, [...(merged.get(section.heading) ?? []), ...(text ? [text] : [])]);
  }
  for (const kind of KINDS) {
    const entries = fragments.filter((fragment) => parseName(fragment.name).kind === kind).map((fragment) => bulletFor(fragment.text));
    if (entries.length) merged.set(HEADING(kind), [...(merged.get(HEADING(kind)) ?? []), ...entries]);
  }
  const order = [...KINDS.map(HEADING), ...[...merged.keys()].filter((heading) => !KINDS.map(HEADING).includes(heading))];
  const release = [`## [${version}] — ${title}`, ''];
  const introText = intro.lines.join('\n').trim();
  if (introText) release.push(introText, '');
  for (const heading of order) {
    if (!merged.has(heading)) continue;
    release.push(heading, '', merged.get(heading).join('\n\n'), '');
  }

  return [...lines.slice(0, start + 1), '', ...release, ...lines.slice(end)].join('\n').replace(/\n{3,}/g, '\n\n');
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function checkAll(dir) {
  const problems = readFragments(dir).map((fragment) => problemsWith(fragment.name, fragment.text)).filter(Boolean);
  if (problems.length === 0) {
    console.log('Every changelog fragment is well formed.');
    return 0;
  }
  problems.forEach((problem) => console.error(`::error::${problem}`));
  return 1;
}

// A released section may lose entries or get a new title (a correction to notes customers
// read); nothing may be added and the Unreleased section must stay as it was.
function onlyTrimsReleasedSections(before, after) {
  const unreleased = (text) => {
    const lines = text.split('\n');
    const start = lines.findIndex((line) => line.startsWith('## [Unreleased]'));
    if (start === -1) return null;
    let end = lines.findIndex((line, index) => index > start && line.startsWith('## ['));
    if (end === -1) end = lines.length;
    return lines.slice(start, end).join('\n');
  };
  const versions = (text) => (text.match(/^## \[[^\]]+\]/gm) || []).join(' ');
  if (unreleased(before) === null || unreleased(before) !== unreleased(after)) return false;
  if (versions(before) !== versions(after)) return false;
  const left = new Map();
  for (const line of before.split('\n')) left.set(line, (left.get(line) || 0) + 1);
  for (const line of after.split('\n')) {
    if (line.startsWith('## [')) continue;
    if (!left.get(line)) return false;
    left.set(line, left.get(line) - 1);
  }
  return true;
}

function checkPr(base) {
  const range = base ? `${base}...HEAD` : 'HEAD^1..HEAD';
  const touchesChangelog = git(['diff', '--no-renames', '--name-only', range, '--', 'CHANGELOG.md']).trim() !== '';
  const bumpsVersion = /^\+\s+"version":/m.test(git(['diff', range, '--', 'package.json']));
  if (!touchesChangelog || bumpsVersion) {
    console.log('This pull request leaves CHANGELOG.md to the release.');
    return 0;
  }
  const from = base ? git(['merge-base', base, 'HEAD']).trim() : 'HEAD^1';
  if (onlyTrimsReleasedSections(git(['show', `${from}:CHANGELOG.md`]), git(['show', 'HEAD:CHANGELOG.md']))) {
    console.log('This pull request only removes entries from released sections of CHANGELOG.md.');
    return 0;
  }
  console.error('::error::This pull request edits CHANGELOG.md.');
  console.error('Add one file under changes/ instead, named <slug>.<kind>.md (kind: added, changed, deprecated, removed, fixed, security).');
  console.error('The release step assembles those files into CHANGELOG.md, so two pull requests never edit the same lines.');
  return 1;
}

function selfTest() {
  let failed = 0;
  const expect = (name, ok) => {
    if (!ok) {
      failed += 1;
      console.error(`FAIL ${name}`);
    }
  };
  expect('good name', parseName('savings-tab.added.md')?.kind === 'added');
  expect('kind missing', parseName('savings-tab.md') === null);
  expect('unknown kind', parseName('savings-tab.improved.md') === null);
  expect('uppercase slug', parseName('Savings.added.md') === null);
  expect('empty text', Boolean(problemsWith('a.added.md', '  \n')));
  expect('bullet text', Boolean(problemsWith('a.added.md', '- Added a thing')));
  expect('heading text', Boolean(problemsWith('a.added.md', '### Added')));
  expect('good text', problemsWith('a.added.md', 'Added a thing.\n') === null);

  const changelog = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '### Added',
    '',
    '- Hand written entry.',
    '',
    '### Fixed',
    '',
    '- Hand written fix.',
    '',
    '## [1.0.0] — First',
    '',
    'First things.',
    '',
  ].join('\n');
  const fragments = [
    { name: 'b-thing.added.md', text: 'A second thing.\nIt has two lines.\n' },
    { name: 'a-thing.changed.md', text: 'Changed a thing.\n' },
  ];
  const out = assemble(changelog, '1.1.0', 'Next', fragments);
  expect('release heading', out.includes('## [1.1.0] — Next'));
  expect('hand written entry kept', out.includes('- Hand written entry.'));
  expect('fragment joins the existing section', out.indexOf('- A second thing.') > out.indexOf('- Hand written entry.') && out.indexOf('- A second thing.') < out.indexOf('### Fixed'));
  expect('continuation indented', out.includes('  It has two lines.'));
  expect('new section for a new kind', out.includes('### Changed\n\n- Changed a thing.'));
  expect('unreleased left empty', /## \[Unreleased\]\n\n## \[1\.1\.0\]/.test(out));
  expect('older release untouched', out.endsWith('## [1.0.0] — First\n\nFirst things.\n'));
  expect('one Added heading', out.split('### Added').length === 2);
  const released = out;
  expect('trimming a released entry is allowed', onlyTrimsReleasedSections(released, released.replace('- Changed a thing.\n', '')));
  expect('retitling a released section is allowed', onlyTrimsReleasedSections(released, released.replace('## [1.1.0] — Next', '## [1.1.0] — Renamed')));
  expect('adding to a released section is refused', !onlyTrimsReleasedSections(released, released.replace('First things.', 'First things.\n\n- New entry.')));
  expect('rewording a released entry is refused', !onlyTrimsReleasedSections(released, released.replace('First things.', 'Other things.')));
  expect('editing Unreleased is refused', !onlyTrimsReleasedSections(changelog, changelog.replace('- Hand written fix.\n', '')));
  expect('dropping a release is refused', !onlyTrimsReleasedSections(released, released.slice(0, released.indexOf('## [1.0.0]'))));
  if (failed) return 1;
  console.log('changelog-fragments self-test: ok');
  return 0;
}

function release(version, title, dir, changelogPath) {
  if (!/^\d+\.\d+\.\d+$/.test(version || '') || !title) {
    console.error('usage: changelog-fragments.cjs release <x.y.z> "<title>"');
    return 2;
  }
  const fragments = readFragments(dir);
  const problems = fragments.map((fragment) => problemsWith(fragment.name, fragment.text)).filter(Boolean);
  if (problems.length) {
    problems.forEach((problem) => console.error(`::error::${problem}`));
    return 1;
  }
  const updated = assemble(fs.readFileSync(changelogPath, 'utf-8'), version, title, fragments);
  fs.writeFileSync(changelogPath, updated);
  fragments.forEach((fragment) => fs.unlinkSync(path.join(dir, fragment.name)));
  console.log(`Wrote "## [${version}]" from ${fragments.length} fragment(s) and removed them.`);
  return 0;
}

const root = path.join(__dirname, '..');
const [command, ...args] = process.argv.slice(2);
const commands = {
  check: () => checkAll(path.join(root, 'changes')),
  pr: () => checkPr(args[0]),
  empty: () => {
    const left = readFragments(path.join(root, 'changes'));
    if (left.length === 0) return 0;
    console.error(`::error::${left.length} changelog fragment(s) are still in changes/. Run the release step that assembles them before tagging.`);
    return 1;
  },
  release: () => release(args[0], args[1], path.join(root, 'changes'), path.join(root, 'CHANGELOG.md')),
  '--self-test': selfTest,
};

if (!commands[command]) {
  console.error('usage: changelog-fragments.cjs check | pr [base] | empty | release <x.y.z> "<title>" | --self-test');
  process.exit(2);
}
process.exit(commands[command]());
