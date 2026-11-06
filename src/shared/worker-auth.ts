import { randomBytes } from 'node:crypto';
import { constants, openSync, closeSync, readFileSync, writeFileSync, fstatSync, fchmodSync, fsyncSync, linkSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataDir } from './paths.js';

export const WORKER_SECRET_HEADER = 'X-Memindex-Secret';
const SECRET_NAME = 'worker-secret';
const SECRET_PATTERN = /^[a-f0-9]{64}$/;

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

export function authenticatedViewerUrl(url: string, dataDir = resolveDataDir()): string {
  const parsed = new URL(url);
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
