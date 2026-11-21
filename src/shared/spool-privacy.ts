import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { randomBytes } from 'crypto';
import { parseJsonWithBom, WINDOWS_RENAME_RETRY_CODES, writeJsonFileAtomic } from './atomic-json.js';
import { redactJsonStrings } from '../utils/redaction.js';
import { stripMemoryTagsFromJsonStrings } from '../utils/tag-stripping.js';

const PRIVACY_MARKER = '.privacy-v1';
const LOCK_WAIT_MS = 30_000;
const LOCK_RETRY_MS = 10;
const LOCK_CONTENTION_CODES = new Set(['EEXIST', 'ENOTEMPTY', ...WINDOWS_RENAME_RETRY_CODES]);

/** Shared capture privacy boundary for transport and durable storage. */
export function sanitizeSpoolValue<T>(value: T): T {
  return redactJsonStrings(stripMemoryTagsFromJsonStrings(value, { redact: false }));
}

export function ensurePrivateSpoolDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
}

export function writePrivateSpoolJson<T>(destination: string | ((cleaned: T) => string), value: T): string {
  const cleaned = sanitizeSpoolValue(value);
  const path = typeof destination === 'string' ? destination : destination(cleaned);
  ensurePrivateSpoolDirectory(dirname(path));
  writeJsonFileAtomic(path, cleaned, { mode: 0o600 });
  return path;
}

/**
 * Clean legacy captures once, before a queue is used. Keep filenames and replay
 * timestamps; discard unreadable files and abandoned atomic-write temporaries.
 * No marker is written on failure, so the next use retries the cleanup.
 */
export function preparePrivateSpool(directory: string): void {
  ensurePrivateSpoolDirectory(directory);
  const marker = join(directory, PRIVACY_MARKER);
  if (existsSync(marker)) return;
  const release = acquirePrivacyLock(`${directory}.privacy-lock`);
  try {
    if (existsSync(marker)) return;
    cleanLegacyDirectory(directory);
    writePrivateSpoolJson(marker, { version: 1 });
  } finally { release(); }
}

// Every new queue user waits for the one-time migration. A second cleaner
// must never rewrite a capture after another hook has already delivered it.
function acquirePrivacyLock(path: string): () => void {
  const deadline = Date.now() + LOCK_WAIT_MS;
  const candidate = mkdtempSync(`${path}.`);
  const owner = `owner-${process.pid}-${randomBytes(6).toString('hex')}`;
  let acquired = false;
  try {
    writeFileSync(join(candidate, owner), '', { mode: 0o600 });
    for (;;) {
      try {
        // Publish a nonempty directory atomically. An existing nonempty lock
        // cannot be replaced; an empty lock left during release can be.
        renameSync(candidate, path);
        acquired = true;
        return () => releasePrivacyLock(path, owner);
      } catch (error) {
        if (!LOCK_CONTENTION_CODES.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
      try {
        const names = readdirSync(path);
        if (names.length === 0) {
          removeEmptyPrivacyLock(path);
          continue;
        }
        for (const name of names) {
          const match = /^owner-([1-9][0-9]*)-[a-f0-9]{12}$/.exec(name);
          if (!match) continue;
          try { process.kill(Number(match[1]), 0); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') releasePrivacyLock(path, name);
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      if (Date.now() >= deadline) throw new Error('Capture queue is busy; try again');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_MS);
    }
  } finally {
    if (!acquired) releasePrivacyLock(candidate, owner);
  }
}

function releasePrivacyLock(path: string, owner: string): void {
  try { unlinkSync(join(path, owner)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  // Reclaimers only remove the old owner's unique filename. If another hook
  // acquired this path meanwhile, its different owner keeps the directory nonempty.
  removeEmptyPrivacyLock(path);
}

function removeEmptyPrivacyLock(path: string): void {
  try { rmdirSync(path); }
  catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

function cleanLegacyDirectory(directory: string): void {
  ensurePrivateSpoolDirectory(directory);
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    try {
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        cleanLegacyDirectory(path);
        continue;
      }
      // Never follow a link out of the queue or replay a partial atomic write.
      if (!stat.isFile() || name.endsWith('.tmp')) {
        unlinkSync(path);
        continue;
      }
      chmodSync(path, 0o600);
      let value: unknown;
      try {
        value = parseJsonWithBom(readFileSync(path, 'utf8'));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        unlinkSync(path);
        continue;
      }
      writePrivateSpoolJson(path, value);
    } catch (error) {
      // A concurrent hook may have finished or moved this capture already.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
