#!/usr/bin/env node

import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { POSTINSTALL_ALLOWLIST, allowScriptsMap } from './postinstall-allowlist.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_KEYS = ['preinstall', 'install', 'postinstall'];

const ALLOWLIST = new Set(POSTINSTALL_ALLOWLIST);

const pluginPkgPath = join(repoRoot, 'plugin', 'package.json');
if (!existsSync(pluginPkgPath)) {
  console.error(`Cannot find ${pluginPkgPath}. Run \`npm run build\` first.`);
  process.exit(1);
}

const pluginPkg = JSON.parse(readFileSync(pluginPkgPath, 'utf-8'));
const deps = Object.keys(pluginPkg.dependencies || {});

const offenders = [];
const missing = [];
for (const dep of deps) {
  const installed = join(repoRoot, 'node_modules', ...dep.split('/'), 'package.json');
  if (!existsSync(installed)) {
    missing.push(dep);
    continue;
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(installed, 'utf-8'));
  } catch {
    continue;
  }
  const scripts = pkg.scripts || {};
  const keys = SCRIPT_KEYS.filter((k) => typeof scripts[k] === 'string' && scripts[k].trim().length > 0);
  if (keys.length > 0 && !ALLOWLIST.has(dep)) {
    offenders.push({ name: dep, keys });
  }
}

if (missing.length > 0) {
  console.log(`(info) ${missing.length} plugin dep(s) not present in the dev node_modules tree — skipped: ${missing.join(', ')}`);
}

if (offenders.length > 0) {
  console.error('\nPostinstall allowlist guard FAILED.');
  console.error('These plugin/package.json dependencies declare install/postinstall scripts and are NOT allowlisted:');
  for (const o of offenders) {
    console.error(`  - ${o.name} (${o.keys.join(', ')})`);
  }
  console.error('\nA network postinstall can hang `npx memindex install` (see CHANGELOG v12.6.1 -> v12.6.2).');
  console.error('If the script is genuinely required, add the package to POSTINSTALL_ALLOWLIST in');
  console.error('scripts/postinstall-allowlist.js AFTER review. Do NOT auto-add.');
  process.exit(1);
}

const expectedMap = allowScriptsMap();
const expectedKeys = Object.keys(expectedMap).sort();
const driftErrors = [];

function checkAllowScriptsField(label, relPath) {
  const abs = join(repoRoot, relPath);
  if (!existsSync(abs)) {
    driftErrors.push(`${label}: missing file ${relPath}`);
    return;
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(abs, 'utf-8'));
  } catch (e) {
    driftErrors.push(`${label}: could not parse ${relPath} (${e.message})`);
    return;
  }
  const actual = pkg.allowScripts;
  if (!actual || typeof actual !== 'object') {
    driftErrors.push(`${label}: ${relPath} is missing an "allowScripts" field`);
    return;
  }
  const actualKeys = Object.keys(actual).sort();
  const sameKeys =
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((k, i) => k === expectedKeys[i]);
  const allTrue = expectedKeys.every((k) => actual[k] === true);
  if (!sameKeys || !allTrue) {
    driftErrors.push(`${label}: "allowScripts" in ${relPath} does not match the reviewed allowlist`);
  }
}

checkAllowScriptsField('root manifest', 'package.json');
checkAllowScriptsField('plugin manifest', join('plugin', 'package.json'));

if (driftErrors.length > 0) {
  console.error('\nallowScripts declaration guard FAILED — shipped config is out of sync with the allowlist:');
  for (const e of driftErrors) console.error(`  - ${e}`);
  console.error('\nRegenerate them from the single source of truth (scripts/postinstall-allowlist.js):');
  console.error('run `node scripts/build-hooks.js` to refresh plugin/package.json, and sync package.json to match.');
  process.exit(1);
}

console.log(`Postinstall allowlist guard passed — ${deps.length} plugin deps checked, no unexpected install/postinstall scripts.`);
console.log(`allowScripts declaration guard passed — root + plugin manifests match the ${expectedKeys.length}-entry allowlist.`);
process.exit(0);
