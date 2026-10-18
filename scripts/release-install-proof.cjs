#!/usr/bin/env node
// Install a MemIndex release the way a stranger gets it and prove it starts
// (AMEM-51). Everything happens under one throwaway HOME: the npm prefix, the
// npm cache, the MemIndex data directory and the Claude config directory.
//
// Usage:
//   node scripts/release-install-proof.cjs <tarball-or-package-spec> <expected-version>
//
//   <tarball-or-package-spec>  a packed .tgz (dry run) or `memindex@1.2.3`
//                              (after a real publish, from the public registry)
//
// Steps: npm install -g into the temp prefix with install scripts off, run the
// `memindex` command it put on PATH, install the plugin's runtime dependencies
// the way `memindex install` does, boot the bundled worker on a free port and
// wait for /api/readiness, then shut it down.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { removeTree } = require('./safe-remove.cjs');

class ProofFailure extends Error {}

function fail(message, detail = '') {
  throw new ProofFailure(detail ? `${message}\n${detail}` : message);
}

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf-8', timeout: 600_000, ...options });
  if (result.status !== 0) {
    fail(`${command} ${args.join(' ')} exited ${result.status ?? result.signal}`, `${result.stdout ?? ''}${result.stderr ?? ''}`);
  }
  return result.stdout.trim();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function main() {
  const [spec, expectedVersion] = process.argv.slice(2);
  if (!spec || !expectedVersion) {
    console.error('Usage: node scripts/release-install-proof.cjs <tarball-or-spec> <expected-version>');
    process.exit(2);
  }
  const source = fs.existsSync(spec) ? path.resolve(spec) : spec;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memindex-release-proof-'));
  let worker;
  let workerLog = '';
  try {
    const home = path.join(root, 'home');
    const prefix = path.join(root, 'prefix');
    const dataDir = path.join(home, '.memindex');
    for (const dir of [home, prefix, dataDir, path.join(home, '.claude')]) fs.mkdirSync(dir, { recursive: true });

    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
      const memIndexSetting = (key.startsWith('MEMINDEX_') && !key.startsWith('MEMINDEX_TEST_')) || key.startsWith('AGENT_MEM_') || key.startsWith('CLAUDE_MEM_');
      if (value !== undefined && !memIndexSetting && !key.toLowerCase().startsWith('npm_') && key !== 'NODE_AUTH_TOKEN') env[key] = value;
    }
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      MEMINDEX_DATA_DIR: dataDir,
      npm_config_cache: path.join(root, 'npm-cache'),
      npm_config_userconfig: path.join(root, 'npmrc'),
      DO_NOT_TRACK: '1',
    });
    fs.writeFileSync(env.npm_config_userconfig, '');

    console.log(`Installing ${spec} into a throwaway HOME (${home})`);
    run('npm', ['install', '-g', '--prefix', prefix, source, '--ignore-scripts', '--no-audit', '--no-fund'], { env });

    const bin = path.join(prefix, 'bin', 'memindex');
    if (!fs.existsSync(bin)) fail(`npm did not put a memindex command at ${bin}`);
    const printed = run(bin, ['version'], { env });
    if (printed !== expectedVersion) fail(`memindex version printed "${printed}", expected "${expectedVersion}"`);
    console.log(`memindex version -> ${printed}`);

    const packageRoot = path.join(prefix, 'lib', 'node_modules', 'memindex');
    const pluginDir = path.join(packageRoot, 'plugin');
    // The same dependency step `memindex install` runs in the plugin it copies.
    run('bun', ['install', '--frozen-lockfile', '--ignore-scripts'], { cwd: pluginDir, env });

    const port = await freePort();
    fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: String(port),
      MEMINDEX_WORKER_HOST: '127.0.0.1',
      MEMINDEX_WORKER_AUTOSTART: 'false',
      MEMINDEX_CHROMA_ENABLED: 'false',
      MEMINDEX_RUNTIME: 'worker',
    }));

    const workerScript = path.join(pluginDir, 'scripts', 'worker-service.cjs');
    worker = spawn('bun', [workerScript, '--daemon'], { cwd: pluginDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    worker.stdout.on('data', (chunk) => { workerLog += String(chunk); });
    worker.stderr.on('data', (chunk) => { workerLog += String(chunk); });

    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 120_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (worker.exitCode !== null) fail(`the worker exited with ${worker.exitCode} before it was ready`, workerLog.slice(-4000));
      try {
        const response = await fetch(`${base}/api/readiness`, { signal: AbortSignal.timeout(2_000) });
        if (response.status === 200) { ready = true; break; }
      } catch {
        // not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!ready) fail('the worker never became ready', workerLog.slice(-4000));
    console.log(`Worker from the installed release answered ${base}/api/readiness with 200.`);

    try {
      const secret = fs.readFileSync(path.join(dataDir, 'worker-secret'), 'utf8').trim();
      await fetch(`${base}/api/admin/shutdown`, {
        method: 'POST',
        headers: { 'X-Memindex-Secret': secret },
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      // the kill below covers it
    }
    console.log(`Release install proof passed for ${spec}.`);
  } finally {
    if (worker && worker.exitCode === null) {
      worker.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => { worker.kill('SIGKILL'); resolve(); }, 10_000);
        worker.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    removeTree(root, os.tmpdir());
  }
}

main().catch((error) => {
  console.error(`Release install proof FAILED: ${error instanceof ProofFailure ? error.message : error.stack || error}`);
  process.exit(1);
});
