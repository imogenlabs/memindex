'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function checkRoot(files, readme) {
  const errors = [];
  const roots = new Set(files.map(file => file.split('/')[0]));
  for (const entry of roots) {
    const directory = files.some(file => file.startsWith(`${entry}/`));
    const label = '`' + entry + (directory ? '/' : '') + '`';
    if (!readme.split('\n').some(line => line.startsWith('- ') && line.includes(label) && line.includes(' — '))) errors.push(`Unexplained root entry: ${entry}`);
    if (/\.(png|jpe?g|gif|webp|svg|heic)$/i.test(entry) || /lane[-_]report/i.test(entry)) errors.push(`Root artifact: ${entry}`);
  }
  for (const file of files) {
    if (/(^|\/)(WARP\.md$|\.agent\/rules\/|\.windsurf\/rules\/|\.claude\/(plans|reports)\/)/.test(file)) errors.push(`Generated context or private plan: ${file}`);
  }
  return errors;
}

function trackedFiles(root) {
  return [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))]
    .filter(file => { try { fs.lstatSync(path.join(root, file)); return true; } catch { return false; } });
}

if (require.main === module) {
  if (process.argv.includes('--self-test')) {
    const clean = ['README.md', 'src/index.ts'];
    const readme = '- `README.md` — Overview\n- `src/` — Runtime';
    if (checkRoot(clean, readme).length) throw new Error('Clean fixture failed');
    for (const planted of ['screenshot.png', 'unexplained/file.txt', 'LANE-REPORT.txt', 'WARP.md', '.agent/rules/memory.md', '.windsurf/rules/memory.md']) {
      if (!checkRoot([...clean, planted], readme).length) throw new Error(`Missed ${planted}`);
    }
    // Even an explained screenshot is forbidden.
    if (!checkRoot(['screenshot.png'], '- `screenshot.png` — Image').some(error => error.startsWith('Root artifact:'))) throw new Error('Allowed an explained screenshot');
    console.log('Root guard self-test: clean fixture passes; screenshot, folder, lane report and context fixtures rejected');
  } else {
    const root = path.resolve(__dirname, '..');
    const errors = checkRoot(trackedFiles(root), fs.readFileSync(path.join(root, 'README.md'), 'utf8'));
    if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
    else console.log('Repository root: every entry explained; no root artifacts or generated context');
  }
}
module.exports = { checkRoot, trackedFiles };
