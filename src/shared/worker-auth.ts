import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants, openSync, closeSync, readFileSync, writeFileSync, fstatSync, fchmodSync, fsyncSync, linkSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataDir } from './paths.js';
import { isConnectionRefusedError } from './connection-errors.js';

export const WORKER_SECRET_HEADER = 'X-Memindex-Secret';
const SECRET_NAME = 'worker-secret';
const SECRET_PATTERN = /^[a-f0-9]{64}$/;
const CHALLENGE_PATTERN = /^[a-f0-9]{64}$/;
const IDENTITY_LABEL = 'memindex-worker-identity:';
export const WORKER_CHALLENGE_PARAM = 'challenge';
export const VERIFIED_WORKER_TTL_MS = 1_000;
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export class WorkerIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerIdentityError';
  }
}

export function readWorkerSecret(dataDir = resolveDataDir()): string {
  const fd = openSync(join(dataDir, SECRET_NAME), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid()) ||
        (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
      throw new Error('Worker secret must be an owner-only file');
    }
    const secret = readFileSync(fd, 'utf8');
    if (!SECRET_PATTERN.test(secret)) throw new Error('Invalid worker secret');
    return secret;
  } finally {
    closeSync(fd);
  }
}

export function getOrCreateWorkerSecret(dataDir = resolveDataDir()): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const target = join(dataDir, SECRET_NAME);
  try {
    return readWorkerSecret(dataDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporary = join(dataDir, `.worker-secret-${randomBytes(16).toString('hex')}`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, randomBytes(32).toString('hex'));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    try { linkSync(temporary, target); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  } finally {
    unlinkSync(temporary);
  }
  return readWorkerSecret(dataDir);
}

export function withWorkerAuth(init: RequestInit, dataDir = resolveDataDir()): RequestInit {
  const method = (init.method ?? 'GET').toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD';
  const headers = new Headers(init.headers);
  if (isRead) {
    // A read only ever uses a secret that already exists. Creating one here would let a command
    // run as another user (sudo memindex doctor) leave a secret the worker cannot use. With no
    // usable secret the request goes out plain and the worker answers it with a clear 401.
    try {
      headers.set(WORKER_SECRET_HEADER, readWorkerSecret(dataDir));
    } catch {
      return init;
    }
  } else {
    headers.set(WORKER_SECRET_HEADER, getOrCreateWorkerSecret(dataDir));
  }
  return { ...init, headers, redirect: 'error' };
}

export function newWorkerChallenge(): string {
  return randomBytes(32).toString('hex');
}

export function isWorkerChallenge(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE_PATTERN.test(value);
}

export function workerIdentityProof(secret: string, challenge: string): string {
  return createHmac('sha256', secret).update(IDENTITY_LABEL + challenge).digest('hex');
}

export function workerProofMatches(proof: unknown, challenge: string, dataDir = resolveDataDir()): boolean {
  if (typeof proof !== 'string' || !CHALLENGE_PATTERN.test(proof) || !isWorkerChallenge(challenge)) return false;
  let secret: string;
  try {
    secret = readWorkerSecret(dataDir);
  } catch {
    return false;
  }
  const expected = Buffer.from(workerIdentityProof(secret, challenge));
  const actual = Buffer.from(proof);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const verifiedWorkers = new Map<string, { dataDir: string; at: number }>();

export function recordVerifiedWorker(url: string, dataDir = resolveDataDir(), now = Date.now()): void {
  const origin = originOf(url);
  if (origin !== null) verifiedWorkers.set(origin, { dataDir, at: now });
}

export function forgetVerifiedWorker(): void {
  verifiedWorkers.clear();
}

export function isVerifiedWorker(url: string, dataDir = resolveDataDir(), now = Date.now()): boolean {
  const origin = originOf(url);
  const verified = origin === null ? undefined : verifiedWorkers.get(origin);
  return verified !== undefined && verified.dataDir === dataDir && now - verified.at < VERIFIED_WORKER_TTL_MS;
}

export function healthUrlWithChallenge(baseUrl: string, challenge: string): string {
  const url = new URL('/api/health', baseUrl);
  url.searchParams.set(WORKER_CHALLENGE_PARAM, challenge);
  return url.toString();
}

export interface VerifyWorkerIdentityOptions {
  timeoutMs?: number;
  dataDir?: string;
  /** Also stops the challenge, for a caller that can be cancelled. */
  signal?: AbortSignal;
  /** Ask again even when this origin answered within the last second. */
  fresh?: boolean;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}

export async function verifyWorkerIdentity(baseUrl: string, options: VerifyWorkerIdentityOptions = {}): Promise<boolean> {
  const dataDir = options.dataDir ?? resolveDataDir();
  if (!options.fresh && isVerifiedWorker(baseUrl, dataDir)) return true;
  const challenge = newWorkerChallenge();
  const fetchImpl = options.fetchImpl ?? ((url: string, init: RequestInit) => fetch(url, init));
  const response = await fetchImpl(healthUrlWithChallenge(baseUrl, challenge), {
    method: 'GET',
    redirect: 'error',
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(Math.max(1, options.timeoutMs ?? 2000))])
      : AbortSignal.timeout(Math.max(1, options.timeoutMs ?? 2000)),
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
  }
  const proof = typeof body === 'object' && body !== null ? (body as { proof?: unknown }).proof : undefined;
  if (!workerProofMatches(proof, challenge, dataDir)) return false;
  recordVerifiedWorker(baseUrl, dataDir);
  return true;
}

export const UNVERIFIED_WORKER_REFUSAL =
  'The program answering on the MemIndex worker port could not be verified as this install\'s worker, so MemIndex sent it nothing. '
  + 'If you just updated, run npx memindex restart. If it keeps happening, run npx memindex doctor.';

function unreadableSecretRefusal(dataDir: string): string {
  return `MemIndex could not read this install's worker secret in ${dataDir}, so it could not check the program on the worker port and sent it nothing. `
    + 'Run the command as the user who runs MemIndex. If it keeps happening, run npx memindex doctor.';
}

/**
 * The only way a client outside the hook transport should attach the install secret: the listener
 * at `url` must first answer a new challenge with an HMAC of this data folder's secret, for every
 * request, so a port that changes hands after one answer gets nothing. A read with no readable
 * secret is refused too: our worker always has one, so the listener cannot be ours. A refused
 * connection, or the caller's own cancel, passes through unchanged so callers keep their wording;
 * any other failure of the challenge counts as a listener that could not be verified.
 */
export async function verifiedWorkerAuth(url: string, init: RequestInit = {}, options: VerifyWorkerIdentityOptions = {}): Promise<RequestInit> {
  const dataDir = options.dataDir ?? resolveDataDir();
  const method = (init.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    try {
      readWorkerSecret(dataDir);
    } catch {
      throw new WorkerIdentityError(unreadableSecretRefusal(dataDir));
    }
  } else {
    // A write may come before the worker's first start, which then reads this same secret.
    getOrCreateWorkerSecret(dataDir);
  }
  let verified: boolean;
  try {
    verified = await verifyWorkerIdentity(new URL(url).origin, { ...options, dataDir, fresh: true });
  } catch (error) {
    if (isConnectionRefusedError(error) || options.signal?.aborted) throw error;
    verified = false;
  }
  if (!verified) throw new WorkerIdentityError(UNVERIFIED_WORKER_REFUSAL);
  // A redirect would carry the secret, and a 307 the body, to a listener nobody checked.
  return { ...withWorkerAuth(init, dataDir), redirect: 'error' };
}

export function authenticatedViewerUrl(url: string, dataDir = resolveDataDir()): string {
  const parsed = verifiedViewerUrl(new URL(url), dataDir);
  if (parsed === null) return url;
  const fragment = new URLSearchParams(parsed.hash.slice(1));
  try {
    fragment.set('worker-secret', readWorkerSecret(dataDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return url;
    throw error;
  }
  parsed.hash = fragment.toString();
  return parsed.toString();
}

export async function verifiedViewerLink(url: string, dataDir = resolveDataDir(), timeoutMs = 300): Promise<string> {
  const viewer = new URL(url);
  if (verifiedViewerUrl(viewer, dataDir) === null) {
    const target = LOOPBACK_HOSTNAMES.has(viewer.hostname) ? `${viewer.protocol}//127.0.0.1:${viewer.port}` : viewer.origin;
    await verifyWorkerIdentity(target, { dataDir, timeoutMs }).catch(() => false);
  }
  return authenticatedViewerUrl(url, dataDir);
}

function verifiedViewerUrl(viewer: URL, dataDir: string, now = Date.now()): URL | null {
  if (isVerifiedWorker(viewer.toString(), dataDir, now)) return viewer;
  if (!LOOPBACK_HOSTNAMES.has(viewer.hostname)) return null;
  for (const origin of verifiedWorkers.keys()) {
    const worker = new URL(origin);
    if (worker.protocol === viewer.protocol && worker.port === viewer.port && LOOPBACK_HOSTNAMES.has(worker.hostname)
        && isVerifiedWorker(origin, dataDir, now)) {
      const pinned = new URL(viewer.toString());
      pinned.hostname = worker.hostname;
      return pinned;
    }
  }
  return null;
}
