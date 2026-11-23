#!/usr/bin/env node

const { execSync } = require('child_process');
const { existsSync } = require('fs');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const pluginDir = path.join(rootDir, 'plugin');
const pluginManifest = path.join(pluginDir, 'package.json');

const updateLockfile = process.argv.includes('--update');
console.log(updateLockfile ? '\n🔒 Updating plugin/bun.lock...' : '\n🔒 Checking plugin/bun.lock...');

if (!existsSync(pluginManifest)) {
  throw new Error(
    `gen-plugin-lockfile: no package.json at ${pluginManifest}. ` +
    `Run scripts/build-hooks.js first (it generates plugin/package.json).`
  );
}

const lockfile = path.join(pluginDir, 'bun.lock');

function bunAvailable() {
  try {
    execSync('bun --version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

if (!bunAvailable()) {
  if (existsSync(lockfile)) {
    console.log('⚠️  bun not found on PATH — skipping regeneration; using committed plugin/bun.lock.');
    process.exit(0);
  }
  throw new Error(
    `gen-plugin-lockfile: bun is not on PATH and no committed lockfile exists at ${lockfile}. ` +
    `Install bun (https://bun.sh) so the deterministic dependency closure can be generated.`
  );
}

try {
  execSync(`bun install --ignore-scripts${updateLockfile ? '' : ' --frozen-lockfile'}`, {
    cwd: pluginDir,
    stdio: 'inherit',
  });
} catch (error) {
  throw new Error(`bun install failed in ${pluginDir}\n${error.message}`);
}

if (!existsSync(lockfile)) {
  throw new Error(
    `gen-plugin-lockfile: bun install completed but ${lockfile} was not produced.`
  );
}

console.log(updateLockfile ? '✓ plugin/bun.lock updated' : '✓ plugin/bun.lock verified');
