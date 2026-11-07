import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Application, Request, Response } from 'express';
import { logger } from '../../src/utils/logger.js';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import {
  WorkerIdentityError,
  authenticatedViewerUrl,
  forgetVerifiedWorker,
  getOrCreateWorkerSecret,
  healthUrlWithChallenge,
  isVerifiedWorker,
  newWorkerChallenge,
  recordVerifiedWorker,
  verifyWorkerIdentity,
  workerIdentityProof,
  workerProofMatches,
} from '../../src/shared/worker-auth.js';
import { clearPortCache, isWorkerUnavailableError, workerHttpRequest } from '../../src/shared/worker-utils.js';
import { listenOnEphemeralPort } from '../helpers/ephemeral-port.js';

let ourDataDir: string;
let otherDataDir: string;
let server: Server;
let port = 0;
const received: { path: string; secret: string | null }[] = [];
let spies: ReturnType<typeof spyOn>[] = [];

function options(dataDir: string): ServerOptions {
  return {
    localWorkerDataDir: dataDir,
    getInitializationComplete: () => true,
    getMcpReady: () => true,
    onShutdown: () => Promise.resolve(),
    onRestart: () => Promise.resolve(),
    workerPath: '/test/worker-service.cjs',
    getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
  };
}

beforeAll(async () => {
  spies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
  ];
  ourDataDir = mkdtempSync(join(tmpdir(), 'worker-identity-ours-'));
  otherDataDir = mkdtempSync(join(tmpdir(), 'worker-identity-other-'));
  getOrCreateWorkerSecret(ourDataDir);
  getOrCreateWorkerSecret(otherDataDir);
  server = new Server(options(ourDataDir));
  port = await listenOnEphemeralPort(server);
  server.registerRoutes({
    setupRoutes(app: Application): void {
      app.post('/api/sessions/observations', (req: Request, res: Response) => {
        received.push({ path: req.path, secret: req.header('X-Memindex-Secret') ?? null });
        res.json({ ok: true });
      });
    },
  });
});

afterAll(async () => {
  try { await server?.close(); } catch { }
  rmSync(ourDataDir, { recursive: true, force: true });
  rmSync(otherDataDir, { recursive: true, force: true });
  spies.forEach(spy => spy.mockRestore());
});

afterEach(() => {
  forgetVerifiedWorker();
});

const base = () => `http://127.0.0.1:${port}`;

describe('the worker proves it holds the install secret', () => {
  it('answers a challenge with an HMAC of it, keyed by the secret, and never with the secret', async () => {
    const challenge = newWorkerChallenge();
    const body = await (await fetch(healthUrlWithChallenge(base(), challenge))).json() as { proof?: string };
    const secret = getOrCreateWorkerSecret(ourDataDir);

    expect(body.proof).toBe(workerIdentityProof(secret, challenge));
    expect(JSON.stringify(body)).not.toContain(secret);
    expect(workerProofMatches(body.proof, challenge, ourDataDir)).toBe(true);
  });

  it('gives a different proof for every challenge, so an old answer cannot be replayed', async () => {
    const first = newWorkerChallenge();
    const second = newWorkerChallenge();
    const answer = await (await fetch(healthUrlWithChallenge(base(), first))).json() as { proof?: string };

    expect(workerProofMatches(answer.proof, first, ourDataDir)).toBe(true);
    expect(workerProofMatches(answer.proof, second, ourDataDir)).toBe(false);
  });

  it('adds no proof for a missing or malformed challenge', async () => {
    for (const path of ['/api/health', '/api/health?challenge=short', `/api/health?challenge=${'z'.repeat(64)}`]) {
      const body = await (await fetch(`${base()}${path}`)).json() as { proof?: string };
      expect(body.proof).toBeUndefined();
    }
  });

  it('opens the readiness stream without the secret, so a probe never has to send it', async () => {
    const response = await fetch(`${base()}/api/ready`);
    expect(response.status).toBe(200);
    await response.body?.cancel();
  });
});

describe('the client checks that proof before trusting the listener', () => {
  it('accepts our own worker for our data folder', async () => {
    expect(await verifyWorkerIdentity(base(), { dataDir: ourDataDir })).toBe(true);
  });

  it('refuses a worker that holds the secret of another data folder', async () => {
    expect(await verifyWorkerIdentity(base(), { dataDir: otherDataDir })).toBe(false);
  });

  it('accepts a right proof even when health reports a degraded status', async () => {
    const fetchImpl = async (url: string) => {
      const challenge = new URL(url).searchParams.get('challenge')!;
      return new Response(JSON.stringify({ status: 'degraded', proof: workerIdentityProof(getOrCreateWorkerSecret(ourDataDir), challenge) }), { status: 503 });
    };
    expect(await verifyWorkerIdentity(base(), { dataDir: ourDataDir, fetchImpl })).toBe(true);
  });

  it('refuses a listener that answers health without a proof, or with a wrong one', async () => {
    for (const body of [{ status: 'ok', version: '1.4.0', pid: 4242 }, { status: 'ok', proof: 'ab'.repeat(32) }]) {
      const fetchImpl = async () => new Response(JSON.stringify(body), { status: 200 });
      expect(await verifyWorkerIdentity(base(), { dataDir: ourDataDir, fetchImpl })).toBe(false);
    }
  });

  it('remembers a proven worker only briefly', () => {
    recordVerifiedWorker(base(), ourDataDir, Date.now() - 60_000);
    expect(authenticatedViewerUrl(`http://localhost:${port}`, ourDataDir)).toBe(`http://localhost:${port}`);
  });

  it('treats an unproven listener as an unavailable worker, so a hook degrades instead of failing loudly', () => {
    expect(isWorkerUnavailableError(new WorkerIdentityError('not ours'))).toBe(true);
  });
});

describe('a hook request to the worker', () => {
  const saved = { dataDir: process.env.MEMINDEX_DATA_DIR, port: process.env.MEMINDEX_WORKER_PORT, host: process.env.MEMINDEX_WORKER_HOST };

  afterEach(() => {
    for (const [name, value] of [['MEMINDEX_DATA_DIR', saved.dataDir], ['MEMINDEX_WORKER_PORT', saved.port], ['MEMINDEX_WORKER_HOST', saved.host]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    clearPortCache();
  });

  function pointHooksAt(dataDir: string): void {
    process.env.MEMINDEX_DATA_DIR = dataDir;
    process.env.MEMINDEX_WORKER_PORT = String(port);
    process.env.MEMINDEX_WORKER_HOST = '127.0.0.1';
    clearPortCache();
  }

  it('reaches our own worker with the secret once it has proved itself', async () => {
    pointHooksAt(ourDataDir);
    received.length = 0;

    const response = await workerHttpRequest('/api/sessions/observations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      timeoutMs: 5_000,
    });

    expect(response.status).toBe(200);
    expect(received).toEqual([{ path: '/api/sessions/observations', secret: getOrCreateWorkerSecret(ourDataDir) }]);
  });

  it('sends nothing to a worker that cannot prove it holds our secret', async () => {
    pointHooksAt(otherDataDir);
    received.length = 0;

    await expect(workerHttpRequest('/api/sessions/observations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"tool_response":"private"}',
      timeoutMs: 5_000,
    })).rejects.toBeInstanceOf(WorkerIdentityError);
    expect(received).toEqual([]);
  });
});

describe('the viewer link carries the secret only for a proven worker', () => {
  it('leaves the secret out until the worker on that port has proved itself', async () => {
    const link = `http://localhost:${port}`;
    expect(authenticatedViewerUrl(link, ourDataDir)).toBe(link);

    expect(await verifyWorkerIdentity(base(), { dataDir: ourDataDir })).toBe(true);
    expect(authenticatedViewerUrl(link, ourDataDir)).toBe(`${base()}/#worker-secret=${getOrCreateWorkerSecret(ourDataDir)}`);
  });

  it('pins a localhost link to the address that proved itself, so an IPv6 listener on the same port gets nothing', async () => {
    expect(await verifyWorkerIdentity(base(), { dataDir: ourDataDir })).toBe(true);
    expect(isVerifiedWorker(`http://[::1]:${port}`, ourDataDir)).toBe(false);
    expect(new URL(authenticatedViewerUrl(`http://localhost:${port}`, ourDataDir)).hostname).toBe('127.0.0.1');
  });

  it('leaves the secret out of a remote viewer address that did not prove itself', async () => {
    expect(await verifyWorkerIdentity(base(), { dataDir: ourDataDir })).toBe(true);
    expect(authenticatedViewerUrl('https://memory.example.net', ourDataDir)).toBe('https://memory.example.net');
  });

  it('leaves the secret out for a link to another port', async () => {
    expect(await verifyWorkerIdentity(base(), { dataDir: ourDataDir })).toBe(true);
    const other = `http://localhost:${port + 1}`;
    expect(authenticatedViewerUrl(other, ourDataDir)).toBe(other);
  });
});
