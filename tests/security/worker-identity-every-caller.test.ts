import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  forgetVerifiedWorker,
  getOrCreateWorkerSecret,
  readWorkerSecret,
  verifiedWorkerAuth,
  WORKER_CHALLENGE_PARAM,
  workerIdentityProof,
} from '../../src/shared/worker-auth.js';
import { clearPortCache } from '../../src/shared/worker-utils.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { postCorpusRequestOverSse } from '../../src/servers/corpus-worker-stream.js';
import { workerSource } from '../../src/services/distill/sources.js';
import { workerSink } from '../../src/services/jira-import/sinks.js';
import { WorkerClient } from '../../src/integrations/dsh-plugin/worker.js';
import { createHarnessWorkerClient } from '../../src/integrations/harness-worker.js';
import { probeChromaDiagnostics, probeWorkerHealth } from '../../src/npx-cli/commands/doctor.js';

// A listener on the worker port that either is our worker (it answers the challenge with an HMAC
// of this data folder's secret) or is an impostor (it answers health like a worker, but cannot).
type Mode = 'impostor' | 'ours';
interface Seen { method: string; path: string; secret: boolean; body: string }

const PRIVATE = 'PRIVATE-NOTE-TEXT';
const REPO = join(import.meta.dir, '../..');

let root: string;
let dataDir: string;
let server: http.Server;
let port: number;
let mode: Mode;
let seen: Seen[];
const saved: Record<string, string | undefined> = {};

function answer(path: string): unknown {
  if (path.startsWith('/api/observations?')) return { items: [], hasMore: false };
  if (path === '/api/memory/save') return { id: 41 };
  if (path === '/api/sync/status') return { configured: true, deviceId: 'box', hub: { reachable: true } };
  if (path.startsWith('/api/savings')) return { days: 30 };
  if (path === '/api/pins') return { ok: true };
  if (path.startsWith('/api/search')) return { observations: [] };
  return { ok: true };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'memindex-identity-callers-'));
  dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  getOrCreateWorkerSecret(dataDir);
  // The CLI commands only run when an installed copy exists; the current folder never counts as one.
  const installed = join(root, 'plugins', 'cache', 'memindex', 'memindex', '1.0.0', 'scripts');
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, 'worker-service.cjs'), '');
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      seen.push({
        method: request.method ?? 'GET',
        path: url.pathname + url.search,
        secret: request.headers['x-memindex-secret'] !== undefined,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/api/health') {
        const challenge = url.searchParams.get(WORKER_CHALLENGE_PARAM);
        const proof = mode === 'ours' && challenge ? { proof: workerIdentityProof(readWorkerSecret(dataDir), challenge) } : {};
        response.end(JSON.stringify({ status: 'ok', pid: 4242, version: '1.4.2', dataDir, ...proof }));
        return;
      }
      response.end(JSON.stringify(answer(url.pathname + url.search)));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = (server.address() as AddressInfo).port;
  // OpenCode reads its worker address from the settings file once, when it loads.
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: String(port) }));
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  removeTree(root, tmpdir());
});

beforeEach(() => {
  seen = [];
  mode = 'impostor';
  for (const key of ['MEMINDEX_DATA_DIR', 'MEMINDEX_WORKER_HOST', 'MEMINDEX_WORKER_PORT']) saved[key] = process.env[key];
  process.env.MEMINDEX_DATA_DIR = dataDir;
  process.env.MEMINDEX_WORKER_HOST = '127.0.0.1';
  process.env.MEMINDEX_WORKER_PORT = String(port);
  clearPortCache();
  forgetVerifiedWorker();
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  clearPortCache();
  forgetVerifiedWorker();
});

function onlyChallenges(): void {
  expect(seen.length).toBeGreaterThan(0);
  for (const request of seen) {
    expect(request).toMatchObject({ method: 'GET', secret: false, body: '' });
    expect(request.path).toStartWith(`/api/health?${WORKER_CHALLENGE_PARAM}=`);
  }
}

function sentWithSecret(method: string, path: string): void {
  expect(seen.some(request => request.method === method && request.path.startsWith(path) && request.secret)).toBe(true);
}

const unverified = /could not be verified/;

describe('callers outside the hook transport and a listener that cannot prove it is our worker', () => {
  it('the corpus stream sends it neither the secret nor the request', async () => {
    await expect(postCorpusRequestOverSse('/api/corpus/prime', { name: 'c', note: PRIVATE })).rejects.toThrow(unverified);
    onlyChallenges();
  });

  it('distill reads nothing from it and says why', async () => {
    await expect(workerSource('proj').load()).rejects.toThrow(unverified);
    onlyChallenges();
  });

  it('the Jira import writes nothing to it and says why', async () => {
    const note = { text: PRIVATE, title: 'T-1', metadata: { project: 'proj' } } as never;
    await expect(workerSink().write(note)).rejects.toThrow(unverified);
    onlyChallenges();
  });

  it('the DSH integration saves nothing to it and says why', async () => {
    const client = new WorkerClient({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 5_000 });
    await expect(client.save({ text: PRIVATE } as never)).rejects.toThrow(unverified);
    onlyChallenges();
  });

  it('the agent harness sends it no prompt and says why', async () => {
    await expect(createHarnessWorkerClient().post('/api/sessions/init', { prompt: PRIVATE })).rejects.toThrow(unverified);
    onlyChallenges();
  });

  it('a read with no readable secret is refused before anything is sent, since our worker always has one', async () => {
    const empty = join(root, 'no-secret');
    mkdirSync(empty, { recursive: true });
    process.env.MEMINDEX_DATA_DIR = empty;
    await expect(workerSource('proj').load()).rejects.toThrow(/could not read this install's worker secret/);
    expect(seen).toEqual([]);
  });

  it('a port that changes hands right after our worker answered gets nothing', async () => {
    mode = 'ours';
    const note = { text: 'hello', title: 'T-1', metadata: { project: 'proj' } } as never;
    expect(await workerSink().write(note)).toMatchObject({ id: '41' });
    mode = 'impostor';
    seen = [];
    await expect(workerSink().write({ text: PRIVATE, title: 'T-2', metadata: { project: 'proj' } } as never)).rejects.toThrow(unverified);
    onlyChallenges();
  });

  it('doctor reports it as unverified, repeats nothing it claims, and asks it for nothing', async () => {
    const worker = await probeWorkerHealth('127.0.0.1', String(port), dataDir, null);
    expect(worker).toMatchObject({ status: 'fail', foreign: true });
    expect(worker.detail).toMatch(unverified);
    expect(worker.detail).not.toContain('4242');
    expect(await probeChromaDiagnostics(`http://127.0.0.1:${port}`)).toEqual([]);
    expect(seen.filter(request => request.secret)).toEqual([]);
    expect(seen.filter(request => request.path.startsWith('/api/admin'))).toEqual([]);
  });
});

describe('the same callers and our own worker', () => {
  beforeEach(() => { mode = 'ours'; });

  it('never lets the authenticated request follow a redirect', async () => {
    for (const method of ['GET', 'POST']) {
      const init = await verifiedWorkerAuth(`http://127.0.0.1:${port}/api/memory/save`, { method, redirect: 'follow' });
      expect(init.redirect).toBe('error');
      expect(new Headers(init.headers).get('X-Memindex-Secret')).toBe(readWorkerSecret(dataDir));
    }
  });

  it('the corpus stream sends the request with the secret', async () => {
    expect(await postCorpusRequestOverSse('/api/corpus/prime', { name: 'c' })).toEqual({ ok: true });
    sentWithSecret('POST', '/api/corpus/prime');
  });

  it('distill reads the notes', async () => {
    expect(await workerSource('proj').load()).toEqual([]);
    sentWithSecret('GET', '/api/observations?');
  });

  it('the Jira import writes the note', async () => {
    const note = { text: 'hello', title: 'T-1', metadata: { project: 'proj' } } as never;
    expect(await workerSink().write(note)).toMatchObject({ id: '41', status: 'created' });
    sentWithSecret('POST', '/api/memory/save');
  });

  it('the DSH integration saves the note', async () => {
    const client = new WorkerClient({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 5_000 });
    await client.save({ text: 'hello' } as never);
    sentWithSecret('POST', '/api/memory/save');
  });

  it('the agent harness sends the prompt', async () => {
    expect((await createHarnessWorkerClient().post('/api/sessions/init', { prompt: 'hello' })).ok).toBe(true);
    sentWithSecret('POST', '/api/sessions/init');
  });

  it('doctor calls it healthy and reads its diagnostics', async () => {
    expect(await probeWorkerHealth('127.0.0.1', String(port), dataDir, null)).toMatchObject({ status: 'ok', foreign: false });
    await probeChromaDiagnostics(`http://127.0.0.1:${port}`);
    sentWithSecret('GET', '/api/admin/doctor');
  });
});

// The user-run commands exit the process, so each runs in its own child against the same listener.
async function runCommand(script: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env, MEMINDEX_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: root,
    MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: String(port),
    MEMINDEX_TELEMETRY: '0', DO_NOT_TRACK: '1',
  };
  const child = Bun.spawn({ cmd: [process.execPath, '-e', script], cwd: REPO, env, stdout: 'pipe', stderr: 'pipe' });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

const command = (file: string, call: string) =>
  `import * as m from ${JSON.stringify(join(REPO, 'src', file))}; await m.${call};`;

const COMMANDS: Array<[string, string, string, string]> = [
  ['search', command('npx-cli/commands/runtime.ts', `runSearchCommand(['${PRIVATE}'])`), 'GET', '/api/search?'],
  ['savings', command('npx-cli/commands/savings.ts', `runSavingsCommand(['--json'])`), 'GET', '/api/savings'],
  ['pin', command('npx-cli/commands/pins.ts', `runPinCommand(['7', '--why', '${PRIVATE}', '--project-wide'])`), 'POST', '/api/pins'],
  ['sync status', command('npx-cli/commands/sync.ts', `runSyncCommand(['status'])`), 'GET', '/api/sync/status'],
];

describe('user-run commands', () => {
  for (const [name, script, method, path] of COMMANDS) {
    it(`${name} refuses an impostor with a plain message and sends it nothing`, async () => {
      const result = await runCommand(script);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(unverified);
      onlyChallenges();
    });

    it(`${name} works as before against our own worker`, async () => {
      mode = 'ours';
      const result = await runCommand(script);
      expect({ exitCode: result.exitCode, stderr: result.stderr }).toMatchObject({ exitCode: 0 });
      sentWithSecret(method, path);
    });
  }

  it('OpenCode sends an impostor no prompt and says why', async () => {
    const result = await runCommand(`import { createCore } from ${JSON.stringify(join(REPO, 'src/integrations/opencode-plugin/core.ts'))};
      await createCore({ directory: ${JSON.stringify(root)} }).captureAssistantMessage('s1', ${JSON.stringify(PRIVATE)});
      process.exit(0);`);
    expect(result.stderr).toMatch(unverified);
    onlyChallenges();
  });

  it('OpenCode sends our own worker the message', async () => {
    mode = 'ours';
    const result = await runCommand(`import { createCore } from ${JSON.stringify(join(REPO, 'src/integrations/opencode-plugin/core.ts'))};
      await createCore({ directory: ${JSON.stringify(root)} }).captureAssistantMessage('s1', 'hello');
      process.exit(0);`);
    expect(result.stderr).not.toMatch(unverified);
    sentWithSecret('POST', '/api/sessions/observations');
  });
});

// Every place in src/ that attaches the install secret, and why it is safe. A new sender has to
// prove the listener first (verifiedWorkerAuth, or verifyWorkerIdentity right before it) and be
// added here with its reason.
const SECRET_SENDERS: Record<string, string> = {
  'src/shared/worker-auth.ts': 'defines withWorkerAuth; verifiedWorkerAuth checks the challenge before calling it',
  'src/shared/worker-utils.ts': 'workerHttpRequest runs requireVerifiedWorker first; promoteStandby runs verifyWorkerIdentity first',
  'src/services/worker-service.ts': 'fetchWorkerHealth adds the secret only when verifyWorkerIdentity returned true',
  'src/services/infrastructure/HealthMonitor.ts': 'httpShutdown verifies, or the port is held by the worker this install recorded',
  'src/services/install/shutdown-helper.ts': 'shutdown verifies, or the port is held by the worker this install recorded',
  'src/services/worker/http/middleware.ts': 'the worker itself, naming the header it accepts',
  'src/services/worker/http/worker-access-auth.ts': 'the worker itself, checking the header it receives',
  'src/services/worker/http/routes/ViewerRoutes.ts': 'a page the worker serves, posting back to its own origin',
  'src/ui/tv.html': 'a page the worker serves, reading from its own origin',
  'src/ui/viewer/utils/worker-auth.ts': 'the viewer the worker serves, writing to its own origin',
  'src/utils/redaction-core.ts': 'a prefilter for the pattern that removes the secret from logs',
  'src/utils/redaction.ts': 'a pattern that removes the secret from logs',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.(ts|tsx|js|mjs|cjs|html)$/.test(name) ? [path] : [];
  });
}

describe('every sender of the install secret in src/ checks the worker first', () => {
  it('only the reviewed files attach the secret header', () => {
    const senders = sourceFiles(join(REPO, 'src'))
      .filter(path => /withWorkerAuth\(|X-Memindex-Secret|WORKER_SECRET_HEADER/i.test(readFileSync(path, 'utf8')))
      .map(path => relative(REPO, path).split('\\').join('/'))
      .sort();
    expect(senders).toEqual(Object.keys(SECRET_SENDERS).sort());
  });

  it('each reviewed client that attaches it also checks the worker', () => {
    for (const file of ['src/shared/worker-utils.ts', 'src/services/worker-service.ts',
      'src/services/infrastructure/HealthMonitor.ts', 'src/services/install/shutdown-helper.ts']) {
      expect(readFileSync(join(REPO, file), 'utf8')).toMatch(/verifyWorkerIdentity|requireVerifiedWorker/);
    }
  });
});
