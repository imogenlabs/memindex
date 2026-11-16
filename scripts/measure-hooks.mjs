#!/usr/bin/env node
// Compare bundle startup and real observation spooling, without starting a worker.
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  old: { type: 'string' }, new: { type: 'string' }, runtime: { type: 'string' },
  rounds: { type: 'string', default: '7' }, help: { type: 'boolean' },
} });
if (values.help) {
  console.log('MEMINDEX_DATA_DIR=<fresh scratch folder> MEMINDEX_WORKER_PORT=396xx node scripts/measure-hooks.mjs --old <worker-service.cjs> --new <hook-runner.cjs> --runtime <absolute bun path> [--rounds 7]');
  process.exit(0);
}
if (process.platform !== 'darwin') throw new Error('This benchmark requires macOS /usr/bin/time -l.');
const rounds = Number(values.rounds);
if (!Number.isInteger(rounds) || rounds < 3 || rounds > 100) throw new Error('--rounds must be between 3 and 100.');
for (const flag of ['old', 'new', 'runtime']) {
  if (!values[flag] || !isAbsolute(values[flag]) || !statSync(values[flag]).isFile()) {
    throw new Error(`--${flag} must name an existing absolute file path.`);
  }
}
const bundles = { old: realpathSync(values.old), new: realpathSync(values.new) };
const runtime = realpathSync(values.runtime);
const dataDir = resolve(process.env.MEMINDEX_DATA_DIR ?? '/');
const scratch = realpathSync('/Volumes/Workspace/.cache/tmp');
const parent = realpathSync(dirname(dataDir));
const parentRelative = relative(scratch, parent);
if (!parentRelative || parentRelative.startsWith('..') || isAbsolute(parentRelative) || parent !== dirname(dataDir)) {
  throw new Error('MEMINDEX_DATA_DIR must be a fresh folder inside /Volumes/Workspace/.cache/tmp/<job>/ (no symlinks).');
}
const port = Number(process.env.MEMINDEX_WORKER_PORT);
if (!Number.isInteger(port) || port < 39600 || port > 39699) throw new Error('Set MEMINDEX_WORKER_PORT to a free port from 39600 through 39699.');
// Exclusive creation refuses existing data folders, including live memory stores.
mkdirSync(dataDir, { mode: 0o700 });
for (const folder of ['home', 'tmp', 'cache', 'config', 'project', 'measurements']) mkdirSync(join(dataDir, folder));
const secret = randomBytes(32).toString('hex');
writeFileSync(join(dataDir, 'worker-secret'), secret, { mode: 0o600, flag: 'wx' });
const env = {
  PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C',
  HOME: join(dataDir, 'home'), TMPDIR: join(dataDir, 'tmp'),
  XDG_CACHE_HOME: join(dataDir, 'cache'), XDG_CONFIG_HOME: join(dataDir, 'config'),
  BUN_INSTALL_CACHE_DIR: join(dataDir, 'cache'),
  MEMINDEX_DATA_DIR: dataDir, MEMINDEX_WORKER_PORT: String(port),
  MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_AUTOSTART: 'false',
  MEMINDEX_RUNTIME: 'worker', MEMINDEX_TELEMETRY: 'off', MEMINDEX_TELEMETRY_ERRORS: 'off',
};
let nudges = 0;
const server = createServer((request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${port}`);
  const challenge = url.searchParams.get('challenge');
  response.setHeader('Content-Type', 'application/json');
  if (request.method === 'GET' && url.pathname === '/api/health' && /^[a-f0-9]{64}$/.test(challenge ?? '')) {
    const proof = createHmac('sha256', secret).update(`memindex-worker-identity:${challenge}`).digest('hex');
    response.end(JSON.stringify({ status: 'ok', proof }));
  } else if (request.method === 'POST' && url.pathname === '/api/spool/nudge' && request.headers['x-memindex-secret'] === secret) {
    nudges++;
    response.end('{"ok":true}');
  } else {
    response.statusCode = 403;
    response.end('{"error":"benchmark stub accepts only health and authenticated nudge"}');
  }
});

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function parseTime(raw) {
  const read = pattern => {
    const match = raw.match(pattern);
    if (!match) throw new Error(`Unrecognized /usr/bin/time output: ${raw}`);
    return Number(match[1]);
  };
  return {
    wallSeconds: read(/^real\s+([\d.]+)\s*$/m),
    userSeconds: read(/^user\s+([\d.]+)\s*$/m),
    systemSeconds: read(/^sys\s+([\d.]+)\s*$/m),
    peakRssBytes: read(/^\s*(\d+)\s+maximum resident set size\s*$/m),
  };
}

let sequence = 0;
async function runHook(label, phase) {
  const id = `${label}-${phase}-${++sequence}`;
  const timePath = join(dataDir, 'measurements', `${id}.time`);
  const input = JSON.stringify({
    session_id: `benchmark-${id}`, hook_event_name: 'PostToolUse',
    cwd: join(dataDir, 'project'), tool_name: 'Read', tool_use_id: id,
    tool_input: { file_path: join(dataDir, 'project', 'example.ts') },
    tool_response: { content: 'export const answer = 42;' },
  });
  await new Promise((resolveChild, reject) => {
    const child = spawn('/usr/bin/time', ['-l', '-p', runtime, bundles[label], 'hook', 'claude-code', 'observation'], {
      env, cwd: join(dataDir, 'project'), stdio: ['pipe', 'pipe', 'pipe'], detached: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // Only this invocation and its child, never a process name or shared worker.
      if (child.pid) process.kill(-child.pid, 'SIGTERM');
    }, 15_000);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      writeFileSync(join(dataDir, 'measurements', `${id}.stdout`), stdout);
      writeFileSync(timePath, stderr);
      if (timedOut) return reject(new Error(`${id} exceeded 15 seconds.`));
      if (code !== 0) return reject(new Error(`${id} exited ${code}: ${stderr}`));
      try {
        if (JSON.stringify(JSON.parse(stdout.trim())) !== '{}') throw new Error(`Unexpected model output: ${stdout}`);
        const spool = join(dataDir, 'state', 'hook-spool');
        const entries = readdirSync(spool).filter(name => name.endsWith(`-${id}.json`));
        if (entries.length !== 1) throw new Error(`${id} did not spool exactly one observation.`);
        const entry = JSON.parse(readFileSync(join(spool, entries[0]), 'utf8'));
        if (entry.kind !== 'observation' || entry.payload.toolName !== 'Read' || entry.payload.toolUseId !== id) {
          throw new Error(`${id} spooled an unexpected payload.`);
        }
        resolveChild();
      } catch (error) { reject(error); }
    });
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
    child.stdin.end(input);
  });
  return { id, ...parseTime(readFileSync(timePath, 'utf8')) };
}

const samples = { old: { single: [], parallel: [] }, new: { single: [], parallel: [] } };
try {
  // Binding the selected port exclusively proves it is unused before any hook runs.
  await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen({ host: '127.0.0.1', port, exclusive: true }, resolveListen); });
  for (const label of ['old', 'new']) await runHook(label, 'warmup');
  for (let round = 0; round < rounds; round++) {
    // Reverse order each round to reduce drift from OS caches or machine load.
    for (const label of round % 2 ? ['new', 'old'] : ['old', 'new']) {
      samples[label].single.push(await runHook(label, 'single'));
      const started = performance.now();
      const completed = await Promise.allSettled(Array.from({ length: 12 }, () => runHook(label, 'parallel')));
      const batchWallSeconds = (performance.now() - started) / 1000;
      const failure = completed.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
      const hooks = completed.map(result => result.value);
      const cpuSeconds = hooks.reduce((sum, hook) => sum + hook.userSeconds + hook.systemSeconds, 0);
      samples[label].parallel.push({ batchWallSeconds, cpuSeconds, averageCores: cpuSeconds / batchWallSeconds, hooks });
    }
  }
  if (nudges !== sequence) throw new Error(`Expected ${sequence} authenticated nudges, received ${nudges}.`);
  const results = Object.fromEntries(Object.entries(samples).map(([label, sample]) => [label, {
    bundle: bundles[label], bundleBytes: statSync(bundles[label]).size,
    single: {
      samples: sample.single.length,
      medianWallSeconds: median(sample.single.map(hook => hook.wallSeconds)),
      medianPeakRssBytes: median(sample.single.map(hook => hook.peakRssBytes)),
      medianCpuSeconds: median(sample.single.map(hook => hook.userSeconds + hook.systemSeconds)),
    },
    parallel: {
      batches: sample.parallel.length, hooksPerBatch: 12,
      medianBatchWallSeconds: median(sample.parallel.map(batch => batch.batchWallSeconds)),
      medianTotalCpuSeconds: median(sample.parallel.map(batch => batch.cpuSeconds)),
      medianAverageCores: median(sample.parallel.map(batch => batch.averageCores)),
      medianPerHookWallSeconds: median(sample.parallel.flatMap(batch => batch.hooks.map(hook => hook.wallSeconds))),
      medianPerHookPeakRssBytes: median(sample.parallel.flatMap(batch => batch.hooks.map(hook => hook.peakRssBytes))),
    },
  }]));
  const report = {
    scenario: 'Valid Read observation: adapter, settings, durable spool write, authenticated loopback nudge. Stub does not drain spool or process observations. Direct Bun execution excludes the shared Node launcher.',
    measurement: 'macOS /usr/bin/time -l -p: RSS bytes, wall seconds, user + sys CPU seconds; parallel average cores = summed child CPU / measured batch wall.',
    runtime, rounds, warmupsPerBundle: 1, dataDir, port, authenticatedNudges: nudges, results,
  };
  writeFileSync(join(dataDir, 'report.json'), JSON.stringify({ ...report, samples }, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally {
  server.closeAllConnections();
  await new Promise(resolveClose => server.close(resolveClose));
}
