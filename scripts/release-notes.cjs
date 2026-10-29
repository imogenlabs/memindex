#!/usr/bin/env node

// Prints the CHANGELOG.md section for a version, for the GitHub release.
// A full release must have its own section; a pre-release (a version with a hyphen) may not.

const fs = require('fs');
const path = require('path');

function isPrerelease(version) {
  return version.includes('-');
}

// Release headings are the "## [x.y.z]" lines outside fenced code blocks.
function releaseHeadings(lines) {
  const headings = [];
  let inFence = false;
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    else if (!inFence && line.startsWith('## [')) headings.push(index);
  });
  return headings;
}

function sectionFor(changelog, version) {
  const lines = changelog.split('\n');
  const headings = releaseHeadings(lines);
  const at = headings.findIndex((index) => lines[index].startsWith(`## [${version}]`));
  if (at === -1) return null;
  const end = headings[at + 1] ?? lines.length;
  return lines.slice(headings[at] + 1, end).join('\n').trim();
}

function releaseNotes(changelog, version) {
  const section = sectionFor(changelog, version);
  if (section) return { notes: section };
  if (isPrerelease(version)) return { notes: `Pre-release ${version} for testing. Install it with \`npm install memindex@next\`.` };
  return { error: `CHANGELOG.md has no "## [${version}]" section. Add the release notes before tagging v${version}.` };
}

function selfTest() {
  const changelog = [
    '# Changelog',
    '',
    '## [1.1.0] — Second release',
    '',
    'Added things.',
    '',
    '## [1.0.0] — First release',
    '',
    'First things.',
    '',
  ].join('\n');
  const cases = [
    { name: 'full release with a section', version: '1.1.0', expect: (r) => r.notes === 'Added things.' },
    { name: 'last section in the file', version: '1.0.0', expect: (r) => r.notes === 'First things.' },
    { name: 'full release without a section', version: '9.9.9', expect: (r) => Boolean(r.error) },
    { name: 'pre-release without a section', version: '1.1.1-rc.1', expect: (r) => r.notes?.startsWith('Pre-release 1.1.1-rc.1') },
    { name: 'version that only prefixes a heading', version: '1.1', expect: (r) => Boolean(r.error) },
  ];
  const withExample = changelog.replace('Added things.', 'Added things.\n\n```md\n## [2.0.0] — Example\n```');
  cases.push(
    { name: 'heading quoted in a code example', changelog: withExample, version: '2.0.0', expect: (r) => Boolean(r.error) },
    { name: 'notes that contain a code example', changelog: withExample, version: '1.1.0', expect: (r) => r.notes?.endsWith('## [2.0.0] — Example\n```') },
  );
  let failed = 0;
  for (const testCase of cases) {
    const result = releaseNotes(testCase.changelog ?? changelog, testCase.version);
    const ok = testCase.expect(result);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${testCase.name}: ${result.error ?? result.notes.split('\n')[0]}`);
    if (!ok) failed += 1;
  }
  if (failed) {
    console.error(`Release notes self-test: ${failed} case(s) did not behave.`);
    process.exit(1);
  }
  console.log('Release notes self-test: every case behaved.');
}

function main(argv) {
  if (argv[0] === '--self-test') return selfTest();
  const version = argv[0];
  if (!version) {
    console.error('Usage: node scripts/release-notes.cjs <version> | --self-test');
    process.exit(2);
  }
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf-8');
  const result = releaseNotes(changelog, version);
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  process.stdout.write(`${result.notes}\n`);
}

main(process.argv.slice(2));
