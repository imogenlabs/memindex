import { createReadStream, createWriteStream, openSync, fsyncSync, closeSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';

// Run in a child so the synchronous snapshot API can stream large databases
// without holding their contents in memory. The caller owns staging cleanup.
export async function streamSnapshot(mode: string, source: string, target: string): Promise<void> {
  if (mode !== 'gzip' && mode !== 'gunzip') throw new Error('Unknown snapshot compression mode');
  await pipeline(
    createReadStream(source),
    mode === 'gzip' ? createGzip() : createGunzip(),
    createWriteStream(target, { flags: 'wx', mode: 0o600 }),
  );
  const fd = openSync(target, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
