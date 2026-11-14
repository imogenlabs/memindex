import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

try {
  const target = new URL(process.argv[2]);
  const method = process.argv[3] ?? 'GET';
  if (target.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
      || target.username || target.password || !['GET', 'POST'].includes(method)) {
    throw new Error('Expected a loopback worker URL and GET or POST.');
  }
  const dataDir = process.env.MEMINDEX_DATA_DIR || join(homedir(), '.memindex');
  const fd = openSync(join(dataDir, 'worker-secret'), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let secret;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())
        || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
      throw new Error('The worker secret must be an owner-only file.');
    }
    secret = readFileSync(fd, 'utf8');
    if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('Invalid worker secret.');
  } finally {
    closeSync(fd);
  }
  const challenge = randomBytes(32).toString('hex');
  const health = new URL('/api/health', target);
  health.searchParams.set('challenge', challenge);
  const response = await fetch(health, { redirect: 'error', signal: AbortSignal.timeout(2000) });
  const { proof } = await response.json();
  const expected = createHmac('sha256', secret).update('memindex-worker-identity:' + challenge).digest('hex');
  if (!response.ok || typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)
      || !timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) {
    throw new Error('The listener could not prove it is this install’s worker; nothing was sent.');
  }
  const result = await fetch(target, {
    method, headers: { 'X-Memindex-Secret': secret }, redirect: 'error', signal: AbortSignal.timeout(30000),
  });
  if (!result.ok) throw new Error(`Worker request failed (${result.status}).`);
  for await (const chunk of result.body ?? []) process.stdout.write(chunk);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Worker request failed.');
  process.exitCode = 1;
}
