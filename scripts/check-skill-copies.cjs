'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.resolve(__dirname, '..');
const hosts = ['cowork', 'cursor', 'grok-bot', 'openclaw'];
const overrides = require('./skill-copy-overrides.json');
function files(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name;
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) return [];
    return entry.isDirectory() ? files(path.join(dir, entry.name), name + '/') : [name];
  }).sort();
}
function hash(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function checkSkillCopies(base = root, expected = {
  'mem-search': ['cowork', 'cursor', 'grok-bot'],
}) {
  const errors = [];
  for (const [skill, copies] of Object.entries(expected)) {
    for (const tree of ['plugin', ...copies.map(host => `integrations/${host}`)]) {
      if (!fs.existsSync(path.join(base, tree, 'skills', skill))) errors.push(`${tree}/skills/${skill}: missing skill`);
    }
  }
  const expectedHosts = new Set(Object.values(expected).flat());
  for (const host of hosts) {
    const copyRoot = path.join(base, 'integrations', host, 'skills');
    if (!fs.existsSync(copyRoot)) {
      if (expectedHosts.has(host)) errors.push(`${copyRoot}: missing skill tree`);
      continue;
    }
    for (const skill of fs.readdirSync(copyRoot)) {
      const source = path.join(base, 'plugin/skills', skill);
      const copy = path.join(copyRoot, skill);
      if (!fs.existsSync(source) || !fs.statSync(copy).isDirectory()) continue;
      const sourceFiles = files(source), copyFiles = files(copy);
      if (JSON.stringify(sourceFiles) !== JSON.stringify(copyFiles)) errors.push(`${host}/${skill}: missing or extra files`);
      for (const file of sourceFiles.filter(file => copyFiles.includes(file))) {
        const key = `${host}/${skill}/${file}`;
        const exception = overrides[key];
        if (exception) {
          if (hash(path.join(source, file)) !== exception.source || hash(path.join(copy, file)) !== exception.copy) errors.push(`${key}: reviewed host adaptation changed; reconcile it with the source`);
        } else if (!fs.readFileSync(path.join(source, file)).equals(fs.readFileSync(path.join(copy, file)))) errors.push(`${key}: differs from plugin/skills/${skill}/${file}`);
      }
    }
  }
  return errors;
}
if (require.main === module) {
  const errors = checkSkillCopies();
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
  else console.log('Skill copies: shared files match; reviewed host adaptations match their recorded source and copy');
}
module.exports = { checkSkillCopies };
