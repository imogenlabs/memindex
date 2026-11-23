import { createHash } from 'crypto';
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join, win32 } from 'path';
import { writeJsonFileAtomic } from './atomic-json.js';
import { resolveDataDirFrom } from './data-dir.js';
import { defaultWorkerPort, readWindowsPortFallback, hasExplicitWorkerPort, isIsolatedHome, usualWindowsWorkerPort, type WorkerPortContext } from './worker-isolation.js';
import type { PortBindProbe } from '../services/infrastructure/HealthMonitor.js';

// Outside every worker/server/isolated band. Spread retries across the whole band,
// since one Windows exclusion can cover hundreds of neighbouring ports.
const FALLBACK_BASE = 49000;
const FALLBACK_SPAN = 65536 - FALLBACK_BASE;
const MAX_CANDIDATES = 128;

export async function resolveWorkerPortForBind(
  requestedPort: number,
  probe: (port: number) => Promise<PortBindProbe>,
  { platform = process.platform, home = homedir(), env = process.env }: WorkerPortContext = {},
): Promise<{ port: number; bind: PortBindProbe }> {
  const eligible = platform === 'win32' && !isIsolatedHome(env, home) && !hasExplicitWorkerPort(env, home);
  let port = eligible ? defaultWorkerPort(env, home, platform) : requestedPort;
  // Do not reinterpret an unrelated caller-supplied port as the default.
  const staleReplacement = requestedPort >= FALLBACK_BASE && requestedPort <= 65535
    && readWindowsPortFallback(env, home) !== null;
  if (eligible && requestedPort !== port && requestedPort !== usualWindowsWorkerPort(home) && !staleReplacement) {
    port = requestedPort;
    return { port, bind: await probe(port) };
  }
  const bind = await probe(port);
  if (!eligible || bind.occupancy !== 'unbindable' || bind.bindErrorCode !== 'EACCES') return { port, bind };

  const stateDir = join(resolveDataDirFrom(env, home), 'state');
  const lock = join(stateDir, 'worker-port.lock');
  const deadline = Date.now() + 5000;
  try { mkdirSync(stateDir, { recursive: true }); } catch { return { port, bind }; }
  let locked = false;
  while (!locked) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      locked = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() >= deadline) return { port, bind };
      // A crashed chooser must not disable fallback forever. Fresh/partial writes
      // and live owners remain protected, including another task in this process.
      try {
        const owner = Number(readFileSync(lock, 'utf8'));
        if (Number.isInteger(owner) && owner > 0) {
          try { process.kill(owner, 0); } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH' && readFileSync(lock, 'utf8') === String(owner)) unlinkSync(lock);
          }
        } else if (Date.now() - statSync(lock).mtimeMs > 30_000) unlinkSync(lock);
      } catch { /* Another chooser released the lock. */ }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  try {
    const current = defaultWorkerPort(env, home, platform);
    if (current !== port) {
      const currentBind = await probe(current);
      // Another launcher may already have bound the recorded choice.
      if (currentBind.occupancy !== 'unbindable' || currentBind.bindErrorCode !== 'EACCES') return { port: current, bind: currentBind };
    }
    const digest = createHash('sha256').update(win32.resolve(home).toLowerCase()).digest();
    const start = digest.readUInt32BE(4) % FALLBACK_SPAN;
    for (let i = 0; i < MAX_CANDIDATES; i++) {
      const candidate = FALLBACK_BASE + ((start + i * 7919) % FALLBACK_SPAN);
      if (candidate === port || candidate === current) continue;
      const candidateBind = await probe(candidate);
      if (candidateBind.occupancy !== 'free') continue;
      writeJsonFileAtomic(join(stateDir, 'worker-port.json'), { port: candidate, defaultPort: usualWindowsWorkerPort(home) }, { mode: 0o600 });
      return { port: candidate, bind: candidateBind };
    }
  } catch { /* Preserve the existing refusal when no choice can be recorded. */ }
  finally { try { unlinkSync(lock); } catch { } }
  return { port, bind };
}
